/**
 * voice-whisper.cjs — 本地 whisper-server 生命周期与离线推理（纯 Node，无 electron 依赖，便于单测）。
 * 生命周期与安全做法参考 Opensky app/whisper.js（MIT License, commit 20b21ac1b82d2a05b92a70ff3d1d26b76f81ac3a）：
 * 绑定 127.0.0.1 随机空闲端口 + 随机 --request-path 防网页盗调、stdin 管道关闭自动退出、健康检查+静音预热。
 */
'use strict';

const childProcess = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
function buildSilenceWav(seconds = 0.5, sampleRate = 16000) {
  const pcm = Buffer.alloc(Math.round(seconds * sampleRate) * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF'); h.writeUInt32LE(pcm.length + 36, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

const MODEL_NAME = 'ggml-base-q5_1.bin';
const MODEL_SHA256 = '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898';
const ILLEGAL_INSTRUCTION_EXIT = -1073741795; // 0xc000001d

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(typeof addr === 'object' && addr ? addr.port : 0));
    });
  });
}

class WhisperService {
  constructor(opts) {
    this.whisperDir = opts.whisperDir;
    this.modelPath = opts.modelPath || path.join(this.whisperDir || '', 'models', MODEL_NAME);
    this.logger = opts.logger || console;
    this.fetchImpl = opts.fetchImpl || fetch;
    this.spawnImpl = opts.spawnImpl || childProcess.spawn;
    this.killTreeImpl = opts.killTree || defaultKillTree;
    this.idleMs = opts.idleMs ?? 60_000;
    this.startTimeoutMs = opts.startTimeoutMs ?? 30_000;
    this.inferenceTimeoutMs = opts.inferenceTimeoutMs ?? 8_000;
    this.threads = opts.threads || Math.min(4, Math.max(2, require('node:os').cpus().length || 4));
    this.modelSha256 = opts.modelSha256 || MODEL_SHA256;
    this.child = null;
    this.baseUrl = null;
    this.pid = null;
    this.starting = null;
    this.closed = false;
    this.idleTimer = null;
    this.inflight = 0;
    this.queueTail = Promise.resolve();
    this.lastInferenceMs = 0;
  }

  available() {
    return !!this.whisperDir && fs.existsSync(path.join(this.whisperDir, process.platform === 'win32' ? 'whisper-server.exe' : 'whisper-server')) && fs.existsSync(this.modelPath);
  }

  touchIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.idleMs <= 0 || this.closed) return;
    this.idleTimer = setTimeout(() => { this.idleTimer = null; this.stopProcess().catch(() => {}); }, this.idleMs);
    if (this.idleTimer.unref) this.idleTimer.unref();
  }

  async start(language = 'zh') {
    if (this.closed) throw serviceError('whisper_start_failed', '语音识别服务已关闭');
    if (this.baseUrl && this.child && this.child.exitCode === null) return { baseUrl: this.baseUrl, pid: this.pid };
    if (!this.starting) {
      this.starting = this.launch(language).finally(() => { this.starting = null; });
    }
    return this.starting;
  }

  async launch(language) {
    if (!fs.existsSync(this.modelPath)) throw serviceError('model_missing', `随包语音识别模型缺失：${path.basename(this.modelPath)}`);
    const exeName = process.platform === 'win32' ? 'whisper-server.exe' : 'whisper-server';
    const exePath = path.join(this.whisperDir, exeName);
    if (!fs.existsSync(exePath)) throw serviceError('model_missing', `本地语音识别程序缺失：${exeName}`);

    let lastErr = null;
    for (let attempt = 0; attempt < 3 && !this.closed; attempt++) {
      try {
        return await this.openOnce(exePath, language);
      } catch (err) {
        lastErr = err;
        if (err && err.code === 'model_missing') throw err;
        if (err && err.exitCode === ILLEGAL_INSTRUCTION_EXIT) {
          throw serviceError('whisper_start_failed', '当前 CPU 指令集不支持本地语音识别二进制');
        }
        await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
      }
    }
    throw serviceError('whisper_start_failed', `本地语音识别启动失败：${lastErr ? lastErr.message : '未知原因'}`);
  }

  async openOnce(exePath, language) {
    const port = await freePort();
    const reqPath = '/' + crypto.randomBytes(16).toString('hex');
    const baseUrl = `http://127.0.0.1:${port}${reqPath}`;
    // 用相对模型路径避免中文 Windows 用户名导致非代码页字符打开失败。
    const relModel = path.relative(this.whisperDir, this.modelPath);
    const child = this.spawnImpl(exePath, [
      '--host', '127.0.0.1', '--port', String(port), '-t', String(this.threads),
      '-m', relModel || MODEL_NAME, '-l', language || 'zh', '--request-path', reqPath,
    ], { cwd: this.whisperDir, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    this.child = child;
    this.pid = child.pid || null;
    this.baseUrl = null;
    let exited = false;
    child.once('exit', (code) => {
      exited = true;
      if (this.child === child) { this.child = null; this.baseUrl = null; this.pid = null; }
      if (this.onExit) this.onExit({ pid: child.pid, code });
    });
    child.on('error', () => {});

    const deadline = Date.now() + this.startTimeoutMs;
    let healthy = false;
    while (Date.now() < deadline && !exited && !this.closed) {
      const res = await this.fetchImpl(`${baseUrl}/health`, { redirect: 'error' }).catch(() => null);
      if (res && res.ok) { healthy = true; break; }
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!healthy || exited) {
      this.killChild(child);
      this.child = null;
      const err = new Error(exited ? `whisper-server 提前退出` : 'whisper-server 健康检查超时');
      err.exitCode = exited ? child.exitCode : null;
      throw err;
    }

    // 静音预热（只校验 HTTP 200，不采用静音幻觉文本）。
    try {
      const form = new FormData();
      form.append('file', new Blob([buildSilenceWav(0.3, 16000)], { type: 'audio/wav' }), 'warmup.wav');
      form.append('temperature', '0');
      form.append('response_format', 'json');
      await this.fetchImpl(`${baseUrl}/inference`, { method: 'POST', headers: { 'x-maxma-warmup': '1' }, body: form, signal: AbortSignal.timeout(15000) });
    } catch { /* 预热失败不阻塞，真实推理会再试 */ }

    this.baseUrl = baseUrl;
    this.touchIdle();
    return { baseUrl, pid: child.pid };
  }

  /** 正式识别：串行单飞，保证同一时刻最多 1 个识别请求。 */
  async transcribe(wavBuffer, { language = 'zh', timeoutMs } = {}) {
    if (!wavBuffer || wavBuffer.length < 100) return { ok: true, text: '', skipped: 'empty' };
    const run = async () => {
      try {
        const { baseUrl } = await this.start(language);
        this.inflight++;
        const t0 = Date.now();
        try {
          const form = new FormData();
          form.append('file', new Blob([wavBuffer], { type: 'audio/wav' }), 'speech.wav');
          form.append('temperature', '0');
          form.append('response_format', 'json');
          form.append('language', language || 'zh');
          // beam_size 默认 1 是贪心解码，base 量化模型对同音词（"日程/日常"、"发送/发"）很容易走偏；
          // 2 束只多约 20~30% 推理时间（base-q5_1 单句仍在 1s 内），换来的是整句更少改字。
          form.append('beam_size', '2');
          if ((language || 'zh').startsWith('zh')) {
            // 领域偏置：只对 ≥1s 的整句生效。短音频（"好""停止"）挂长 prompt 会诱发幻觉文本，
            // 而 whisper 的 initial prompt 对专有词与书面化收敛明显，故按时长分档。
            const durationSec = Math.max(0, (wavBuffer.length - 44) / 2 / 16000);
            if (durationSec >= 1) {
              form.append('prompt', '以下是一段普通话简体中文口述，内容多为日常提问与电脑操作指令，请用简体中文书面表达输出。');
            }
          }
          const budgetMs = timeoutMs || this.inferenceTimeoutMs;
          let timer = null;
          const hardTimeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(Object.assign(new Error('asr timeout'), { name: 'TimeoutError' })), budgetMs);
          });
          let res;
          try {
            res = await Promise.race([
              this.fetchImpl(`${baseUrl}/inference`, { method: 'POST', body: form, signal: AbortSignal.timeout(budgetMs) }),
              hardTimeout,
            ]);
          } finally {
            if (timer) clearTimeout(timer);
          }
          if (!res.ok) {
            return { ok: false, code: 'asr_failed', message: `本地识别返回错误 (${res.status})` };
          }
          const data = await res.json();
          this.lastInferenceMs = Date.now() - t0;
          const text = String(data.text || '').replace(/\s+/g, ' ').trim();
          return { ok: true, text, ms: this.lastInferenceMs };
        } finally {
          this.inflight = Math.max(0, this.inflight - 1);
          this.touchIdle();
        }
      } catch (err) {
        const name = err && err.name;
        if (name === 'TimeoutError' || name === 'AbortError') return { ok: false, code: 'asr_timeout', message: '语音识别超时，请靠近麦克风再说一次' };
        if (this.closed) return { ok: false, code: 'whisper_start_failed', message: '语音识别已关闭' };
        return { ok: false, code: err && err.voiceCode ? err.voiceCode : 'asr_failed', message: (err && err.voiceMessage) || (err && err.message) || '本地语音识别失败' };
      }
    };
    const task = this.queueTail.then(run, run);
    this.queueTail = task.then(() => undefined, () => undefined);
    return task;
  }

  /** 预览识别：前一条仍在跑则直接跳过，不排队积压。 */
  async transcribePreview(wavBuffer, { language = 'zh' } = {}) {
    if (this.inflight > 0 || !wavBuffer || wavBuffer.length < 2000) return { ok: true, skipped: true, text: '' };
    return this.transcribe(wavBuffer, { language, timeoutMs: 6000 });
  }

  killChild(child) {
    if (!child) return;
    try { child.stdin?.end(); } catch { /* ignore */ }
    try { child.kill(); } catch { /* ignore */ }
    if (child.pid) setTimeout(() => { if (child.exitCode === null) this.killTreeImpl(child.pid); }, 1500).unref?.();
  }

  async stopProcess() {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    const child = this.child;
    this.child = null;
    this.baseUrl = null;
    this.pid = null;
    if (child && child.exitCode === null) {
      try { child.stdin?.end(); } catch { /* ignore */ }
      child.kill();
      if (child.pid) await Promise.race([
        new Promise((r) => child.once('exit', r)),
        new Promise((r) => setTimeout(() => { this.killTreeImpl(child.pid); r(); }, 1200)),
      ]);
    }
  }

  /** 同步兜底停机（before-quit 不等待 async Promise 时确保子进程树已被 taskkill）。 */
  stopSync() {
    this.closed = true;
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    const child = this.child;
    this.child = null;
    this.baseUrl = null;
    this.pid = null;
    if (child) {
      try { child.stdin?.end(); } catch { /* ignore */ }
      try { child.kill(); } catch { /* ignore */ }
      if (child.pid) defaultKillTree(child.pid);
    }
  }

  async stop() {
    this.closed = true;
    await this.stopProcess();
  }
}

function serviceError(code, message) {
  const err = new Error(message);
  err.voiceCode = code;
  err.voiceMessage = message;
  return err;
}

function defaultKillTree(pid) {
  if (!pid) return;
  try { childProcess.spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* ignore */ }
}

module.exports = { MODEL_NAME, MODEL_SHA256, WhisperService, freePort };
