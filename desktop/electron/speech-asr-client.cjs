/**
 * speech-asr-client.cjs — 独立 speech-asr.exe 子进程 JSON Lines 客户端。
 * 进程崩溃隔离：ASR 崩溃不影响主进程，错误通过 reject / error 事件上报，由上层回退 Whisper。
 * 关闭时先发送 quit 等干净退出（销毁 native 句柄），超时只按 child.pid 清理本进程树，绝不按映像名全局杀。
 */
'use strict';

const { spawn, spawnSync } = require('node:child_process');

class SpeechAsrClient {
  constructor(opts) {
    this.exePath = opts.exePath;
    this.dllDir = opts.dllDir || '';
    this.modelDir = opts.modelDir;
    this.kind = opts.kind;
    this.threads = opts.threads || 2;
    this.enableEndpoint = Boolean(opts.enableEndpoint);
    this.logger = opts.logger || console;
    this.spawnImpl = opts.spawnImpl || spawn;
    this.env = opts.env ? { ...process.env, ...opts.env } : process.env;
    this.child = null;
    this.starting = null;
    this.closed = false;
    this.buffer = '';
    this.nextId = 1;
    this.pending = new Map(); // id -> { resolve, reject, cmd, timer }
    this.listeners = new Set();
    this.readyInfo = null;
  }

  onEvent(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(ev) { for (const fn of [...this.listeners]) { try { fn(ev); } catch { } } }

  isRunning() { return !!(this.child && this.child.exitCode === null && !this.child.killed); }

  async start() {
    if (this.closed) throw Object.assign(new Error('ASR 进程客户端已关闭'), { code: 'asr_closed' });
    if (this.isRunning() && this.readyInfo) return this.readyInfo;
    if (this.starting) return this.starting;
    this.starting = this._launch().finally(() => { this.starting = null; });
    return this.starting;
  }

  _launch() {
    return new Promise((resolve, reject) => {
      const args = ['--dll-dir', this.dllDir, '--kind', this.kind, '--model-dir', this.modelDir, '--threads', String(this.threads), '--enable-endpoint', this.enableEndpoint ? '1' : '0', '--rule2', '0.4'];
      const child = this.spawnImpl(this.exePath, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: this.env });
      this.child = child;
      this.readyInfo = null;
      this.buffer = '';
      let stderrTail = '';
      let settled = false;
      const startTimer = setTimeout(() => {
        if (!settled) { settled = true; this._killTree(child); reject(Object.assign(new Error('speech-asr 启动模型超时'), { code: 'asr_start_timeout' })); }
      }, 45_000);

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        this.buffer += String(chunk);
        if (this.buffer.length > 16 * 1024 * 1024) { this._killTree(child); return; }
        let idx;
        while ((idx = this.buffer.indexOf('\n')) >= 0) {
          const line = this.buffer.slice(0, idx).trim();
          this.buffer = this.buffer.slice(idx + 1);
          if (!line) continue;
          let msg;
          try { msg = JSON.parse(line); } catch { continue; }
          if (msg.event === 'ready' && !settled) {
            settled = true;
            clearTimeout(startTimer);
            this.readyInfo = msg;
            resolve(msg);
            continue;
          }
          if (msg.event === 'fatal') {
            if (!settled) {
              settled = true;
              clearTimeout(startTimer);
              reject(Object.assign(new Error(msg.message || 'ASR 引擎初始化失败'), { code: 'asr_model_load_failed' }));
            }
            this.emit(msg);
            continue;
          }
          if (msg.id != null && this.pending.has(msg.id)) {
            const p = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            clearTimeout(p.timer);
            if (msg.ok === false && msg.event !== 'final') p.reject(Object.assign(new Error(msg.error || msg.message || 'ASR 命令失败'), { code: 'asr_command_failed' }));
            else p.resolve(msg);
            continue;
          }
          if (msg.event) this.emit(msg);
        }
      });
      child.stderr.on('data', (d) => { stderrTail = (stderrTail + String(d)).slice(-500); });
      child.stdin.on('error', () => {});
      child.once('exit', (code) => {
        clearTimeout(startTimer);
        const err = Object.assign(new Error(`speech-asr 进程退出 code=${code}${stderrTail ? ' ' + stderrTail.slice(-160) : ''}`), { code: 'asr_process_exit' });
        if (!settled) { settled = true; reject(err); }
        for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(err); }
        this.pending.clear();
        if (this.child === child) { this.child = null; this.readyInfo = null; }
        this.emit({ event: 'exit', code });
      });
      child.stdin.write(JSON.stringify({ id: this.nextId++, cmd: 'ping' }) + '\n');
    });
  }

  _write(obj) {
    if (!this.isRunning()) throw Object.assign(new Error('speech-asr 进程未运行'), { code: 'asr_process_exit' });
    this.child.stdin.write(JSON.stringify(obj) + '\n');
  }

  _request(obj, timeoutMs = 15_000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(Object.assign(new Error(`ASR ${obj.cmd} 超时`), { code: 'asr_cmd_timeout' })); }
      }, timeoutMs);
      if (timer.unref) timer.unref();
      this.pending.set(id, { resolve, reject, cmd: obj.cmd, timer });
      try { this._write({ ...obj, id }); } catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e); }
    });
  }

  async begin(timeoutMs = 10_000) { await this.start(); return this._request({ cmd: 'begin' }, timeoutMs); }
  pushPcm(pcm16kBuf) {
    if (!Buffer.isBuffer(pcm16kBuf) || pcm16kBuf.length < 2 || !this.isRunning()) return;
    this._write({ cmd: 'pcm', pcmBase64: pcm16kBuf.toString('base64') });
  }
  async end(timeoutMs = 20_000) { return this._request({ cmd: 'end' }, timeoutMs); }

  _killTree(child) {
    try { child.kill(); } catch { }
    if (child.pid) { try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { } }
  }

  async dispose() {
    this.closed = true;
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    try { await this._request({ cmd: 'quit' }, 1500); } catch { }
    if (child.exitCode === null) {
      await new Promise((resolve) => {
        // speech-asr 是单个原生子进程；超时处避免在 Electron 主线程同步起 taskkill。
        const t = setTimeout(() => { try { child.kill(); } catch { } resolve(); }, 1000);
        child.once('exit', () => { clearTimeout(t); resolve(); });
      });
    }
  }

  stopSync() {
    this.closed = true;
    const child = this.child;
    if (child) {
      try { child.stdin.end(); } catch { }
      if (child.exitCode === null) this._killTree(child);
    }
  }
}

module.exports = { SpeechAsrClient };
