/**
 * voice-tts.cjs — Piper 本地离线中文朗读调度（热进程 --output_raw 流式 PCM → desktop-helper WinMM 流式播放队列）。
 *
 * RT-02 流式架构：
 *  - 常驻一个预热好的 piper --output_raw 进程（模型只加载一次，避免每句 ~450ms 冷启动重载）；
 *  - 串行逐句喂 stdin：piper 每行合成完一次性 flush 该句 PCM，以 >=30ms 尾静默确认该行输出结束，
 *    给每句划定精确边界下发 speak-pcm-start / speak-pcm-chunk / speak-pcm-end；
 *  - PCM 边收边切 <=8KB 小片经 HelperClient 顺序下发，C# TtsPlayer 首块即写 waveOut，
 *    直到该句全部 waveOut 块 WHDR_DONE 才发 tts_done（真播完，不是入队假完成）。
 *  - 旧整句 WAV（_synthesizeFile / synthesizeToFile）保留作基准与自动回退；
 *    设 MAXMA_VOICE_TTS_STREAM=off 或遇到不支持流式命令的旧 helper 时自动退回旧路径。
 */
'use strict';

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PlaybackEchoReference } = require('./voice-playback-echo.cjs');

const CHUNK_BYTES = 8 * 1024;
const LINE_QUIET_MS = 30;
const WARM_QUIET_MS = 40;

class PiperTtsService {
  constructor(opts) {
    this.ttsDir = opts.ttsDir;
    this.modelPath = opts.modelPath || path.join(this.ttsDir || '', 'models', 'zh_CN-huayan-medium.onnx');
    this.configPath = opts.configPath || `${this.modelPath}.json`;
    this.helper = opts.helperClient;
    this.serena = opts.serena || null;
    this.playbackEcho = new PlaybackEchoReference();
    this.logger = opts.logger || console;
    this.spawnImpl = opts.spawnImpl || spawn;
    this.tempDir = opts.tempDir || fs.mkdtempSync(path.join(os.tmpdir(), 'maxma-tts-'));
    this.ownsTempDir = !opts.tempDir;
    this.rate = 1.0;
    this.queue = [];
    this.activeChild = null;
    this.generation = 0;
    this.stopped = false;
    this.stopPending = null;
    this.pumping = false;
    this.listeners = new Set();
    this.stats = { synthesized: 0, played: 0, lastSynthMs: 0, lastCancelMs: 0 };
    this.playingCount = 0;
    this.inHelper = 0;
    this._slotWaiters = [];
    this.streamMode = opts.stream !== false && process.env.MAXMA_VOICE_TTS_STREAM !== 'off';
    this.sampleRate = this._readSampleRate();
    this.worker = null;
    this.workerState = null;
    this.workerReady = null;
    this.workerRate = null;
    this.closed = false;
    this._itemMeta = new Map();
    this._dropDoneTags = new Set();
    this._offHelper = this.helper ? this.helper.onEvent((ev) => this._onHelperEvent(ev)) : null;
    // 常驻 piper worker 空闲自动卸载：对话期间保持热进程（首声 ~170ms），长时间闲置后回收 ~100MB 内存，下次朗读自动热拉起。
    this.workerIdleMs = Number.isFinite(Number(opts.workerIdleMs))
      ? Math.max(0, Number(opts.workerIdleMs))
      : (Number(process.env.MAXMA_VOICE_TTS_WORKER_IDLE_MS) >= 0 && process.env.MAXMA_VOICE_TTS_WORKER_IDLE_MS !== undefined
          ? Number(process.env.MAXMA_VOICE_TTS_WORKER_IDLE_MS) : 5 * 60_000);
    this._idleTimer = null;
  }

  _resetWorkerIdleTimer() {
    if (this._idleTimer) { clearTimeout(this._idleTimer); this._idleTimer = null; }
    if (this.closed || !(this.workerIdleMs > 0) || !this.worker) return;
    this._idleTimer = setTimeout(() => {
      this._idleTimer = null;
      const busy = this.pumping || this.queue.length > 0 || this.inHelper > 0 || Boolean(this.workerState && this.workerState.collect);
      if (!busy) this._killWorker();
    }, this.workerIdleMs);
    if (this._idleTimer.unref) this._idleTimer.unref();
  }

  _readSampleRate() {
    try {
      const cfg = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      const sr = Number(cfg?.audio?.sample_rate);
      if (sr >= 8000 && sr <= 96000) return sr;
    } catch { /* 配置缺失走默认 */ }
    return 22050;
  }

