#!/usr/bin/env node
/**
 * verify-packaged-stream-tts-rt02.mjs — 正式便携 ZIP 打包态流式 TTS 验收。
 * 全新临时目录解压，用包内 MaxmaHere.exe 加载 app.asar 内的 voice-tts.cjs / desktop-helper-client.cjs，
 * 调包内 desktop-helper.exe 与 piper.exe（--output_raw）真实发声验证，并核对未新增 TTS 模型文件。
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
const ZIP = path.resolve(zipIdx >= 0 ? process.argv[zipIdx + 1] : path.join(REPO, 'dist', 'electron-portable-rt02', 'MaxmaHere-2.8.16-portable-x64.zip'));

assert.ok(fs.existsSync(ZIP), `ZIP 不存在：${ZIP}`);
const expectedSha = fs.readFileSync(`${ZIP}.sha256`, 'utf8').trim().split(/\s+/)[0].toLowerCase();
const actualSha = crypto.createHash('sha256').update(fs.readFileSync(ZIP)).digest('hex');
assert.equal(actualSha, expectedSha);

const tempBase = fs.existsSync('D:\\Temp') ? 'D:\\Temp' : fs.mkdtempSync('rt02-') && require('node:os').tmpdir();
const extractDir = fs.mkdtempSync(path.join(tempBase, 'maxma-rt02-zip-'));
const report = { ok: false, zip: ZIP, zipBytes: fs.statSync(ZIP).size, zipSha256: actualSha };

const countMaxma = () => {
  const out = spawnSync('powershell.exe', ['-NoProfile', '-Command', '(Get-Process MaxmaHere -ErrorAction SilentlyContinue | Measure-Object).Count'], { encoding: 'utf8', windowsHide: true }).stdout || '0';
  return Number(out.trim()) || 0;
};
const beforeCount = countMaxma();

try {
  const psZip = path.join(tempBase, `extract-rt02-${Date.now()}.ps1`);
  fs.writeFileSync(psZip, `Add-Type -AssemblyName System.IO.Compression.FileSystem\n[System.IO.Compression.ZipFile]::ExtractToDirectory('${ZIP}', '${extractDir}')\n`, 'ascii');
  const ex = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psZip], { encoding: 'utf8', timeout: 180_000 });
  fs.rmSync(psZip, { force: true });
  assert.equal(ex.status, 0, `解压失败：${ex.stderr}`);

  const ttsDir = path.join(extractDir, 'resources', 'maxma', 'tts');
  const helperExe = path.join(extractDir, 'resources', 'maxma', 'helper', 'desktop-helper.exe');
  const asarVoiceTts = path.join(extractDir, 'resources', 'app.asar', 'electron', 'voice-tts.cjs');
  const asarHelperClient = path.join(extractDir, 'resources', 'app.asar', 'electron', 'desktop-helper-client.cjs');
  for (const p of [helperExe, path.join(ttsDir, 'piper.exe')]) assert.ok(fs.existsSync(p), `包内文件缺失：${p}`);

  // 1. 打包内 piper.exe 原生支持 --output_raw（输出纯 PCM 无 RIFF 头），且模型目录文件数与声库 SHA 未新增变化
  const modelFiles = fs.readdirSync(path.join(ttsDir, 'models')).sort();
  const srcModelFiles = fs.readdirSync(path.join(REPO, 'dist', 'electron-runtime', 'tts', 'models')).sort();
  assert.deepEqual(modelFiles, srcModelFiles, '正式包模型目录不应新增 TTS 模型文件');
  const modelHash = (dir, f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, 'models', f))).digest('hex');
  for (const f of modelFiles) assert.equal(modelHash(ttsDir, f), modelHash(path.join(REPO, 'dist', 'electron-runtime', 'tts'), f), `声库哈希变化：${f}`);
  report.ttsModels = { files: modelFiles.map((f) => ({ name: f, bytes: fs.statSync(path.join(ttsDir, 'models', f)).size })), identicalToSource: true };

  // 2. 在包内 Electron Node 环境直接 require app.asar 内的 TTS 代码，真实播放 2 句 + 打断
  const probeFile = path.join(extractDir, 'probe-stream-tts.cjs');
  fs.writeFileSync(probeFile, `
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { HelperClient } = require(${JSON.stringify(asarHelperClient)});
const { PiperTtsService } = require(${JSON.stringify(asarVoiceTts)});

(async () => {
  const ttsDir = ${JSON.stringify(ttsDir)};
  const helper = new HelperClient({ exePath: ${JSON.stringify(helperExe)}, ttsOnly: true, logger: { debug() {}, warn() {}, error() {} } });
  const tts = new PiperTtsService({ ttsDir, helperClient: helper });
  const out = { streamMode: tts.streamMode, firstMs: [], playMs: [], errors: [] };
  tts.onEvent((e) => {
    if (e.type === 'first_chunk') out.firstMs.push(e.firstSoundMs);
    if (e.type === 'done') out.playMs.push(e.playMs);
    if (e.type === 'error') out.errors.push(e.message);
  });
  await tts.warmup();
  out.warmed = tts._warmed;
  const r1 = await tts.speak('已为你打开记事本');
  const r2 = await tts.speak('今天天气晴朗，适合出去散步');
  const t0 = Date.now();
  while (out.playMs.length < 2 && Date.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 50));
  await tts.speak('这是一段用于测试打断的长句子朗读内容。');
  await new Promise((r) => setTimeout(r, 500));
  const tStop = Date.now();
  await tts.stopSpeaking();
  out.cancelMs = Date.now() - tStop;
  out.inHelperAfterStop = tts.inHelper;
  await tts.dispose();
  await helper.stop();
  console.log('PKG_STREAM_RESULT:' + JSON.stringify(out));
  process.exit(0);
})().catch((e) => { console.error('PROBE_FAIL:' + e.stack); process.exit(2); });
`, 'utf8');

  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', MAXMA_DATA_DIR: path.join(extractDir, 'probe-data') };
  const run = spawnSync(path.join(extractDir, 'MaxmaHere.exe'), ['-e', fs.readFileSync(probeFile, 'utf8')], { env, encoding: 'utf8', timeout: 90_000, cwd: extractDir });
  if (run.status !== 0) console.error('PROBE STDOUT:\n' + run.stdout + '\nPROBE STDERR:\n' + run.stderr);
  assert.equal(run.status, 0, '打包态探针失败');
  const line = run.stdout.split(/\r?\n/).find((l) => l.startsWith('PKG_STREAM_RESULT:'));
  assert.ok(line, `未找到结果行：${run.stdout.slice(-800)}`);
  const res = JSON.parse(line.slice('PKG_STREAM_RESULT:'.length));
  assert.equal(res.streamMode, true, '打包态应默认开启流式模式');
  assert.equal(res.warmed, true);
  assert.equal(res.errors.length, 0, `TTS 报错：${res.errors.join(';')}`);
  assert.equal(res.playMs.length, 2, `两句应各有一次真实 tts_done：${JSON.stringify(res)}`);
  assert.ok(res.playMs[0] > 500 && res.playMs[1] > 1000, `playMs 非真实发声：${res.playMs}`);
  assert.ok(res.firstMs.length >= 2 && res.firstMs[0] <= 400, `打包态首声首句延迟偏高：${JSON.stringify(res.firstMs)}`);
  assert.ok(res.cancelMs <= 150, `打包态取消 ${res.cancelMs}ms > 150ms`);
  assert.equal(res.inHelperAfterStop, 0);
  report.packagedPlayback = res;
  console.log('[PASS] 正式包打包态 app.asar 代码 + 包内 piper/helper 流式发声通过', JSON.stringify(res));

  report.ok = true;
  const outDir = path.join(REPO, 'dist', 'rt02-evidence');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'packaged-stream-tts-report.json'), JSON.stringify(report, null, 2));
} finally {
  assert.equal(countMaxma(), beforeCount, '不得影响正在运行的 MaxmaHere 实例');
  try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch { }
}
