/**
 * voice-tts.cjs — Piper 本地离线中文朗读调度（合成 WAV → desktop-helper 的 WinMM 播放队列）。
 *
 * 本机 C:\Windows\Speech 与 Speech_OneCore 引擎目录缺失（System.Speech/WinRT 均报 0x80070002），
 * 因此改用随包自带 Piper（MIT）+ huayan-medium 声库。每句独立 piper.exe 子进程便于强杀取消；
 * 预取下一句（1-ahead prefetch）隐藏合成耗时。临时 WAV 在 helper 读入内存后立即删除。
 */
'use strict';

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

class PiperTtsService {
  constructor(opts) {
    this.ttsDir = opts.ttsDir;
    this.modelPath = opts.modelPath || path.join(this.ttsDir || '', 'models', 'zh_CN-huayan-medium.onnx');
    this.configPath = opts.configPath || `${this.modelPath}.json`;
    this.helper = opts.helperClient; // 指向以 --tts-only 启动的 HelperClient（即使朗读也不具备桌面点击权限）
    this.logger = opts.logger || console;
    this.spawnImpl = opts.spawnImpl || spawn;
    this.tempDir = opts.tempDir || fs.mkdtempSync(path.join(os.tmpdir(), 'maxma-tts-'));
    this.ownsTempDir = !opts.tempDir;
    this.rate = 1.0;
    this.queue = [];
    this.activeChild = null;
    this.generation = 0;
    this.stopped = false;
    this.pumping = false;
    this.listeners = new Set();
    this.stats = { synthesized: 0, played: 0, lastSynthMs: 0, lastCancelMs: 0 };
    this.playingCount = 0;
    this.inHelper = 0;
    this._slotWaiters = [];
    this._offHelper = this.helper ? this.helper.onEvent((ev) => this._onHelperEvent(ev)) : null;
  }

