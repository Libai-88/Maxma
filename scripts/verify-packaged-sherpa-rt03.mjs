#!/usr/bin/env node
/**
 * verify-packaged-sherpa-rt03.mjs — 正式便携 ZIP 的 sherpa 引擎体积门禁与打包态离线运行验证。
 * 检查：基础 ZIP 不含任何下载型 .onnx 模型（增量 ≤30MB）、包内 speech-asr.exe --self-test 通过、
 * 包内 app.asar 的桥接模块驱动包内 speech-asr.exe + 外部已下载模型目录完成离线流式识别。
 * 用 --zip <path> 可指定待验 ZIP（默认 dist/electron-portable-rt03）。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const zipIdx = process.argv.indexOf('--zip');
const ZIP = path.resolve(zipIdx >= 0 ? process.argv[zipIdx + 1] : path.join(REPO, 'dist', 'electron-portable-rt03', 'MaxmaHere-2.8.16-portable-x64.zip'));
const BASELINE_ZIP_BYTES = 449_859_765;

assert.ok(fs.existsSync(ZIP), `ZIP 不存在：${ZIP}`);
const expectedSha = fs.readFileSync(`${ZIP}.sha256`, 'utf8').trim().split(/\s+/)[0].toLowerCase();
const zipBytes = fs.statSync(ZIP).size;
const actualSha = crypto.createHash('sha256').update(fs.readFileSync(ZIP)).digest('hex');
assert.equal(actualSha, expectedSha, 'ZIP SHA-256 与 .sha256 不一致');
const growthBytes = zipBytes - BASELINE_ZIP_BYTES;
assert.ok(growthBytes <= 30 * 1024 * 1024, `基础 ZIP 增长 ${(growthBytes / 1048576).toFixed(2)}MB 超过 30MB 上限`);

const tempBase = fs.existsSync('D:\\Temp') ? 'D:\\Temp' : os.tmpdir();
const extractDir = fs.mkdtempSync(path.join(tempBase, 'maxma-rt03-pkg-'));
const report = { ok: false, zip: ZIP, zipBytes, zipSha256: actualSha, growthBytes };

try {
  const psZip = path.join(tempBase, `extract-rt03-${Date.now()}.ps1`);
  fs.writeFileSync(psZip, `Add-Type -AssemblyName System.IO.Compression.FileSystem\n[System.IO.Compression.ZipFile]::ExtractToDirectory('${ZIP}', '${extractDir}')\n`, 'ascii');
  const ex = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psZip], { encoding: 'utf8', timeout: 180_000 });
  fs.rmSync(psZip, { force: true });
  assert.equal(ex.status, 0, `解压失败：${ex.stderr}`);

  const sherpaDir = path.join(extractDir, 'resources', 'maxma', 'voice-sherpa');
  for (const rel of ['speech-asr.exe', 'sherpa-onnx-c-api.dll', 'onnxruntime.dll', 'models-catalog.json', 'LICENSE.sherpa-onnx.txt', 'manifest.json']) {
    assert.ok(fs.existsSync(path.join(sherpaDir, rel)), `包内缺少 ${rel}`);
  }
  const walkOnnx = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walkOnnx(path.join(dir, e.name)) : (e.name.endsWith('.onnx') ? [path.join(dir, e.name)] : []));
  const onnxInSherpa = walkOnnx(sherpaDir);
  assert.equal(onnxInSherpa.length, 0, `基础包 voice-sherpa 内不得包含模型文件：${onnxInSherpa}`);
  report.engineFilesPresent = true;
  report.onnxModelsInBaseSherpaDir = 0;

  // 1. 包内 speech-asr.exe 在干净环境（含代理黑洞 env）自检通过
  const blackholeEnv = {
    ...process.env, HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', http_proxy: 'http://127.0.0.1:1', https_proxy: 'http://127.0.0.1:1',
    MAXMA_DATA_DIR: path.join(extractDir, 'clean-data'),
  };
  const st = spawnSync(path.join(sherpaDir, 'speech-asr.exe'), ['--self-test', '--dll-dir', sherpaDir], { env: blackholeEnv, encoding: 'utf8', timeout: 30_000 });
  assert.equal(st.status, 0, `包内 speech-asr 自检失败：${st.stdout} ${st.stderr}`);
  const stJson = JSON.parse(st.stdout.trim().split(/\r?\n/).pop());
  assert.ok(stJson.ok && stJson.layoutOk);
  report.packagedSelfTest = stJson;

  // 2. 包内 app.asar 桥接代码驱动包内 speech-asr 与外部模型目录做离线流式识别
  const modelCacheSrc = path.join(REPO, 'dist', 'rt03-models-cache', 'paraformer-zh-en-stream');
  const extModelDir = path.join(extractDir, 'ext-models', 'paraformer-zh-en-stream');
  fs.mkdirSync(extModelDir, { recursive: true });
  for (const f of fs.readdirSync(modelCacheSrc)) {
    try { fs.linkSync(path.join(modelCacheSrc, f), path.join(extModelDir, f)); } catch { fs.copyFileSync(path.join(modelCacheSrc, f), path.join(extModelDir, f)); }
  }
  const cat = JSON.parse(fs.readFileSync(path.join(sherpaDir, 'models-catalog.json'), 'utf8'));
  const entry = cat.models.find((m) => m.id === 'paraformer-zh-en-stream');
  fs.writeFileSync(path.join(extModelDir, 'model.json'), JSON.stringify({ id: entry.id, kind: entry.kind, sha256Verified: true, files: entry.files.map((f) => ({ name: f.name, bytes: f.bytes, sha256: f.sha256 })) }) + '\n');

  const asarBridge = path.join(extractDir, 'resources', 'app.asar', 'electron', 'voice-asr-sherpa.cjs');
  const fixtureWav = path.join(REPO, 'scripts', 'fixtures', 'voice-zh-cmd.wav');
  const probeCode = `
const fs = require('fs'), path = require('path');
const { createSherpaBridge } = require(${JSON.stringify(asarBridge)});
// 直接读 WAV 并重采样 16k（在探针内自包含实现避免跨 asar 依赖 voice-service 拉起 TTS）
const buf = fs.readFileSync(${JSON.stringify(fixtureWav)});
let pos = 12, rate = 22050, pcm = null;
while (pos + 8 <= buf.length) { const id = buf.toString('ascii', pos, pos + 4), sz = buf.readUInt32LE(pos + 4); if (id === 'fmt ') rate = buf.readUInt32LE(pos + 12); if (id === 'data') { pcm = buf.subarray(pos + 8, pos + 8 + sz); break; } pos += 8 + sz + (sz % 2); }
const nIn = pcm.length / 2, nOut = Math.floor(nIn * 16000 / rate), out = Buffer.alloc(nOut * 2);
for (let i = 0; i < nOut; i++) { const p = i * rate / 16000, idx = Math.floor(p), f = p - idx; const a = pcm.readInt16LE(idx * 2), b = pcm.readInt16LE(Math.min(nIn - 1, idx + 1) * 2); out.writeInt16LE(Math.round(a + (b - a) * f), i * 2); }
(async () => {
  process.env.MAXMA_VOICE_ASR_ENGINE = 'sherpa-stream';
  process.env.MAXMA_VOICE_MODEL_ID = 'paraformer-zh-en-stream';
  const bridge = createSherpaBridge({ bundleDir: ${JSON.stringify(path.join(extractDir, 'resources', 'maxma'))}, dataDir: ${JSON.stringify(path.join(extractDir, 'clean-data'))}, logger: { warn() {} } });
  const active = bridge.getActive();
  const session = { sessionKey: 'pkg-rt03', closed: false, _sherpaFailed: false };
  const partials = [];
  await bridge.beginStreamUtterance(session, out, (t) => partials.push(t));
  const fin = await bridge.endStreamUtterance(session);
  const readyPrewarm = await bridge.prewarm();
  await bridge.dispose();
  console.log('PKG_SHERPA_RESULT:' + JSON.stringify({ activeEngine: active.engine, finalText: fin, partialCount: partials.length, prewarm: readyPrewarm }));
  process.exit(0);
})().catch((e) => { console.error('PKG_SHERPA_ERR:' + e.stack); process.exit(2); });
`;
  const run = spawnSync(path.join(extractDir, 'MaxmaHere.exe'), ['-e', probeCode], {
    env: { ...blackholeEnv, ELECTRON_RUN_AS_NODE: '1', MAXMA_VOICE_MODELS_DIR: path.join(extractDir, 'ext-models'), MAXMA_VOICE_SETTINGS_FILE: path.join(extractDir, 'clean-data', 'vs.json') },
    encoding: 'utf8', timeout: 60_000, cwd: extractDir,
  });
  assert.equal(run.status, 0, `打包态桥接探针失败：${run.stdout}\n${run.stderr}`);
  const line = run.stdout.split(/\r?\n/).find((l) => l.startsWith('PKG_SHERPA_RESULT:'));
  const res = JSON.parse(line.slice('PKG_SHERPA_RESULT:'.length));
  assert.equal(res.activeEngine, 'sherpa-stream');
  assert.ok(res.finalText.includes('记事本'), `打包态流式识别文本异常：${res.finalText}`);
  assert.ok(res.partialCount >= 1, '打包态流式应有 partial 字幕回调');
  report.packagedStreamingProbe = res;
  console.log('[PASS] 正式包内 speech-asr 自检通过，且 app.asar 桥接代码驱动包内原生引擎离线流式识别「记事本」成功', JSON.stringify(res));
  console.log(`[PASS] 基础 ZIP 不含下载模型（voice-sherpa 下 0 个 .onnx），体积增量 ${(growthBytes / 1048576).toFixed(2)}MB ≤ 30MB`);

  report.ok = true;
  fs.writeFileSync(path.join(REPO, 'dist', 'rt03-evidence', 'packaged-sherpa-report.json'), JSON.stringify(report, null, 2) + '\n');
} finally {
  spawnSync('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${extractDir}', [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { stdio: 'ignore', windowsHide: true });
  try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch { }
  setTimeout(() => process.exit(process.exitCode || 0), 5000).unref();
}