  onEvent(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(ev) { for (const fn of [...this.listeners]) { try { fn(ev); } catch { } } }

  available() {
    return !!this.ttsDir && fs.existsSync(path.join(this.ttsDir, process.platform === 'win32' ? 'piper.exe' : 'piper')) && fs.existsSync(this.modelPath);
  }

  _onHelperEvent(ev) {
    if (String(ev.tag || '').startsWith('__warmup_audio_')) return;
    if (ev.event === 'tts_first_chunk') {
      this.playbackEcho.start(ev.tag);
      const meta = this._itemMeta.get(ev.tag);
      const firstSoundMs = meta ? Date.now() - meta.t0 : Number(ev.playStartMs) || 0;
      this.emit({ type: 'first_chunk', tag: ev.tag, firstSoundMs, sessionKey: meta?.sessionKey });
      return;
    }
    if (ev.event === 'tts_done' || ev.event === 'tts_error') {
      this.playbackEcho.done(ev.tag);
      if (this.inHelper > 0) this.inHelper--;
      this._resetWorkerIdleTimer();
      const sessionKey = this._itemMeta.get(ev.tag)?.sessionKey;
      this._itemMeta.delete(ev.tag);
      if (this._dropDoneTags.has(ev.tag)) {
        this._dropDoneTags.delete(ev.tag);
      } else if (ev.event === 'tts_done') {
        this.stats.played++;
        this.emit({ type: 'done', tag: ev.tag, playMs: ev.playMs, sessionKey });
      } else {
        this.emit({ type: 'error', tag: ev.tag, message: ev.error, sessionKey });
      }
      this._wake();
    } else if (ev.event === 'tts_stopped') {
      this.playbackEcho.stop();
      this.inHelper = 0;
      if (this.stopPending === null) this._itemMeta.clear();
      this._wake();
    } else if (ev.event === 'helper_down') {
      this.playbackEcho.stop();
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

  /** 只合成文本到指定 WAV 路径（供测试样本生成与基准脚本使用，不走常驻流式 worker）。 */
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

  _killWorker() {
    if (this._idleTimer) { clearTimeout(this._idleTimer); this._idleTimer = null; }
    const w = this.worker;
    this.worker = null;
    this.workerReady = null;
    this.workerState = null;
    if (w && w.exitCode === null) {
      try { w.kill(); } catch { }
      try { spawn('taskkill', ['/PID', String(w.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).unref(); } catch { }
    }
  }

  /** 给常驻 piper 的下一行输入建立 PCM 收集器：收到首字节后连续 quietMs 无新字节即判定该行输出完毕。 */
  _armLineCollector(state, { quietMs, timeoutMs, onChunk } = {}) {
    return new Promise((resolve, reject) => {
      let bytes = 0, firstAt = 0, lastAt = 0, done = false, timer = null, hardTimer = null;
      const finish = (ok, msg) => {
        if (done) return;
        done = true;
        if (timer) clearInterval(timer);
        if (hardTimer) clearTimeout(hardTimer);
        state.collect = null;
        this._resetWorkerIdleTimer();
        if (ok) resolve({ bytes, synthMs: firstAt ? lastAt - firstAt : 0 });
        else reject(Object.assign(new Error(msg || 'piper worker 提前退出'), { code: 'tts_worker_exit' }));
      };
      state.collect = {
        onData: (d) => {
          if (done) return;
          const now = Date.now();
          if (!firstAt) firstAt = now;
          lastAt = now;
          bytes += d.length;
          if (onChunk) onChunk(Buffer.from(d));
        },
        onExit: (code) => finish(false, `piper worker 退出 code=${code}`),
      };
      timer = setInterval(() => { if (firstAt && Date.now() - lastAt >= quietMs) finish(true); }, 10);
      hardTimer = setTimeout(() => { if (bytes > 0) finish(true); else finish(false, `piper 合成超时（${timeoutMs}ms）`); }, timeoutMs);
      if (timer.unref) timer.unref();
      if (hardTimer.unref) hardTimer.unref();
    });
  }

  async _ensureWorker(rate = this.rate) {
    const effRate = Math.max(0.5, Math.min(2, rate || this.rate));
    if (this.worker && this.worker.exitCode === null && !this.worker.killed && this.workerReady && this.workerRate === effRate) {
      return this.workerReady;
    }
    this._killWorker();
    const exe = path.join(this.ttsDir, process.platform === 'win32' ? 'piper.exe' : 'piper');
    const args = [
      '-m', path.relative(this.ttsDir, this.modelPath),
      '-c', path.relative(this.ttsDir, this.configPath),
      '--espeak_data', path.join(this.ttsDir, 'espeak-ng-data'),
      '--length_scale', String(1 / effRate), '--sentence_silence', '0.12', '-q', '--output_raw',
    ];
    const child = this.spawnImpl(exe, args, { cwd: this.ttsDir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const state = { child, collect: null };
    child.stdout.on('data', (d) => { state.collect?.onData(d); });
    child.stderr?.on('data', () => {});
    child.stdin.on('error', () => {});
    child.on('error', (err) => { state.collect?.onExit?.(err?.message || 'spawn error'); });

    this.worker = child;
    this.workerState = state;
    this.workerRate = effRate;

    this.workerReady = (async () => {
      try {
        const warmP = this._armLineCollector(state, { quietMs: WARM_QUIET_MS, timeoutMs: 20_000 });
        child.stdin.write('你好。\n');
        await warmP; // 丢弃预热 PCM，模型与音素字典已热
        if (this.worker !== child || child.exitCode !== null) throw new Error('piper 预热进程提前退出');
        return child;
      } catch (err) {
        if (this.worker === child) this._killWorker();
        throw err;
      }
    })();
    this.workerReady.catch(() => {});
    child.once('exit', (code) => {
      state.collect?.onExit?.(code);
      if (this.worker === child) { this.worker = null; this.workerReady = null; this.workerState = null; }
    });
    return this.workerReady;
  }

  /** 流式合成一句并把 PCM 顺序送入 C# 流式播放器；返回 'streamed' | 'fallback' | 'cancelled'。 */
  async _synthesizeOneStream(item, gen) {
    if (!this.helper) return 'fallback';
    const tSynth0 = Date.now();
    // Preserve Piper's configurable speech rate until Serena has an equivalent control.
    const serena = item.rate === 1 ? this.serena : null;
    try {
      if (serena) await serena.prime();
      else await this._ensureWorker(item.rate);
    } catch (err) {
      if (serena) {
        this.logger.warn?.(`[tts-serena] ${err?.message || err}`);
        return 'fallback';
      }
      this.logger.warn?.(`[tts-stream] 常驻 piper 预热失败，回退整句 WAV：${err?.message || err}`);
      this.streamMode = false;
      return 'fallback';
    }
    if (gen !== this.generation || this.stopped || (!serena && !this.workerState)) return 'cancelled';

    const streamId = `s-${item.tag}`;
    const state = this.workerState;
    const abort = serena ? new AbortController() : null;
    this.serenaAbort = abort;
    const sampleRate = serena?.sampleRate ?? this.sampleRate;
    let startedHelper = false, sentSlices = 0, endedHelper = false, sendChain = Promise.resolve();

    const sendSlices = (buf) => {
      if (gen === this.generation && !this.stopped) this.playbackEcho.append(item.tag, buf, sampleRate);
      for (let off = 0; off < buf.length; off += CHUNK_BYTES) {
        const slice = buf.subarray(off, Math.min(buf.length, off + CHUNK_BYTES));
        sendChain = sendChain.then(() => {
          if (gen !== this.generation || this.stopped) return;
          return this.helper.request('speak-pcm-chunk', { streamId, dataBase64: slice.toString('base64') }, 5000).then(() => { sentSlices++; });
        });
        sendChain.catch(() => {});
      }
    };

    sendChain = this.helper.request('speak-pcm-start', {
      streamId, tag: item.tag, sampleRate, channels: 1, bits: 16,
    }, 5000).then(() => { startedHelper = true; this.inHelper++; });
    sendChain.catch(() => {});

    let pcmBytes = 0;
    try {
      if (serena) {
        // The first model event covers only 80 ms. Buffer 200 ms to absorb early inference gaps.
        let head = Buffer.alloc(0);
        const headBytes = sampleRate * 2 / 5;
        pcmBytes = await serena.stream(item.text, abort.signal, async (chunk) => {
          if (head) {
            head = Buffer.concat([head, chunk]);
            if (head.length < headBytes) return;
            sendSlices(head);
            head = null;
          } else {
            sendSlices(chunk);
          }
          await sendChain;
        });
        if (head?.length) sendSlices(head);
      } else {
        const pcmP = this._armLineCollector(state, { quietMs: LINE_QUIET_MS, timeoutMs: Math.min(30_000, 5_000 + item.text.length * 150), onChunk: sendSlices });
        state.child.stdin.write(item.text + '\n');
        pcmBytes = (await pcmP).bytes;
      }
      await sendChain;
    } catch (err) {
      await sendChain.catch(() => {});
      if (gen !== this.generation || this.stopped) return 'cancelled';
      if (!startedHelper) {
        // start 尚未成功（或旧 helper 不支持流式）：用 end 兜底清理并回退 WAV
        await this.helper.request('speak-pcm-end', { streamId }, 2000).catch(() => {});
        const code = err?.code || '';
        if (code === 'invalid_action' || /未实现的命令/.test(String(err?.message || '')) || code === 'asr_timeout') {
          this.streamMode = false;
          return 'fallback';
        }
        return 'fallback';
      }
      // start 已成功：尽量用 end 把 C# 会话收尾
      if (sentSlices === 0) {
        // Suppress completion for the empty stream before the helper can report it.
        this._dropDoneTags.add(item.tag);
        this.logger.warn?.(`[tts-stream] PCM 未播放，回退整句 WAV：${err?.message || err}`);
      }
      if (!endedHelper) {
        endedHelper = true;
        await this.helper.request('speak-pcm-end', { streamId }, 2000).catch(() => {});
      }
      if (sentSlices > 0) {
        this.logger.warn?.(`[tts-stream] 流式发送中途异常已用 end 收尾：${err?.message || err}`);
        return 'streamed';
      }
      return 'fallback';
    } finally {
      this.serenaAbort = null;
    }

    if (gen !== this.generation || this.stopped) {
      if (startedHelper && !endedHelper) {
        endedHelper = true;
        await this.helper.request('speak-pcm-end', { streamId }, 2000).catch(() => {});
      }
      return 'cancelled';
    }
    endedHelper = true;
    await this.helper.request('speak-pcm-end', { streamId }, 5000);
    if (pcmBytes === 0) {
      // 标点等无音频输出句：空流会发 tts_done，这里直接返回即可
      return 'streamed';
    }
    this.stats.synthesized++;
    this.stats.lastSynthMs = Date.now() - tSynth0;
    this.emit({ type: 'queued', tag: item.tag });
    return 'streamed';
  }

  async warmup() {
    if (this._warmed || !this.available() || this.closed) return;
    if (this.streamMode) {
      try {
        const helperWarm = this.helper && typeof this.helper.ensureStarted === 'function' ? this.helper.ensureStarted().catch(() => {}) : Promise.resolve();
        const engineWarm = this.serena ? this.serena.prime().catch((err) => {
          this.logger.warn?.(`[tts-serena] ${err?.message || err}`);
          return this._ensureWorker(this.rate);
        }) : this._ensureWorker(this.rate);
        await Promise.all([engineWarm, helperWarm]);
        // 预热 WinMM 音频驱动/会话：走一遍真实 PCM 流链路播 50ms 静音，首句用户语音不再付冷设备初始化
        if (this.helper && this.helper.isRunning && this.helper.isRunning()) {
          const warmTag = '__warmup_audio_' + process.pid;
          const warmDone = new Promise((resolve) => {
            const off = this.helper.onEvent((ev) => {
              if ((ev.event === 'tts_done' || ev.event === 'tts_error') && ev.tag === warmTag) { clearTimeout(timer); off(); resolve(); }
            });
            const timer = setTimeout(() => { off(); resolve(); }, 3000);
            if (timer.unref) timer.unref();
          });
          try {
            const sid = 'warm-' + warmTag;
            await this.helper.request('speak-pcm-start', { streamId: sid, tag: warmTag, sampleRate: this.sampleRate, channels: 1, bits: 16 }, 4000);
            const silence = Buffer.alloc(Math.floor(this.sampleRate * 2 * 0.05));
            await this.helper.request('speak-pcm-chunk', { streamId: sid, dataBase64: silence.toString('base64') }, 4000);
            await this.helper.request('speak-pcm-end', { streamId: sid }, 4000);
            await warmDone;
          } catch { /* 音频设备不可用时静默失败，后续 speak 仍可尝试或报错 */ }
        }
        this._warmed = true;
        return;
      } catch { /* 走旧文件预热兜底 */ }
    }
    this._warmed = true;
    const tmp = path.join(this.tempDir, `warmup-${process.pid}.wav`);
    try {
      await this._synthesizeFile('你好。', tmp, this.generation);
      await fs.promises.rm(tmp, { force: true }).catch(() => {});
    } catch { /* 预热失败不影响后续按需合成 */ }
  }

  async speak(text, { rate, live, sessionKey } = {}) {
    if (!this.available()) throw Object.assign(new Error('随包 Piper 朗读引擎未就绪'), { code: 'tts_unavailable' });
    const clean = String(text || '').trim();
    if (!clean) return { ok: true, skipped: 'empty' };
    if (rate) this.rate = rate;
    this.stopped = false;
    const tag = crypto.randomBytes(6).toString('hex');
    const now = Date.now();
    this.queue.push({ text: clean.slice(0, 1200), tag, rate: this.rate, t0: now });
    this._itemMeta.set(tag, { t0: now, sessionKey: live && typeof sessionKey === 'string' ? sessionKey : undefined });
    if (!this.pumping) this._pump();
    return { ok: true, tag, queued: this.queue.length };
  }

  async _pumpWavItem(item, gen) {
    const wavPath = path.join(this.tempDir, `tts-${item.tag}.wav`);
    try {
      await this._synthesizeFile(item.text, wavPath, gen);
      if (gen !== this.generation || this.stopped) { fs.rmSync(wavPath, { force: true }); return; }
      await this.helper.request('speak', { wavPath, tag: item.tag }, 8000);
      this.inHelper++;
      this.emit({ type: 'queued', tag: item.tag });
    } catch (err) {
      try { fs.rmSync(wavPath, { force: true }); } catch { }
      if (err.code !== 'cancelled') this.emit({ type: 'error', message: err.message });
    }
  }

  async _pump() {
    if (this.pumping || this.stopPending !== null) return;
    this.pumping = true;
    const gen = this.generation;
    try {
      while (this.queue.length > 0 && gen === this.generation && !this.stopped) {
        if (!this.helper) break;
        if (this.inHelper >= 2) {
          await this._waitSlot(30_000);
          if (gen !== this.generation || this.stopped) break;
        }
        const item = this.queue.shift();
        if (this.streamMode) {
          const r = await this._synthesizeOneStream(item, gen).catch(() => 'fallback');
          if (r === 'streamed' || r === 'cancelled') continue;
        }
        await this._pumpWavItem(item, gen);
      }
    } finally {
      this.pumping = false;
      if (this.queue.length && !this.stopped && this.helper) void this._pump();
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
    const generation = ++this.generation;
    this.stopPending = generation;
    this.stopped = true;
    this.serenaAbort?.abort();
    this.queue.length = 0;
    this._itemMeta.clear();
    // 取消这一轮后立即释放排队的合成器。部分停止路径不会收到 tts_done。
    this._wake();
    const stopTasks = [];
    if (this.activeChild) {
      const child = this.activeChild;
      const pid = child.pid;
      try { child.kill(); } catch { }
      this.activeChild = null;
      if (pid) {
        const tk = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        tk.once('error', () => {});
        tk.unref?.();
      }
    }
    if (this.workerState?.collect) {
      this._killWorker();
      if (!this.closed && this.available() && this.streamMode) {
        this._ensureWorker(this.rate).catch(() => {});
      }
    }
    if (this.helper && (typeof this.helper.isRunning !== 'function' || this.helper.isRunning())) {
      stopTasks.push(this.helper.request('stop-speak', {}, 2000).catch(() => {}));
    }
    await Promise.all(stopTasks);
    if (this.stopPending !== generation) return { ok: true, ms: Date.now() - t0 };
    this.inHelper = 0;
    this.stats.lastCancelMs = Date.now() - t0;
    this.emit({ type: 'stopped' });
    try {
      for (const f of fs.readdirSync(this.tempDir)) if (f.startsWith('tts-') && f.endsWith('.wav')) fs.rmSync(path.join(this.tempDir, f), { force: true });
    } catch { }
    this.stopPending = null;
    if (!this.stopped && this.queue.length) void this._pump();
    return { ok: true, ms: this.stats.lastCancelMs };
  }

  async dispose() {
    this.closed = true;
    this.serena?.dispose();
    await this.stopSpeaking();
    this._killWorker();
    if (this._offHelper) this._offHelper();
    if (this.ownsTempDir) { try { fs.rmSync(this.tempDir, { recursive: true, force: true }); } catch { } }
  }
}

module.exports = { PiperTtsService };
