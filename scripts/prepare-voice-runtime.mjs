/**
 * prepare-voice-runtime.mjs — 准备随包本地语音识别（whisper.cpp）与本地朗读（Piper）运行时。
 *
 * 全部二进制与模型下载期锁定 SHA-256，运行期绝不联网下载。
 * CLI:
 *   node scripts/prepare-voice-runtime.mjs [--offline-only] [--stage-dir <dir>] [--tts-stage-dir <dir>] [--smoke]
 * 环境变量：
 *   MAXMA_WHISPER_OFFLINE_DIR  预置离线文件目录（优先于下载，仍强制哈希校验）
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LOCK_MANIFEST_PATH = path.join(root, 'resources', 'whisper', 'manifest.json');
export const DEFAULT_CACHE_DIR = process.env.MAXMA_VOICE_CACHE_DIR ? path.resolve(process.env.MAXMA_VOICE_CACHE_DIR) : path.join(root, 'resources', 'whisper', 'cache');

export function loadLockManifest() {
  return JSON.parse(fs.readFileSync(LOCK_MANIFEST_PATH, 'utf8'));
}

export function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function verifyFile(file, { size, sha256 } = {}) {
  if (!fs.existsSync(file)) return { ok: false, reason: 'missing' };
  if (size && fs.statSync(file).size !== size) return { ok: false, reason: 'size' };
  if (sha256 && !sha256.startsWith('PENDING_')) {
    const actual = sha256File(file);
    if (actual !== sha256.toLowerCase()) return { ok: false, reason: 'sha256', actual };
  }
  return { ok: true, sha256: sha256File(file) };
}

/** 纯 JS 安全读取 ZIP：校验 EOCD/中央目录、拒绝 zip-slip 与符号链接。 */
export function readZipEntries(buf) {
  const sig = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.subarray(i, i + 4).equals(sig)) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP 缺少 EOCD 结束记录');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('ZIP 中央目录损坏');
    const flags = buf.readUInt16LE(off + 8);
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const usize = buf.readUInt32LE(off + 24);
    const fnLen = buf.readUInt16LE(off + 28);
    const exLen = buf.readUInt16LE(off + 30);
    const cmLen = buf.readUInt16LE(off + 32);
    const extAttr = buf.readUInt32LE(off + 38);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + fnLen).toString('utf8');
    off += 46 + fnLen + exLen + cmLen;
    if (!name || name.endsWith('/')) continue;
    const normalized = name.replace(/\\/g, '/');
    if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) || normalized.split('/').includes('..')) {
      throw new Error(`ZIP 条目路径越界被拒绝：${name}`);
    }
    const mode = (extAttr >>> 16) & 0xffff;
    if ((mode & 0o170000) === 0o120000) throw new Error(`ZIP 符号链接被拒绝：${name}`);
    if (flags & 1) throw new Error(`加密 ZIP 条目拒绝处理：${name}`);
    if (buf.readUInt32LE(lho) !== 0x04034b50) throw new Error('ZIP 本地文件头损坏');
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const raw = buf.subarray(start, start + csize);
    const data = method === 0 ? Buffer.from(raw) : method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: 512 * 1024 * 1024 }) : null;
    if (!data || (usize && data.length !== usize)) throw new Error(`ZIP 解压校验失败：${name}`);
    out.push({ name: normalized, data });
  }
  return out;
}

function runCurl(url, destPart, timeoutSec = 600) {
  const res = spawnSync('curl.exe', [
    '-L', '--fail', '-C', '-', '--retry', '3', '--retry-delay', '5', '--retry-all-errors',
    '--connect-timeout', '20', '--max-time', String(timeoutSec), '-o', destPart, url,
  ], { stdio: 'ignore', windowsHide: true });
  return res.status === 0;
}

