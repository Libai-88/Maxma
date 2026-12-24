#!/usr/bin/env node
/**
 * verify-realtime-perf-rt00.mjs — RT-00 一键验收：真实基线测量 + 隔离后端 + 独立 Electron Chromium 渲染设置→语音性能卡。
 * 安全：全程独立端口、独立临时 dataDir；只清理本脚本 spawn 的子进程 PID 树，绝不触碰已有 MaxmaHere.exe 实例。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { connectPage, freePort, sleep, waitForEval } from './_cdp-client.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(REPO, 'dist', 'rt00-baseline');
fs.mkdirSync(outDir, { recursive: true });
const perfJsonl = path.join(outDir, 'perf-sample.jsonl');
const baselineJson = path.join(outDir, 'baseline.json');
const report = { ok: false, checks: [] };
const pass = (name, detail) => { report.checks.push({ name, ok: true, detail }); console.log(`[PASS] ${name}`); };

function maxmaPids() {
  const out = spawnSync('powershell.exe', ['-NoProfile', '-Command', "(Get-CimInstance Win32_Process -Filter \"Name='MaxmaHere.exe'\" | Measure-Object).Count"], { encoding: 'utf8', windowsHide: true }).stdout || '0';
  return Number(out.trim()) || 0;
}
function killTree(pid) {
  if (pid) spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
}

const userInstancesBefore = maxmaPids();
let backendChild = null;
let electronChild = null;
let cdp = null;
const tempRoot = process.platform === 'win32' && fs.existsSync('D:\\Temp') ? 'D:\\Temp' : os.tmpdir();
const tmp = fs.mkdtempSync(path.join(tempRoot, 'maxma-rt00-e2e-'));

try {
  // 1. 跑真实基线测量并产出性能样本 JSONL
  fs.rmSync(perfJsonl, { force: true });
  const bench = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'benchmark-realtime-baseline.mjs'), '--perf-jsonl', perfJsonl], { encoding: 'utf8', timeout: 180_000 });
  assert.equal(bench.status, 0, `benchmark 失败：${bench.stdout}\n${bench.stderr}`);
  const baseline = JSON.parse(fs.readFileSync(baselineJson, 'utf8'));
  pass('benchmark-realtime-baseline 生成 baseline.json 与 perf-sample.jsonl', {
    asrMedianMs: baseline.whisperBase.medianMs, piperMedianMs: baseline.piperWholeWav.medianMs,
    vadMeasuredMedianMs: baseline.vadPause.measuredLivePauseMs.medianMs,
  });

  // 2. 构建前端（保证包含 RealtimePerfCard）
  const clean = spawnSync(process.execPath, ['scripts/clean-dist.mjs'], { cwd: path.join(REPO, 'web'), encoding: 'utf8' });
  assert.equal(clean.status, 0, clean.stderr);
  const build = spawnSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], { cwd: path.join(REPO, 'web'), encoding: 'utf8', timeout: 180_000 });
  assert.equal(build.status, 0, `web build 失败：${build.stdout.slice(-1500)}\n${build.stderr.slice(-1500)}`);
  pass('web vite build 通过');

  // 3. 起隔离真实后端（只绑本机随机空闲口，独立数据目录）
  const apiPort = await freePort();
  const baseUrl = `http://127.0.0.1:${apiPort}`;
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  backendChild = spawn(path.join(REPO, 'bun-sidecar', 'bun.exe'), ['run', 'src/server.ts'], {
    cwd: path.join(REPO, 'bun-backend'),
    env: {
      ...process.env, MAXMA_BUN_PORT: String(apiPort), MAXMA_DATA_DIR: dataDir,
      MAXMA_BUNDLE_DIR: REPO, PI_CODING_AGENT_DIR: path.join(dataDir, 'pi'),
      MAXMA_REALTIME_PERF_FILE: perfJsonl, MAXMA_RUNTIME_DIAGNOSTICS: 'on',
      NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
    },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let backendLog = '';
  backendChild.stdout.on('data', (d) => { backendLog = (backendLog + String(d)).slice(-4000); });
  backendChild.stderr.on('data', (d) => { backendLog = (backendLog + String(d)).slice(-4000); });
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const r = await fetch(`${baseUrl}/api/health`).catch(() => null);
    if (r?.ok) break;
    await sleep(500);
  }

  assert.equal((await fetch(`${baseUrl}/api/diagnostics/realtime-perf`)).status, 401, '无 token 必须 401');
  assert.equal((await fetch(`${baseUrl}/api/diagnostics/realtime-perf`, { headers: { 'x-maxma-token': 'wrong' } })).status, 401, '错 token 必须 401');
  const tokenRes = await (await fetch(`${baseUrl}/api/auth/token`)).json();
  const authedRes = await fetch(`${baseUrl}/api/diagnostics/realtime-perf`, { headers: { 'x-maxma-token': tokenRes.token } });
  assert.equal(authedRes.status, 200, '正确 token 必须 200');
  pass('真实后端 GET /api/diagnostics/realtime-perf 鉴权（401/401/200）通过');

  // 4. 用项目自带 Electron Chromium（不加载 Maxma 主壳）打开设置-语音页
  const cdpPort = await freePort();
  const shellDir = path.join(tmp, 'shell');
  fs.mkdirSync(shellDir, { recursive: true });
  fs.writeFileSync(path.join(shellDir, 'package.json'), JSON.stringify({ name: 'rt00-e2e', main: 'main.cjs' }));
  fs.writeFileSync(path.join(shellDir, 'main.cjs'), [
    "const { app, BrowserWindow } = require('electron');",
    "app.setPath('userData', process.env.E2E_USER_DATA);",
    "app.whenReady().then(() => { const w = new BrowserWindow({ show: false, width: 1440, height: 1050 }); w.loadURL(process.env.E2E_URL); });",
  ].join('\n'));

  electronChild = spawn(path.join(REPO, 'desktop', 'node_modules', 'electron', 'dist', 'electron.exe'), [
    shellDir, `--remote-debugging-port=${cdpPort}`, '--no-sandbox', '--disable-gpu',
  ], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, E2E_URL: `${baseUrl}/settings?section=voice`, E2E_USER_DATA: path.join(tmp, 'electron-profile'), NO_PROXY: '127.0.0.1,localhost' },
    stdio: 'ignore', windowsHide: true,
  });

  cdp = await connectPage(cdpPort, (t) => (t.url || '').startsWith(baseUrl), 60_000);
  await cdp.ev(`(async () => {
    const { token } = await (await fetch('/api/auth/token')).json();
    const snap = { completed: true, preferences: { displayName: 'RT00验收', language: 'zh-CN', workspace: 'personal' } };
    await fetch('/api/onboarding/state', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Maxma-Token': token }, body: JSON.stringify(snap) });
    localStorage.setItem('maxma.onboarding.v1', JSON.stringify(snap));
    location.href = '/settings?section=voice';
    return true;
  })()`);

  const expectedAsr = `${Math.round(baseline.whisperBase.medianMs)} ms`;
  await waitForEval(cdp, `(() => {
    const el = document.querySelector('[data-testid="realtime-perf-card"]');
    return el && el.textContent.includes(${JSON.stringify(expectedAsr)}) && !el.textContent.includes('正在加载');
  })()`, 45_000, '性能卡渲染真实 ASR 中位数');

  const cardText1 = await cdp.ev(`document.querySelector('[data-testid="realtime-perf-card"]').textContent`);
  assert.ok(cardText1.includes('实时链路性能看板'), cardText1);
  assert.ok(cardText1.includes('tool_search 调用：1 次'), `tool_search 计数不符：${cardText1}`);
  assert.ok(cardText1.includes('渠道未返回'), `缺失缓存字段未显示渠道未返回：${cardText1}`);
  assert.ok(cardText1.includes(`${Math.round(baseline.piperWholeWav.medianMs)} ms`), `Piper 耗时未展示：${cardText1}`);
  pass('设置→语音卡片显示真实 ASR/TTS 耗时、tool_search=1、无缓存字段显示「渠道未返回」');

  // 5. 追加一条有缓存命中的记录，点刷新按钮验证更新与比例展示
  fs.appendFileSync(perfJsonl, `${JSON.stringify({ at: Date.now(), kind: 'llm', promptTokens: 1000, cachedTokens: 800, completionTokens: 50, ttftMs: 420, firstToolCallMs: 900, toolRoundtrips: 1, toolSearchCount: 0 })}\n`);
  await cdp.ev(`document.querySelector('[aria-label="刷新实时性能数据"]').click(); true`);
  await waitForEval(cdp, `document.querySelector('[data-testid="realtime-perf-card"]').textContent.includes('800 / 1000 tokens（80%）') && document.querySelector('[data-testid="realtime-perf-card"]').textContent.includes('tool_search 调用：0 次')`, 15_000, '缓存命中比例刷新');
  pass('追加缓存命中记录后点刷新显示 800/1000 tokens（80%）且 tool_search=0 次');

  await cdp.ev(`document.querySelector('[data-testid="realtime-perf-card"]').scrollIntoView({ block: 'center' }); true`);
  await sleep(300);
  await cdp.shot(path.join(outDir, 'settings-voice-perf.png'));
  pass('保存设置-语音页性能卡截图 settings-voice-perf.png');

  report.ok = true;
  fs.writeFileSync(path.join(outDir, 'rt00-e2e-report.json'), JSON.stringify(report, null, 2));
  console.log('RT-00 E2E 全部通过');
} catch (err) {
  report.error = String(err?.stack || err);
  fs.writeFileSync(path.join(outDir, 'rt00-e2e-report.json'), JSON.stringify(report, null, 2));
  console.error('RT-00 E2E 失败：', report.error);
  process.exitCode = 1;
} finally {
  try { cdp?.close(); } catch { /* 忽略 */ }
  killTree(electronChild?.pid);
  killTree(backendChild?.pid);
  await sleep(800);
  assert.equal(maxmaPids(), userInstancesBefore, '严禁影响用户正在运行的 MaxmaHere 实例');
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows 文件句柄延迟释放可重试 */ }
}