  onEvent(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(ev) { for (const fn of [...this.listeners]) { try { fn(ev); } catch { } } }

  available() {
    return !!this.ttsDir && fs.existsSync(path.join(this.ttsDir, process.platform === 'win32' ? 'piper.exe' : 'piper')) && fs.existsSync(this.modelPath);
  }

  _onHelperEvent(ev) {
    if (ev.event === 'tts_done' || ev.event === 'tts_error') {
      if (this.inHelper > 0) this.inHelper--;
      if (ev.event === 'tts_done') {
        this.stats.played++;
        this.emit({ type: 'done', tag: ev.tag, playMs: ev.playMs });
      } else {
        this.emit({ type: 'error', tag: ev.tag, message: ev.error });
      }
      this._wake();
    } else if (ev.event === 'tts_stopped') {
      this.inHelper = 0;
      this._wake();
    }
  }

  _wake() {
    for (const r of [...(this._slotWaiters || [])]) { try { r(); } catch { } }
    this._slotWaiters = [];
  }

  _synthesizeFile(text, wavPath, generation) {
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      const exe = path.join(this.ttsDir, process.platform === 'win32' ? 'piper.exe' : 'piper');
      const args = [
        '-m', path.relative(this.ttsDir, this.modelPath),
        '-c', path.relative(this.ttsDir, this.configPath),
        '--espeak_data', path.join(this.ttsDir, 'espeak-ng-data'),
        '--length_scale', String(1 / Math.max(0.5, Math.min(2, this.rate))),
        '--sentence_silence', '0.12', '-q', '-f', wavPath,
      ];
      const child = this.spawnImpl(exe, args, { cwd: this.ttsDir, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
      this.activeChild = child;
      let err = '';
      child.stderr?.on('data', (d) => { err = (err + String(d)).slice(-600); });
      child.stdin.on('error', () => {});
      child.once('error', (e) => { if (this.activeChild === child) this.activeChild = null; reject(e); });
      child.once('exit', (code) => {
        if (this.activeChild === child) this.activeChild = null;
        if (generation !== this.generation || this.stopped) {
          try { fs.rmSync(wavPath, { force: true }); } catch { }
          reject(Object.assign(new Error('朗读已取消'), { code: 'cancelled' }));
          return;
        }
        if (code === 0 && fs.existsSync(wavPath) && fs.statSync(wavPath).size > 44) {
          this.stats.synthesized++;
          this.stats.lastSynthMs = Date.now() - t0;
          resolve(wavPath);
        } else {
          reject(new Error(`Piper 合成失败 code=${code}: ${err}`));
        }
      });
      child.stdin.end(text + '\n');
    });
  }

  /** 只合成文本到指定 WAV 路径（供测试样本生成与调试使用，不播放）。 */
  async synthesizeToFile(text, wavPath, { rate = 1.0 } = {}) {
    if (!this.available()) throw Object.assign(new Error('随包 Piper 朗读引擎未就绪'), { code: 'tts_unavailable' });
    const clean = String(text || '').trim();
    if (!clean) throw new Error('朗读文本为空');
    fs.mkdirSync(path.dirname(wavPath), { recursive: true });
    const prevRate = this.rate;
    this.rate = rate;
    try {
      return await this._synthesizeFile(clean, wavPath, this.generation);
    } finally {
      this.rate = prevRate;
    }
  }

  async warmup() {
    if (this._warmed || !this.available()) return;
    this._warmed = true;
    const tmp = path.join(this.tempDir, `warmup-${process.pid}.wav`);
    try {
      await this._synthesizeFile('你好。', tmp, this.generation);
      await fs.promises.rm(tmp, { force: true }).catch(() => {});
    } catch { /* 预热失败不影响后续按需合成 */ }
  }

  async speak(text, { rate } = {}) {
    if (!this.available()) throw Object.assign(new Error('随包 Piper 朗读引擎未就绪'), { code: 'tts_unavailable' });
    const clean = String(text || '').trim();
    if (!clean) return { ok: true, skipped: 'empty' };
    if (rate) this.rate = rate;
    this.stopped = false;
    const tag = crypto.randomBytes(6).toString('hex');
    this.queue.push({ text: clean.slice(0, 1200), tag });
    if (!this.pumping) this._pump();
    return { ok: true, tag, queued: this.queue.length };
  }

  async _pump() {
    if (this.pumping) return;
    this.pumping = true;
    const gen = this.generation;
    try {
      while (this.queue.length > 0 && gen === this.generation && !this.stopped) {
        if (this.inHelper >= 2) {
          await this._waitSlot(30_000);
          if (gen !== this.generation || this.stopped) break;
        }
        const item = this.queue.shift();
        const wavPath = path.join(this.tempDir, `tts-${item.tag}.wav`);
        try {
          await this._synthesizeFile(item.text, wavPath, gen);
          if (gen !== this.generation || this.stopped) { fs.rmSync(wavPath, { force: true }); break; }
          await this.helper.request('speak', { wavPath, tag: item.tag }, 8000);
          this.inHelper++;
          this.emit({ type: 'queued', tag: item.tag });
        } catch (err) {
          try { fs.rmSync(wavPath, { force: true }); } catch { }
          if (err.code !== 'cancelled') this.emit({ type: 'error', message: err.message });
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  _waitSlot(timeoutMs) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this._slotWaiters = (this._slotWaiters || []).filter((r) => r !== onFire); resolve(false); }, timeoutMs);
      if (timer.unref) timer.unref();
      const onFire = () => { clearTimeout(timer); resolve(true); };
      this._slotWaiters.push(onFire);
    });
  }

  async stopSpeaking() {
    const t0 = Date.now();
    this.generation++;
    this.stopped = true;
    this.queue.length = 0;
    const stopTasks = [];
    if (this.activeChild) {
      const child = this.activeChild;
      const pid = child.pid;
      try { child.kill(); } catch { }
      this.activeChild = null;
      if (pid) stopTasks.push(new Promise((resolve) => {
        const { spawn } = require('node:child_process');
        const tk = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        tk.once('exit', () => resolve());
        tk.once('error', () => resolve());
      }));
    }
    if (this.helper && (typeof this.helper.isRunning !== 'function' || this.helper.isRunning())) {
      stopTasks.push(this.helper.request('stop-speak', {}, 2000).catch(() => {}));
    }
    await Promise.all(stopTasks);
    this.stats.lastCancelMs = Date.now() - t0;
    this.emit({ type: 'stopped' });
    try {
      for (const f of fs.readdirSync(this.tempDir)) if (f.startsWith('tts-') && f.endsWith('.wav')) fs.rmSync(path.join(this.tempDir, f), { force: true });
    } catch { }
    return { ok: true, ms: this.stats.lastCancelMs };
  }

  async dispose() {
    await this.stopSpeaking();
    if (this._offHelper) this._offHelper();
    if (this.ownsTempDir) { try { fs.rmSync(this.tempDir, { recursive: true, force: true }); } catch { } }
  }
}

module.exports = { PiperTtsService };