export function ensureAsset(asset, { cacheDir = DEFAULT_CACHE_DIR, offlineOnly = false, offlineDir = process.env.MAXMA_WHISPER_OFFLINE_DIR } = {}) {
  const cachePath = path.join(cacheDir, asset.cacheName || path.basename(new URL(asset.url).pathname));
  fs.mkdirSync(cacheDir, { recursive: true });
  const existing = verifyFile(cachePath, asset);
  if (existing.ok) return { path: cachePath, cached: true, sha256: existing.sha256 };

  if (offlineDir) {
    const candidate = path.join(offlineDir, asset.file || asset.zipFile || path.basename(cachePath));
    if (fs.existsSync(candidate)) {
      const check = verifyFile(candidate, asset);
      if (!check.ok) throw new Error(`离线目录文件哈希/大小不匹配：${candidate} (${check.reason})`);
      fs.copyFileSync(candidate, cachePath);
      return { path: cachePath, cached: true, sha256: check.sha256 };
    }
  }
  if (offlineOnly) throw new Error(`离线模式下缺少缓存或缓存校验失败：${cachePath}`);

  const urls = [asset.url, ...(asset.mirrors || [])].filter(Boolean);
  let lastReason = '';
  for (const url of urls) {
    const part = `${cachePath}.part`;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (runCurl(url, part)) {
        const check = verifyFile(part, asset);
        if (check.ok) {
          fs.rmSync(cachePath, { force: true });
          fs.renameSync(part, cachePath);
          return { path: cachePath, cached: false, sha256: check.sha256 };
        }
        lastReason = `${url} 校验失败(${check.reason})`;
        fs.rmSync(part, { force: true });
        break;
      }
      lastReason = `${url} 下载未完成`;
    }
  }
  throw new Error(`资产获取失败：${lastReason}；可手工下载后放入 ${cacheDir} 或 ${asset.file || ''}`);
}

