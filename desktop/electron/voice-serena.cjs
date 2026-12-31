'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const HOST = '127.0.0.1';
const SAMPLE_RATE = 24000;

async function allocatePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, HOST, resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function createSerenaSource(dataDir, logger) {
  if (!dataDir || process.platform !== 'win32') return null;
  const file = process.env.MAXMA_SERENA_RUNTIME_FILE || path.join(dataDir, 'config', 'serena-runtime.json');
  try {
    const { exePath, modelPath } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!path.isAbsolute(exePath) || !path.isAbsolute(modelPath) ||
        path.basename(exePath).toLowerCase() !== 'audiocpp_server.exe' || path.extname(modelPath).toLowerCase() !== '.gguf' ||
        !fs.statSync(exePath).isFile() || !fs.statSync(modelPath).isFile()) {
      throw new Error('Serena runtime requires an audio.cpp server and a local GGUF model');
    }
    return new SerenaSource(exePath, modelPath, path.join(dataDir, 'temp'));
  } catch (error) {
    if (error.code !== 'ENOENT' || fs.existsSync(file)) logger?.warn?.(`[tts-serena] ${error.message}`);
    return null;
  }
}

class SerenaSource {
  constructor(exePath, modelPath, tempDir) {
    this.exePath = exePath;
    this.modelPath = modelPath;
    this.tempDir = tempDir;
    this.sampleRate = SAMPLE_RATE;
    this.lifecycle = new AbortController();
  }

  prime() {
    if (this.failure && Date.now() < this.retryAt) return Promise.reject(this.failure);
    this.ready ??= this.start().catch((error) => {
      this.failure = error;
      this.retryAt = Date.now() + 30_000;
      this.ready = null;
      this.child?.kill();
      throw error;
    });
    return this.ready;
  }

  createRuntimeDirectory() {
    const modelDir = path.dirname(this.modelPath);
    // audio.cpp extracts embedded GGUF metadata below its process temp directory.
    // Keep that path short on Windows while keeping writes on the profile volume.
    if (path.parse(modelDir).root.toLowerCase() === path.parse(this.tempDir).root.toLowerCase() &&
        modelDir.length < this.tempDir.length) {
      try {
        return fs.mkdtempSync(path.join(modelDir, 'maxma-tts-'));
      } catch (error) {
        if (!['EACCES', 'EPERM', 'EROFS'].includes(error.code)) throw error;
      }
    }
    fs.mkdirSync(this.tempDir, { recursive: true });
    return fs.mkdtempSync(path.join(this.tempDir, 'serena-'));
  }

  async start() {
    const port = await allocatePort();
    const { signal } = this.lifecycle;
    signal.throwIfAborted();
    const dir = this.createRuntimeDirectory();
    const file = path.join(dir, 'server.json');
    const cleanup = () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    const url = `http://${HOST}:${port}`;
    let child;
    try {
      fs.writeFileSync(file, JSON.stringify({
        host: HOST, port, backend: 'vulkan', device: 0, threads: 4,
        lazy_load: true, max_loaded_models: 1, ui: false, ui_management: false,
        models: [{
          id: 'serena', family: 'qwen3_tts', path: this.modelPath.replaceAll('\\', '/'),
          task: 'tts', mode: 'streaming', default_voice_preset: { voice_id: 'Serena' },
          voice_presets: { serena: { voice_id: 'Serena' } },
          default_request_options: { stream_frames_per_event: 4, stream_chunk_policy: 'grow' },
        }],
      }));
      child = spawn(this.exePath, ['--config', file], {
        cwd: path.dirname(this.exePath), windowsHide: true, stdio: 'ignore', signal,
        env: { ...process.env, TMP: dir, TEMP: dir, LOCALAPPDATA: dir, APPDATA: dir, XDG_CACHE_HOME: dir },
      });
    } catch (error) {
      cleanup();
      throw error;
    }
    this.child = child;
    let childError;
    child.on('error', (error) => { childError = error; });
    child.once('close', () => {
      if (this.child === child) {
        this.child = null;
        this.ready = null;
      }
      try { cleanup(); } catch { /* OS can hold an exiting runtime file briefly. */ }
    });

    const deadline = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
    while (true) {
      if (childError || child.exitCode !== null) throw childError || new Error(`Serena exited (${child.exitCode})`);
      const probe = AbortSignal.any([deadline, AbortSignal.timeout(500)]);
      const health = await fetch(`${url}/health`, { signal: probe, redirect: 'error' }).catch(() => null);
      await health?.body?.cancel().catch(() => {});
      if (health?.ok) break;
      await delay(100, undefined, { signal: deadline });
    }
    await this.readPcm(url, '你好。', signal, () => {});
    return url;
  }

  async stream(text, signal, onChunk) {
    const url = await this.prime();
    signal.throwIfAborted();
    return this.readPcm(url, text, signal, onChunk);
  }

  async readPcm(url, text, signal, onChunk) {
    const response = await fetch(`${url}/v1/audio/speech`, {
      method: 'POST', redirect: 'error',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({
        model: 'serena', voice: 'serena', input: text, language: 'Chinese',
        stream: true, stream_format: 'sse', response_format: 'pcm', seed: 123,
      }),
      signal: AbortSignal.any([signal, this.lifecycle.signal, AbortSignal.timeout(60000)]),
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('text/event-stream')) {
      await response.body?.cancel();
      throw new Error(`Serena returned HTTP ${response.status} without a PCM stream`);
    }
    const decoder = new TextDecoder();
    let pending = '';
    let total = 0;
    let done = false;
    for await (const bytes of response.body) {
      pending += decoder.decode(bytes, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop();
      if (pending.length > 1_000_000) throw new Error('Serena PCM event exceeds the size limit');
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data) continue;
        if (data === '[DONE]') { done = true; continue; }
        const event = JSON.parse(data);
        if (event.error || event.type === 'error') {
          const detail = typeof event.error?.message === 'string'
            ? event.error.message.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 300)
            : '';
          throw new Error(detail ? `Serena synthesis failed: ${detail}` : 'Serena synthesis failed');
        }
        if (event.type === 'speech.audio.done') done = true;
        const audio = event.delta ?? event.audio ?? event.pcm;
        if (typeof audio !== 'string' || !audio) continue;
        const chunk = Buffer.from(audio, 'base64');
        if (chunk.length % 2 || (event.sample_rate && event.sample_rate !== SAMPLE_RATE)) throw new Error('Unexpected Serena PCM format');
        if (chunk.length === 0) continue;
        total += chunk.length;
        await onChunk(chunk);
      }
    }
    if (!done || !total) throw new Error(`Serena PCM stream did not complete (${total} bytes, end event: ${done})`);
    return total;
  }

  dispose() {
    this.lifecycle.abort();
  }
}

module.exports = { createSerenaSource };
