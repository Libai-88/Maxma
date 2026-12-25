#!/usr/bin/env node
/**
 * dev-asr-compare.mjs — 开发阶段四引擎识别对照（whisper / zipformer / paraformer / sensevoice）。
 * 目的只有一个：拿真数字。同一批 wav 逐引擎转写，打出文本、耗时、RTF，
 * 用来决定默认引擎、标定流式模型的判停窗，以及回答"换引擎到底值不值"。
 *
 * 用法：
 *   node scripts/dev-asr-compare.mjs --models-dir D:\Maxma\voice-models
 *   node scripts/dev-asr-compare.mjs --only zipformer-zh-14m --wav scripts/fixtures/voice-zh-short.wav
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { SpeechAsrClient } = require(path.join(root, 'desktop/electron/speech-asr-client.cjs'));
const { resamplePcmTo16k } = require(path.join(root, 'desktop/electron/voice-vad.cjs'));

const argv = process.argv.slice(2);
const arg = (name, fallback = '') => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const modelsDir = arg('models-dir', 'D:\\Maxma\\voice-models');
const engineDir = path.join(root, 'dist', 'electron-runtime', 'voice-sherpa');
const whisperDir = path.join(root, 'dist', 'electron-runtime', 'whisper');
const only = arg('only', '');
const wavArg = arg('wav', '');
const wavs = (wavArg
  ? wavArg.split(',')
  : fs.readdirSync(path.join(root, 'scripts', 'fixtures'))
    .filter((f) => f.endsWith('.wav'))
    .sort()
    .map((f) => path.join(root, 'scripts', 'fixtures', f))
).filter((f) => fs.existsSync(f));

const ENGINES = [
  { id: 'zipformer-zh-14m', kind: 'online-transducer', modelDir: path.join(modelsDir, 'zipformer-zh-14m') },
  { id: 'paraformer-zh-en-stream', kind: 'online-paraformer', modelDir: path.join(modelsDir, 'paraformer-zh-en-stream') },
  { id: 'sensevoice-small-int8', kind: 'offline-sensevoice', modelDir: path.join(modelsDir, 'sensevoice-small-int8') },
].filter((e) => (!only || only === e.id) && fs.existsSync(e.modelDir));

/** 只解析 16bit PCM 的 wav：取 fmt+data，立体声取左声道，非 16k 重采样到 16k。 */
function readWav(file) {
  const buf = fs.readFileSync(file);
  let off = 12, fmt = null, data = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ') {
      fmt = { channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    } else if (id === 'data') {
      data = buf.subarray(body, Math.min(body + size, buf.length));
      break;
    }
    off = body + size + (size % 2);
  }
  if (!fmt || !data) throw new Error(`无法解析 wav: ${path.basename(file)}`);
  if (fmt.bits !== 16) throw new Error(`只支持 16bit PCM: ${path.basename(file)}`);
  let pcm = data;
  if (fmt.channels === 2) {
    const n = Math.floor(pcm.length / 4);
    const mono = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) mono.writeInt16LE(pcm.readInt16LE(i * 4), i * 2);
    pcm = mono;
  }
  if (fmt.rate !== 16000) pcm = resamplePcmTo16k(pcm, fmt.rate);
  return { pcm, durationMs: Math.round((pcm.length / 2 / 16000) * 1000) };
}

const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});

async function runSherpa(engine, items) {
  const client = new SpeechAsrClient({
    exePath: path.join(engineDir, 'speech-asr.exe'),
    dllDir: engineDir,
    modelDir: engine.modelDir,
    kind: engine.kind,
    threads: 4,
    enableEndpoint: false,
    logger: { info() {}, warn() {}, error() {} },
  });
  const out = [];
  try {
    for (const it of items) {
      let finalText = '';
      const off = client.onEvent((msg) => { if (msg && msg.event === 'final' && typeof msg.text === 'string') finalText = msg.text; });
      const t0 = Date.now();
      const begin = await client.begin();
      client.pushPcm(it.pcm);
      const end = await client.end();
      const ms = Date.now() - t0;
      const text = (end && typeof end.text === 'string' && end.text) || finalText || '';
      out.push({ file: it.file, ms, text, extra: begin && begin.ok === false ? begin : undefined });
      off();
    }
  } finally {
    await client.dispose().catch(() => {});
  }
  return out;
}