function writeStagedFiles(files, destDir, cleanMatch) {
  fs.mkdirSync(destDir, { recursive: true });
  if (cleanMatch) {
    for (const name of fs.readdirSync(destDir)) {
      if (cleanMatch.test(name)) fs.rmSync(path.join(destDir, name), { force: true, recursive: true });
    }
  }
  for (const [rel, data] of files) {
    const target = path.join(destDir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  }
}

export function prepareWhisper({ cacheDir = DEFAULT_CACHE_DIR, stageDir, offlineOnly = false } = {}) {
  const lock = loadLockManifest();
  const zipAsset = { ...lock.whisperCpp, file: lock.whisperCpp.zipFile, cacheName: lock.whisperCpp.zipFile };
  const modelAsset = { ...lock.model, cacheName: lock.model.file };
  const zipGot = ensureAsset(zipAsset, { cacheDir, offlineOnly });
  const modelGot = ensureAsset(modelAsset, { cacheDir, offlineOnly });
  const licensePath = path.join(cacheDir, lock.whisperCpp.licenseCache);
  if (!fs.existsSync(licensePath) && !offlineOnly) {
    spawnSync('curl.exe', ['-sL', '--fail', '--max-time', '30', '-o', licensePath, lock.whisperCpp.licenseUrl], { windowsHide: true });
  }

  const entries = readZipEntries(fs.readFileSync(zipGot.path));
  const serverEntry = entries.find((e) => /(^|\/)whisper-server\.exe$/i.test(e.name));
  if (!serverEntry) throw new Error('whisper zip 内未找到 whisper-server.exe');
  const prefix = serverEntry.name.slice(0, serverEntry.name.lastIndexOf('/') + 1);
  const binFiles = entries.filter((e) => {
    if (!e.name.startsWith(prefix)) return false;
    const rest = e.name.slice(prefix.length);
    if (rest.startsWith('bin/')) {
      const base = rest.slice(4);
      return !base.includes('/') && (/\.dll$/i.test(base) || /^whisper-server.*\.exe$/i.test(base));
    }
    if (rest.includes('/')) return false;
    return /\.dll$/i.test(rest) || /^whisper-server.*\.exe$/i.test(rest);
  });
  if (!binFiles.some((f) => /\.dll$/i.test(f.name))) throw new Error('whisper zip 内未收集到依赖 DLL');

  const target = path.resolve(stageDir || path.join(root, 'dist', 'electron-runtime', 'whisper'));
  writeStagedFiles(binFiles.map((e) => [path.basename(e.name), e.data]), target, /\.(exe|dll)$/i);
  const modelTarget = path.join(target, 'models', lock.model.file);
  fs.mkdirSync(path.dirname(modelTarget), { recursive: true });
  fs.copyFileSync(modelGot.path, modelTarget);
  if (fs.existsSync(licensePath)) fs.copyFileSync(licensePath, path.join(target, 'LICENSE.whisper.cpp'));
  return { whisperDir: target, modelPath: modelTarget, binarySha256: zipGot.sha256, modelSha256: modelGot.sha256, dllCount: binFiles.filter((f) => /\.dll$/i.test(f.name)).length, cached: zipGot.cached && modelGot.cached };
}

export function prepareTts({ cacheDir = DEFAULT_CACHE_DIR, ttsStageDir, offlineOnly = false } = {}) {
  const lock = loadLockManifest();
  const zipAsset = { ...lock.piper, file: lock.piper.zipFile, cacheName: lock.piper.zipFile };
  const zipGot = ensureAsset(zipAsset, { cacheDir, offlineOnly });
  const voiceGot = ensureAsset({ ...lock.ttsVoice, cacheName: lock.ttsVoice.file }, { cacheDir, offlineOnly });
  const cfgGot = ensureAsset({ ...lock.ttsVoice, url: lock.ttsVoice.configUrl, mirrors: lock.ttsVoice.configMirrors, size: lock.ttsVoice.configSize, sha256: lock.ttsVoice.configSha256, cacheName: lock.ttsVoice.configFile }, { cacheDir, offlineOnly });
  const licensePath = path.join(cacheDir, lock.piper.licenseCache);
  if (!fs.existsSync(licensePath) && !offlineOnly) {
    spawnSync('curl.exe', ['-sL', '--fail', '--max-time', '30', '-o', licensePath, lock.piper.licenseUrl], { windowsHide: true });
  }

  const entries = readZipEntries(fs.readFileSync(zipGot.path));
  const exeEntry = entries.find((e) => /(^|\/)piper\.exe$/i.test(e.name));
  if (!exeEntry) throw new Error('piper zip 内未找到 piper.exe');
  const prefix = exeEntry.name.slice(0, exeEntry.name.lastIndexOf('/') + 1);
  const keep = entries.filter((e) => e.name.startsWith(prefix) && /\.(exe|dll|onnx)$/i.test(e.name) || e.name.startsWith(prefix + 'espeak-ng-data/'));
  const target = path.resolve(ttsStageDir || path.join(root, 'dist', 'electron-runtime', 'tts'));
  writeStagedFiles(keep.map((e) => [e.name.slice(prefix.length), e.data]), target, null);
  const modelDir = path.join(target, 'models');
  if (fs.existsSync(modelDir)) {
    for (const name of fs.readdirSync(modelDir)) {
      if (/\.onnx(\.json)?$/i.test(name)) fs.rmSync(path.join(modelDir, name), { force: true });
    }
  }
  fs.mkdirSync(modelDir, { recursive: true });
  fs.copyFileSync(voiceGot.path, path.join(modelDir, lock.ttsVoice.file));
  fs.copyFileSync(cfgGot.path, path.join(modelDir, lock.ttsVoice.configFile));
  if (fs.existsSync(licensePath)) fs.copyFileSync(licensePath, path.join(target, 'LICENSE.piper.md'));
  return { ttsDir: target, ttsModelPath: path.join(modelDir, lock.ttsVoice.file), piperExe: path.join(target, 'piper.exe'), binarySha256: zipGot.sha256, cached: zipGot.cached && voiceGot.cached && cfgGot.cached };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

export async function runWhisperSmoke(whisperDir, { wavPath, timeoutMs = 90000, language = 'zh' } = {}) {
  const port = await freePort();
  const reqPath = '/' + crypto.randomBytes(16).toString('hex');
  const baseUrl = `http://127.0.0.1:${port}${reqPath}`;
  const modelRel = path.join('models', 'ggml-base-q5_1.bin');
  const started = Date.now();
  const child = spawn(path.join(whisperDir, 'whisper-server.exe'), [
    '--host', '127.0.0.1', '--port', String(port), '-t', String(Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4)))),
    '-m', modelRel, '-l', language, '--request-path', reqPath,
  ], { cwd: whisperDir, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
  let stderrTail = '';
  child.stderr?.on('data', (d) => { stderrTail = (stderrTail + String(d)).slice(-2000); });
  const childPid = child.pid;
  let exited = false;
  const exitPromise = new Promise((resolve) => { child.once('exit', (code) => { exited = true; resolve(code); }); });
  const cleanup = async () => {
    if (!exited) {
      try { child.stdin?.end(); } catch { /* ignore */ }
      child.kill();
      await Promise.race([exitPromise, new Promise((r) => setTimeout(r, 1500))]);
      if (!exited) spawnSync('taskkill', ['/PID', String(childPid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    }
  };
  try {
    const deadline = Date.now() + timeoutMs;
    let ready = false;
    while (Date.now() < deadline && !exited) {
      const res = await fetch(`${baseUrl}/health`, { redirect: 'error' }).catch(() => null);
      if (res?.ok) { ready = true; break; }
      await new Promise((r) => setTimeout(r, 200));
    }
    if (!ready) throw new Error(`whisper-server 未就绪（pid=${childPid}）: ${stderrTail}`);
    const readyMs = Date.now() - started;
    const audio = wavPath && fs.existsSync(wavPath) ? fs.readFileSync(wavPath) : buildSilenceWav();
    const t0 = Date.now();
    const form = new FormData();
    form.append('file', new Blob([audio], { type: 'audio/wav' }), 'sample.wav');
    form.append('temperature', '0');
    form.append('response_format', 'json');
    const inferRes = await fetch(`${baseUrl}/inference`, { method: 'POST', body: form, signal: AbortSignal.timeout(30000) });
    const body = await inferRes.text();
    if (!inferRes.ok) throw new Error(`inference HTTP ${inferRes.status}: ${body.slice(0, 300)}`);
    const json = JSON.parse(body);
    return { ok: true, pid: childPid, port, readyMs, inferenceMs: Date.now() - t0, text: String(json.text || '').trim(), raw: json };
  } finally {
    await cleanup();
  }
}

export function buildSilenceWav(seconds = 0.5, sampleRate = 16000) {
  const pcm = Buffer.alloc(Math.round(seconds * sampleRate) * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF'); h.writeUInt32LE(pcm.length + 36, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
  (async () => {
    const offlineOnly = argv.includes('--offline-only');
    const w = prepareWhisper({ stageDir: argOf('--stage-dir'), offlineOnly });
    const t = prepareTts({ ttsStageDir: argOf('--tts-stage-dir'), offlineOnly });
    const out = { ok: true, ...w, ...t, binarySha256: w.binarySha256, whisperBinarySha256: w.binarySha256, piperBinarySha256: t.binarySha256, cached: w.cached && t.cached };
    if (argv.includes('--smoke')) {
      out.smoke = await runWhisperSmoke(w.whisperDir, { wavPath: path.join(root, 'scripts', 'fixtures', 'voice-zh-short.wav') });
      if (!out.smoke.ok) throw new Error('whisper smoke 未通过');
    }
    const reportIdx = argv.indexOf('--report');
    if (reportIdx >= 0 && argv[reportIdx + 1]) fs.writeFileSync(path.resolve(argv[reportIdx + 1]), JSON.stringify(out, null, 2), { encoding: 'utf8' });
    console.log(JSON.stringify(out));
  })().catch((err) => { console.error(`[prepare-voice-runtime] ${err.message}`); process.exit(1); });
}
