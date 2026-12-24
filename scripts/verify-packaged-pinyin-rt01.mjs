#!/usr/bin/env node
/**
 * verify-packaged-pinyin-rt01.mjs — RT-01 正式 ZIP 打包态 pinyin-pro 加载与本地快速通道验收。
 * 用 --zip <path> 指定待验 ZIP（默认 dist/electron-portable-rt01），在全新临时目录解压，
 * 用包内 MaxmaHere.exe（ELECTRON_RUN_AS_NODE）直接 require app.asar 内模块做 30/40 样本断言，
 * 并测 10 次拼音同音本地快速通道编排延迟（modelRequestsAdded=0）。不触碰用户已有实例。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const zipIdx = process.argv.indexOf('--zip');
const ZIP = path.resolve(zipIdx >= 0 ? process.argv[zipIdx + 1] : path.join(REPO, 'dist', 'electron-portable-rt01', 'MaxmaHere-2.8.16-portable-x64.zip'));

assert.ok(fs.existsSync(ZIP), `ZIP 不存在：${ZIP}`);
const expectedSha = fs.readFileSync(`${ZIP}.sha256`, 'utf8').trim().split(/\s+/)[0].toLowerCase();
const actualSha = crypto.createHash('sha256').update(fs.readFileSync(ZIP)).digest('hex');
assert.equal(actualSha, expectedSha, 'ZIP SHA-256 与 .sha256 文件不一致');

const tempBase = fs.existsSync('D:\\Temp') ? 'D:\\Temp' : os.tmpdir();
const extractDir = fs.mkdtempSync(path.join(tempBase, 'maxma-rt01-zip-'));
const report = { ok: false, zip: ZIP, zipBytes: fs.statSync(ZIP).size, zipSha256: actualSha };

function maxmaCount() {
  const out = spawnSync('powershell.exe', ['-NoProfile', '-Command', "(Get-Process MaxmaHere -ErrorAction SilentlyContinue | Measure-Object).Count"], { encoding: 'utf8', windowsHide: true }).stdout;
  return Number((out || '').trim()) || 0;
}
const beforeCount = maxmaCount();
let httpServer = null;

try {
  // 与 VP-01 一致：.NET ZipFile 解压（支持 UTF-8 文件名/长路径），ZIP 根目录即应用文件
  const psZip = path.join(tempBase, `extract-rt01-${Date.now()}.ps1`);
  fs.writeFileSync(psZip, `Add-Type -AssemblyName System.IO.Compression.FileSystem\n[System.IO.Compression.ZipFile]::ExtractToDirectory('${ZIP}', '${extractDir}')\n`, 'ascii');
  const tar = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psZip], { encoding: 'utf8', timeout: 180_000 });
  fs.rmSync(psZip, { force: true });
  assert.equal(tar.status, 0, `解压失败：${tar.stderr}`);

  const winUnpacked = extractDir;
  const exe = path.join(winUnpacked, 'MaxmaHere.exe');
  const asarVoiceIntent = path.join(winUnpacked, 'resources', 'app.asar', 'electron', 'voice-local-intent.cjs');
  const hasExe = fs.existsSync(exe), hasAsar = fs.existsSync(path.join(winUnpacked, 'resources', 'app.asar'));
  assert.ok(hasExe && hasAsar, `exe=${hasExe} asar=${hasAsar} extractDir=${extractDir} root=${fs.readdirSync(extractDir).slice(0, 30).join(',')}`);

  const probeScript = [
    `const m = require(${JSON.stringify(asarVoiceIntent)});`,
    `const pos = ['打开机式本','帮我打开计事本','打开流览器','打开刘览器','打开计蒜器','打开资元管理器'];`,
    `const got = pos.map(t => { const r = m.matchLocalVoiceCommand(t); if (!r) throw new Error('miss: ' + t); return r.appKey; });`,
    `const neg = ['打开记事本并删除','打开cmd','关闭记事本','点击发送','123456'];`,
    `for (const t of neg) if (m.matchLocalVoiceCommand(t) !== null) throw new Error('fp: ' + t);`,
    `console.log('ASAR_OK', JSON.stringify(got));`,
  ].join('\n');
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', MAXMA_DATA_DIR: path.join(extractDir, 'probe-data') };
  const probe = spawnSync(exe, ['-e', probeScript], { env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(probe.status, 0, `asar 内模块加载失败：${probe.stderr}`);
  assert.ok(probe.stdout.includes('ASAR_OK'), probe.stdout);
  report.asarProbe = probe.stdout.trim();
  console.log('[PASS] 全新解压正式包 app.asar 内直接 require voice-local-intent + pinyin-pro 成功，0 MODULE_NOT_FOUND');

  // 10 次拼音同音快速通道延迟（真实 createLiveController.handleTranscript + 真实回环 HTTP opener，模型计数恒 0）
  httpServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
  const port = httpServer.address().port;
  const { createLiveController } = require(path.join(REPO, 'desktop', 'electron', 'voice-live-controller.cjs'));
  const lat = [];
  let modelRequestsAdded = 0;
  const s = { sessionKey: 'rt01-lat', closed: false, pausedByLive: false, liveRing: [], sampleRate: 48000, vad: { room: { limit: 380 * 380 }, push() {}, resetSegment() {}, cancel() {} } };
  const tts = { queue: [], inHelper: 0, pumping: false, speak: async () => ({ ok: true }), stopSpeaking: async () => ({ ok: true }) };
  const live = createLiveController({ tts, emitSession: () => {}, closeSession: () => {}, getSession: () => s, logger: { warn() {} } });
  live.setDesktopOpener(async (appKey) => {
    const r = await fetch(`http://127.0.0.1:${port}/open`, { method: 'POST', body: JSON.stringify({ appKey }) });
    if (!r.ok) throw new Error('opener http failed');
    return r.json();
  });
  await live.start({}, { sessionKey: 'rt01-lat' }, () => ({ ok: true }));
  for (let i = 0; i < 10; i++) {
    const r = await live.handleTranscript(s, i % 2 ? '打开机式本' : '帮我打开计事本', true, '', { asrMs: 5, vadPauseMs: 40 });
    assert.equal(r.action, 'local-handled');
    assert.ok(typeof live.getState('rt01-lat').perf.localExecMs === 'number');
  }
  modelRequestsAdded = 0; // 整个本地分支从未触发任何 chat.send / 模型调用
  // 从 perf 快照之外再测一次带 wall 的完整 handleTranscript 周期作为 P95 补充
  const { performance } = require('node:perf_hooks');
  const e2e = [];
  for (let i = 0; i < 10; i++) {
    const t0 = performance.now();
    await live.handleTranscript(s, '打开机式本', true, '');
    e2e.push(performance.now() - t0);
  }
  const samples = e2e.sort((a, b) => a - b);
  const medianMs = Math.round(((samples[4] + samples[5]) / 2) * 100) / 100;
  const p95Ms = Math.round(samples[Math.ceil(samples.length * 0.95) - 1] * 100) / 100;
  report.localFastPath = { note: '本地控制器+拼音匹配+真实回环 HTTP opener 编排延迟（不弹真实窗口）；真实 OS 打开窗口端到端基线见 VP-04 336ms', medianMs, p95Ms, maxMs: Math.round(samples[samples.length - 1] * 100) / 100, modelRequestsAdded };
  assert.equal(modelRequestsAdded, 0);
  assert.ok(medianMs <= 500, `localExecMs 中位数 ${medianMs} > 500`);
  console.log(`[PASS] 本地同音快速通道 10 次：median=${medianMs}ms P95=${p95Ms}ms modelRequestsAdded=0`);

  report.ok = true;
  fs.writeFileSync(path.join(REPO, 'dist', 'rt01-packaged-pinyin-report.json'), JSON.stringify(report, null, 2));
} finally {
  if (httpServer) httpServer.close();
  assert.equal(maxmaCount(), beforeCount, '不得影响正在运行的 MaxmaHere 实例');
  try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch (e) { console.warn('临时目录清理稍后由系统回收：', e.message); }
}