async function runWhisper(items) {
  const exe = path.join(whisperDir, 'whisper-server.exe');
  if (!fs.existsSync(exe)) return [{ file: '-', ms: 0, text: '', error: 'whisper-server.exe 缺失' }];
  const port = await freePort();
  const reqPath = '/' + crypto.randomBytes(12).toString('hex');
  const base = `http://127.0.0.1:${port}${reqPath}`;
  const child = require('node:child_process').spawn(exe, [
    '--host', '127.0.0.1', '--port', String(port), '-t', '4',
    '-m', path.join('models', 'ggml-base-q5_1.bin'), '-l', 'zh', '--request-path', reqPath,
  ], { cwd: whisperDir, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
  const kill = () => { try { child.kill(); } catch { } try { require('node:child_process').spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { } };
  const out = [];
  try {
    const deadline = Date.now() + 20000;
    let healthy = false;
    while (Date.now() < deadline && child.exitCode === null) {
      const r = await fetch(`${base}/health`).catch(() => null);
      if (r && r.ok) { healthy = true; break; }
      await new Promise((r2) => setTimeout(r2, 150));
    }
    if (!healthy) return [{ file: '-', ms: 0, text: '', error: 'whisper-server 未就绪' }];
    for (const it of items) {
      const form = new FormData();
      form.append('file', new Blob([fs.readFileSync(it.wav)], { type: 'audio/wav' }), 'a.wav');
      form.append('temperature', '0');
      form.append('response_format', 'json');
      form.append('language', 'zh');
      form.append('beam_size', '2');
      if (it.durationMs >= 1000) form.append('prompt', '以下是一段普通话简体中文口述，内容多为日常提问与电脑操作指令，请用简体中文书面表达输出。');
      const t0 = Date.now();
      const res = await fetch(`${base}/inference`, { method: 'POST', body: form, signal: AbortSignal.timeout(30000) }).catch((e) => ({ ok: false, statusText: e.message }));
      const ms = Date.now() - t0;
      let text = '';
      try { const j = await res.json(); text = (j.text || '').trim(); } catch { }
      out.push({ file: it.file, ms, text, error: res.ok ? undefined : `http ${res.status || res.statusText}` });
    }
  } finally {
    kill();
  }
  return out;
}

const items = wavs.map((wav) => ({ wav, file: path.basename(wav), ...readWav(wav) }));
if (!items.length) { console.error('没有可用的 wav'); process.exit(1); }

const results = {};
if (!only || only === 'whisper') results.whisper = await runWhisper(items);
for (const engine of ENGINES) {
  process.stderr.write(`[compare] 跑 ${engine.id} …\n`);
  results[engine.id] = await runSherpa(engine, items);
}

const rows = [];
for (const [engine, list] of Object.entries(results)) {
  for (const r of list) {
    const dur = (items.find((i) => i.file === r.file) || {}).durationMs || 0;
    rows.push({ engine, file: r.file, dur, ms: r.ms, rtf: dur ? Number((r.ms / dur).toFixed(2)) : null, text: r.text, error: r.error || '' });
  }
}
console.table(rows.map((r) => ({ 引擎: r.engine, 音频: r.file, 时长ms: r.dur, 耗时ms: r.ms, RTF: r.rtf, 文本: r.text.slice(0, 40), 错误: r.error })));

const outFile = path.join(root, 'artifacts', `asr-compare-${Date.now()}.json`);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify({ at: new Date().toISOString(), modelsDir, rows }, null, 2), 'utf8');
console.log(`\n原始数据：${outFile}`);
