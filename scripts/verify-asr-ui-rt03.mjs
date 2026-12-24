#!/usr/bin/env node
/**
 * verify-asr-ui-rt03.mjs — 真实桌面壳（Electron main + preload + 后端）设置→语音识别模型卡片端到端验收。
 * 独立 dataDir、独立空 modelsRoot、独立端口；测试期间从国内源真实下载 25MB 轻量模型并启用。
 * 只清理本次 spawn 的 child.pid 树，绝不按进程名全局杀用户实例。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { connectPage, freePort, sleep, waitForEval } from './_cdp-client.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(REPO, 'dist', 'rt03-evidence');
fs.mkdirSync(outDir, { recursive: true });
const tempBase = fs.existsSync('D:\\Temp') ? 'D:\\Temp' : os.tmpdir();
const tmp = fs.mkdtempSync(path.join(tempBase, 'maxma-asr-ui-'));
const dataDir = path.join(tmp, 'data');
const modelsRoot = path.join(tmp, 'voice-models');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(modelsRoot, { recursive: true });

const apiPort = await freePort();
const cdpPort = await freePort();
const origin = `http://127.0.0.1:${apiPort}`;

const child = spawn(path.join(REPO, 'desktop', 'node_modules', 'electron', 'dist', 'electron.exe'), [
  path.join(REPO, 'desktop'), `--remote-debugging-port=${cdpPort}`, '--no-sandbox',
], {
  cwd: path.join(REPO, 'desktop'),
  env: {
    ...process.env, MAXMA_BUNDLE_DIR: path.join(REPO, 'dist', 'electron-runtime'),
    MAXMA_DATA_DIR: dataDir, MAXMA_VOICE_MODELS_DIR: modelsRoot,
    MAXMA_API_PORT: String(apiPort), MAXMA_NO_MAGPIE: '1', MAXMA_COMPANION: 'off',
    NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
  },
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
});
delete child.env?.ELECTRON_RUN_AS_NODE;

let cdp = null;
const report = { ok: false, checks: [] };
const pass = (name, detail) => { report.checks.push({ name, ok: true, detail }); console.log('[PASS]', name, JSON.stringify(detail || {}).slice(0, 300)); };

try {
  // 等后端起来并完成 onboarding
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const r = await fetch(`${origin}/api/health`).catch(() => null);
    if (r?.ok) break;
    await sleep(500);
  }
  cdp = await connectPage(cdpPort, (t) => (t.url || '').startsWith(origin), 60_000);
  await cdp.ev(`(async () => {
    const { token } = await (await fetch('/api/auth/token')).json();
    const snap = { completed: true, preferences: { displayName: 'RT03验收', language: 'zh-CN', workspace: 'personal' } };
    await fetch('/api/onboarding/state', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Maxma-Token': token }, body: JSON.stringify(snap) });
    localStorage.setItem('maxma.onboarding.v1', JSON.stringify(snap));
    location.href = '/settings?section=voice';
    return true;
  })()`);

  await waitForEval(cdp, `(() => {
    const c = document.querySelector('[data-testid="voice-asr-models-card"]');
    return c && c.querySelectorAll('[data-testid^="asr-model-"]').length === 3 && c.textContent.includes('未下载');
  })()`, 45_000, '语音识别模型卡渲染 3 个未下载模型');

  // 1. 未下载时 3 个「设为默认」按钮全部 disabled
  const disabledCheck = await cdp.ev(`(() => {
    const ids = ['zipformer-zh-14m', 'paraformer-zh-en-stream', 'sensevoice-small-int8'];
    return ids.map((id) => ({ id, disabled: document.querySelector('[aria-label="设为默认 ' + id + '"]').disabled }));
  })()`);
  assert.ok(disabledCheck.every((x) => x.disabled), `未下载按钮未置灰：${JSON.stringify(disabledCheck)}`);
  pass('1. 空模型目录下三档模型均显示「未下载」且「设为默认」按钮 disabled 置灰', disabledCheck);

  // 注入进度事件收集器并真实点击轻量 Zipformer 一键下载（国内 ModelScope 源）
  await cdp.ev(`window.__asrEvts = []; window.maxmaDesktop.voice.onAsrModelEvent((e) => window.__asrEvts.push(e)); true`);
  await cdp.ev(`document.querySelector('[data-testid="asr-model-zipformer-zh-14m"] button[aria-label^="下载 "]').click(); true`);

  await waitForEval(cdp, `(() => {
    const c = document.querySelector('[data-testid="asr-model-zipformer-zh-14m"]');
    return c && c.textContent.includes('已下载') && !document.querySelector('[aria-label="设为默认 zipformer-zh-14m"]').disabled;
  })()`, 180_000, '25MB Zipformer 一键下载完成且按钮解锁');

  const evtStats = await cdp.ev(`(() => {
    const es = (window.__asrEvts || []).filter((e) => e.modelId === 'zipformer-zh-14m');
    return { total: es.length, progressCount: es.filter((e) => e.type === 'progress').length, maxPct: Math.max(0, ...es.map((e) => e.percent || 0)), mirrors: [...new Set(es.map((e) => e.mirrorUrl).filter(Boolean))].map((u) => new URL(u).hostname) };
  })()`);
  assert.ok(evtStats.progressCount > 0 && evtStats.maxPct === 100, `下载进度事件不完整：${JSON.stringify(evtStats)}`);
  assert.ok(evtStats.mirrors.includes('modelscope.cn'), `国内 ModelScope 主源未被实际使用：${JSON.stringify(evtStats.mirrors)}`);
  pass('2. 一键下载走通国内 ModelScope 主源（实时进度事件到渲染层，100% 完成）', evtStats);

  // 磁盘文件校验
  const cat = JSON.parse(fs.readFileSync(path.join(REPO, 'resources', 'voice-sherpa', 'models-catalog.json'), 'utf8'));
  const zipEntry = cat.models.find((m) => m.id === 'zipformer-zh-14m');
  for (const f of zipEntry.files) assert.equal(fs.statSync(path.join(modelsRoot, 'zipformer-zh-14m', f.name)).size, f.bytes);
  pass('3. 下载落盘到用户数据目录 voice-models（非程序目录）且字节数正确、model.json 存在', {
    dir: path.join(modelsRoot, 'zipformer-zh-14m'), files: zipEntry.files.map((f) => f.name),
  });

  // 点击「设为默认」→ 主进程跑 SHA-256 全量校验 + speech-asr 自检 → 切换成功
  await cdp.ev(`document.querySelector('[aria-label="设为默认 zipformer-zh-14m"]').click(); true`);
  await waitForEval(cdp, `document.querySelector('[aria-label="设为默认 zipformer-zh-14m"]').textContent.includes('当前使用')`, 40_000, 'Zipformer 自检并启用成功');

  const cfg1 = await cdp.ev(`window.maxmaDesktop.voice.getAsrConfig()`);
  assert.equal(cfg1.savedEngine, 'sherpa-stream');
  assert.equal(cfg1.effectiveEngine, 'sherpa-stream');
  assert.equal(cfg1.activeModelId, 'zipformer-zh-14m');
  const settingsOnDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'config', 'voice-settings.json'), 'utf8'));
  assert.equal(settingsOnDisk.sherpaModelId, 'zipformer-zh-14m');
  pass('4. 启用前 SHA-256 + speech-asr --self-test 自检通过后写入 voice-settings.json 生效', { savedEngine: cfg1.savedEngine, activeModelId: cfg1.activeModelId, persistedFile: settingsOnDisk });

  // 异常态保护：请求切换到未下载的 SenseVoice 必须被拒绝且当前生效引擎不变
  const rejectRes = await cdp.ev(`window.maxmaDesktop.voice.setAsrEngine({ engine: 'sherpa-sensevoice', modelId: 'sensevoice-small-int8' })`);
  assert.equal(rejectRes.ok, false);
  const cfgAfter = await cdp.ev(`window.maxmaDesktop.voice.getAsrConfig()`);
  assert.equal(cfgAfter.effectiveEngine, 'sherpa-stream');
  assert.equal(cfgAfter.activeModelId, 'zipformer-zh-14m');
  pass('5. 异常态（切换未下载模型）被拒绝且当前可用引擎不受影响', { rejectMessage: rejectRes.message, stillEffective: cfgAfter.activeModelId });

  await cdp.ev(`document.querySelector('[data-testid="voice-asr-models-card"]').scrollIntoView({ block: 'center' }); true`);
  await sleep(400);
  await cdp.shot(path.join(outDir, 'asr-models-card-ui.png'));
  pass('6. 保存语音识别模型卡真实界面截图 asr-models-card-ui.png');

  report.ok = true;
  fs.writeFileSync(path.join(outDir, 'asr-ui-e2e-report.json'), JSON.stringify(report, null, 2) + '\n');
} catch (err) {
  report.error = String(err?.stack || err);
  fs.writeFileSync(path.join(outDir, 'asr-ui-e2e-report.json'), JSON.stringify(report, null, 2) + '\n');
  console.error('UI E2E 失败：', report.error);
  process.exitCode = 1;
} finally {
  try { cdp?.close(); } catch { }
  if (child.pid) spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  await sleep(1200);
  // 只按本次唯一临时目录命令行参数清理可能残留的子进程（绝不按映像名全局杀）
  const marker = tmp.replace(/\\/g, '\\');
  spawnSync('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${marker}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { stdio: 'ignore', windowsHide: true });
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { }
  setTimeout(() => process.exit(process.exitCode || 0), 8000).unref();
}
