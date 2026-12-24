#!/usr/bin/env node
/**
 * prepare-sherpa-runtime.mjs — 暂存 sherpa-onnx C API 引擎（仅 3 个必需 DLL）+ speech-asr.exe + 模型目录到运行时目录。
 * 锁定官方 v1.13.8 tag 与 engine-lock.json 中的 tar.bz2 / DLL SHA-256；模型文件绝不打进运行时目录（按需下载到用户数据目录）。
 * 用法：node scripts/prepare-sherpa-runtime.mjs [--stage-dir <dir>] [--offline]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { buildSpeechAsr } from './build-speech-asr.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(fs.readFileSync(path.join(root, 'resources', 'voice-sherpa', 'engine-lock.json'), 'utf8'));

function sha256File(p) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(p));
  return h.digest('hex');
}

export function assertSafeTarEntryName(name) {
  if (!name || name.includes('\0') || /^[a-zA-Z]:/.test(name) || name.startsWith('/') || name.startsWith('\\')) {
    throw new Error(`不安全的归档路径: ${name}`);
  }
  const parts = name.split(/[\\/]+/);
  if (parts.some((x) => x === '..')) throw new Error(`归档路径含 .. 逃逸: ${name}`);
  return name;
}

// 极简 tar 读取（输入已解压为未压缩 tar Buffer）：只提取 entryAllowList 中精确列出的路径
export function extractWhitelistedFromTar(tarBuf, entryAllowList) {
  const wanted = new Map(entryAllowList.map((n) => [assertSafeTarEntryName(n).replace(/\\/g, '/'), n]));
  const out = new Map();
  let pos = 0;
  while (pos + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(pos, pos + 512);
    pos += 512;
    if (header.every((b) => b === 0)) break;
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    assertSafeTarEntryName(name);
    const sizeOct = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
    const size = parseInt(sizeOct || '0', 8);
    if (!Number.isFinite(size) || size < 0 || pos + size > tarBuf.length) throw new Error(`tar 头大小异常: ${name} size=${size}`);
    const typeflag = String.fromCharCode(header[156] || 48);
    if (wanted.has(name) && (typeflag === '0' || typeflag === '\0')) {
      out.set(wanted.get(name), Buffer.from(tarBuf.subarray(pos, pos + size)));
    }
    pos += Math.ceil(size / 512) * 512;
  }
  for (const rel of entryAllowList) if (!out.has(rel)) throw new Error(`归档内未找到期望文件: ${rel}`);
  return out;
}

function findBzip2() {
  const candidates = [process.env.BZIP2_BIN, 'bzip2', 'D:\\mingit\\usr\\bin\\bzip2.exe', 'D:\\mingit\\mingw64\\bin\\bzip2.exe'].filter(Boolean);
  for (const c of candidates) {
    const r = spawnSync(c, ['--version'], { encoding: 'utf8', windowsHide: true });
    if (!r.error) return c;
  }
  throw new Error('找不到 bzip2 可执行文件（用于解压引擎 tar.bz2）');
}

export async function prepareSherpaRuntime(stageDir, { offline = false, tarPathOverride = null } = {}) {
  stageDir = path.resolve(stageDir);
  fs.mkdirSync(stageDir, { recursive: true });
  const cacheDir = path.join(root, 'dist', 'cache', 'sherpa');
  fs.mkdirSync(cacheDir, { recursive: true });
  const cachedTar = path.join(cacheDir, lock.assetName);

  let tarPath = tarPathOverride || cachedTar;
  if (!tarPathOverride && (!fs.existsSync(tarPath) || sha256File(tarPath) !== lock.sha256)) {
    if (offline) throw new Error('离线模式下本地缺少已校验的引擎 tar.bz2');
    fs.rmSync(tarPath, { force: true });
    const part = `${tarPath}.part`;
    const res = await fetch(lock.url, { redirect: 'follow', signal: AbortSignal.timeout(300_000) });
    if (!res.ok) throw new Error(`下载 sherpa-onnx 引擎失败 HTTP ${res.status}`);
    const h = crypto.createHash('sha256');
    const chunks = [];
    for await (const ch of res.body) { const b = Buffer.from(ch); h.update(b); chunks.push(b); }
    fs.writeFileSync(part, Buffer.concat(chunks));
    const gotSha = h.digest('hex');
    if (gotSha !== lock.sha256) { fs.rmSync(part, { force: true }); throw new Error(`引擎 tar.bz2 SHA-256 不匹配：${gotSha}`); }
    fs.renameSync(part, cachedTar);
    tarPath = cachedTar;
  }

  const bzip2 = findBzip2();
  const dec = spawnSync(bzip2, ['-dc', tarPath], { maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  if (dec.status !== 0 || !dec.stdout?.length) throw new Error(`bzip2 解压失败：${String(dec.stderr || '').slice(0, 300)}`);

  const basePrefix = `sherpa-onnx-${lock.tag}-win-x64-shared-MD-Release-no-tts-lib/lib/`;
  const wantedRel = lock.dlls.map((d) => basePrefix + d.name);
  const files = extractWhitelistedFromTar(dec.stdout, wantedRel);

  for (const d of lock.dlls) {
    const buf = files.get(basePrefix + d.name);
    if (buf.length !== d.bytes) throw new Error(`DLL 大小不匹配：${d.name}`);
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    if (sha !== d.sha256) throw new Error(`DLL SHA-256 不匹配：${d.name}`);
    fs.writeFileSync(path.join(stageDir, d.name), buf);
  }

  fs.copyFileSync(path.join(root, 'resources', 'voice-sherpa', 'models-catalog.json'), path.join(stageDir, 'models-catalog.json'));
  fs.copyFileSync(path.join(root, 'resources', 'voice-sherpa', 'LICENSE.sherpa-onnx.txt'), path.join(stageDir, 'LICENSE.sherpa-onnx.txt'));

  const exeInfo = buildSpeechAsr(stageDir);
  const selfTest = spawnSync(path.join(stageDir, 'speech-asr.exe'), ['--self-test', '--dll-dir', stageDir], { encoding: 'utf8', timeout: 30_000, windowsHide: true });
  if (selfTest.status !== 0) throw new Error(`speech-asr 自检失败：${selfTest.stdout} ${selfTest.stderr}`);
  const stJson = JSON.parse(selfTest.stdout.trim().split(/\r?\n/).pop());
  if (!stJson.ok || !stJson.layoutOk) throw new Error('speech-asr 自检 JSON 异常');

  const manifest = {
    tag: lock.tag, stagedAt: new Date().toISOString(), speechAsrSha256: exeInfo.sha256, speechAsrBytes: exeInfo.exeBytes,
    dlls: lock.dlls, layoutOk: stJson.layoutOk, version: stJson.version, onnxruntime: stJson.onnxruntime,
    modelsBundledInBaseZip: false,
  };
  fs.writeFileSync(path.join(stageDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--stage-dir');
  const stageDir = i >= 0 ? path.resolve(args[i + 1]) : path.join(root, 'dist', 'electron-runtime', 'voice-sherpa');
  prepareSherpaRuntime(stageDir, { offline: args.includes('--offline') })
    .then((m) => console.log(JSON.stringify({ ok: true, stageDir, version: m.version, speechAsrBytes: m.speechAsrBytes })))
    .catch((e) => { console.error(String(e?.message || e)); process.exit(1); });
}
