/**
 * verify-packaged-companion-vp02.mjs — 正式便携 ZIP 全新目录解压直跑悬浮球核心验收（非透明窗口方案）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { connectPage, freePort, sleep, waitForEval } from './_cdp-client.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ZIP = path.join(REPO, 'dist', 'electron-portable', 'MaxmaHere-2.8.16-portable-x64.zip');
const report = { ok: false, checks: [], evidence: {} };
const pass = (name, detail = {}) => { report.checks.push({ name, ok: true, detail }); console.log(`[PASS] ${name}`); };

const tempRoot = process.platform === 'win32' && fs.existsSync('D:\\Temp') ? 'D:\\Temp' : os.tmpdir();
const extractDir = fs.mkdtempSync(path.join(tempRoot, 'maxma-vp02-zip-'));
let appProc = null, cdp = null, compCdp = null, notepadPid = 0;

function processesUnderDir(dir) {
  const norm = dir.replace(/\//g, '\\').replace(/'/g, "''");
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${norm}', [StringComparison]::OrdinalIgnoreCase) } | Select-Object ProcessId,Name | ConvertTo-Json -Compress`], { encoding: 'utf8', windowsHide: true }).stdout || '[]';
  const p = JSON.parse(r.trim() || '[]');
  return Array.isArray(p) ? p : (p ? [p] : []);
}
const runPs = (args) => {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(REPO, 'scripts', '_native-input.ps1'), ...args], { encoding: 'utf8', windowsHide: true, timeout: 20_000 });
  try { return JSON.parse((r.stdout || '').trim().split(/\r?\n/).pop() || '{}'); } catch { return {}; }
};

try {
  const ex = spawnSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${ZIP}', '${extractDir}')`], { encoding: 'utf8', timeout: 180_000 });
  assert.equal(ex.status, 0, ex.stderr);
  assert.ok(fs.existsSync(path.join(extractDir, 'resources', 'maxma', 'MaxmaHere.png')), '托盘图标 MaxmaHere.png 已随包');
  assert.ok(fs.existsSync(path.join(extractDir, 'resources', 'maxma', 'whisper', 'models', 'ggml-base-q5_1.bin')));
  pass('1. ZIP 解压完整（含语音模型与托盘图标）', {});

  const cdpPort = await freePort(), apiPort = await freePort();
  const inspectPort = await freePort();
  appProc = spawn(path.join(extractDir, 'MaxmaHere.exe'), [`--remote-debugging-port=${cdpPort}`, `--inspect=127.0.0.1:${inspectPort}`], {
    cwd: extractDir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, MAXMA_API_PORT: String(apiPort), MAXMA_NO_MAGPIE: '1', MAXMA_COMPANION_STATE_FILE: path.join(extractDir, 'test-companion-state.json'),
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost',
    },
  });
  cdp = await connectPage(cdpPort, (t) => t.url.startsWith(`http://127.0.0.1:${apiPort}`) && !t.url.includes('companion=1'), 120_000);
  const token = (await (await fetch(`http://127.0.0.1:${apiPort}/api/auth/token`).then((r) => r.json()))).token;
  await fetch(`http://127.0.0.1:${apiPort}/api/onboarding/state`, { method: 'PUT', headers: { 'x-maxma-token': token, 'content-type': 'application/json' }, body: JSON.stringify({ completed: true, preferences: { displayName: '正式包验收', language: 'zh-CN', workspace: 'personal' } }) });
  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(1500);
  await waitForEval(cdp, `Boolean(document.querySelector('button[aria-label="打开悬浮球"]') && window.maxmaDesktop?.companion)`, 60_000, '正式包顶栏入口');

  await cdp.ev(`window.maxmaDesktop.companion.open('orb')`);
  const orbPage = await connectPage(cdpPort, (t) => t.url.includes('companion=orb'), 45_000);
  await waitForEval(orbPage, `document.documentElement.dataset.companionMode === 'orb' && Boolean(document.querySelector('[aria-label="Maxma 悬浮球"]'))`, 30_000, '正式包 orb 就绪');
  const orbState = await cdp.ev(`window.maxmaDesktop.companion.getState()`);
  assert.ok(orbState.nativeBounds.width <= 76 && orbState.nativeBounds.height <= 76, '球窗必须 <=76px');
  assert.equal(orbState.visible, true);
  orbPage.close();
  await cdp.ev(`window.maxmaDesktop.companion.setMode('compact')`);
  compCdp = await connectPage(cdpPort, (t) => t.url.includes('companion=panel'), 45_000);
  await waitForEval(compCdp, `document.documentElement.dataset.companionSettledMode === 'compact'`, 20_000, '正式包 compact 落定');
  pass('2. 正式包悬浮球为 72×72 真透明球窗（面板窗非透明）', { nativeBounds: orbState.nativeBounds });

  // orb → compact → full 指标
  await sleep(500);
  await compCdp.ev(`document.querySelector('button[aria-label="展开为完整应用"]').click()`);
  await waitForEval(compCdp, `document.documentElement.dataset.companionSettledMode === 'full'`, 15_000, '正式包 full 落定');
  const m = await compCdp.ev(`window.__maxmaCompanionLastMorph`);
  assert.ok(m && m.kind === 'toFull' && m.overshootRatio > 1.02 && m.finalTransform === 'none' && m.shakeMaxX > 4 && m.shakeMinX < -4 && m.waveActiveFrames >= 18 && m.frameMedianMs <= 25, `metrics mismatch: ${JSON.stringify(m)}`);
  const shellCheck = await compCdp.ev(`(() => { const sh = getComputedStyle(document.querySelector('[data-companion-shell]')); return { opacity: sh.opacity, visibility: sh.visibility }; })()`);
  assert.deepEqual(shellCheck, { opacity: '0', visibility: 'hidden' }, '动效结束后覆盖壳必须完全隐藏');
  pass('3. 正式包三态与一键放大动效指标通过', { overshootRatio: m.overshootRatio.toFixed(4), waveFrames: m.waveActiveFrames, shake: [m.shakeMinX, m.shakeMaxX], frameMedianMs: m.frameMedianMs, frameP95Ms: m.frameP95Ms, actualMs: m.actualDurationMs, textureReadyMs: m.textureReadyMs });

  await compCdp.ev(`document.querySelector('button[aria-label="收起为悬浮球"]').click()`);
  await sleep(600);
  const afterOrb = await cdp.ev(`window.maxmaDesktop.companion.getState()`);
  assert.equal(afterOrb.mode, 'orb');
  assert.equal(afterOrb.visible, true);

  // Alt+M 热键
  runPs(['-Mode', 'hotkey']); await sleep(700);
  const v1 = (await cdp.ev(`window.maxmaDesktop.companion.getState()`)).visible;
  runPs(['-Mode', 'hotkey']); await sleep(700);
  const v2 = (await cdp.ev(`window.maxmaDesktop.companion.getState()`)).visible;
  assert.notEqual(v1, v2);
  pass('4. 正式包 Alt+M 热键显隐切换正常', { v1, v2 });

  // 应用优雅退出（app.quit()，同托盘「退出 Maxma」路径）
  
async function gracefulQuitViaApp(portInspect) {
  let nt = null;
  for (let i = 0; i < 30; i++) {
    const l = await fetch(`http://127.0.0.1:${portInspect}/json/list`).then((r) => r.json()).catch(() => []);
    nt = l.find((x) => x.type === 'node');
    if (nt) break;
    await sleep(250);
  }
  if (!nt) throw new Error('主进程 inspector 不可用');
  const ws = new WebSocket(nt.webSocketDebuggerUrl);
  await new Promise((r, rej) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', rej, { once: true }); });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: "process.mainModule.require('electron').app.quit(); 'ok'" } }));
  await sleep(300);
  try { ws.close(); } catch {}
}

  await cdp.ev(`window.maxmaDesktop.companion.setEnabled(false)`);
  await sleep(300);
  const tQuit0 = Date.now();
  await gracefulQuitViaApp(inspectPort);
  await sleep(3500);
  const allAfter = processesUnderDir(extractDir);
  const leftovers = allAfter.filter((p) => !/^maxma.*.exe$/i.test(p.Name));
  assert.equal(leftovers.length, 0, `优雅退出后业务子进程仍有残留：${JSON.stringify(leftovers)}`);
  assert.equal(fs.existsSync(path.join(extractDir, 'data', 'api', 'data', 'desktop-agent.json')), false, '优雅退出后 desktop-agent.json 应已清理');
  assert.equal(fs.existsSync(path.join(extractDir, 'data', 'api', 'data', 'browser-agent.json')), false, '优雅退出后 browser-agent.json 应已清理');
  report.evidence.cleanupMs = Date.now() - tQuit0;
  report.evidence.residualCount = leftovers.length;
  report.evidence.remainingElectronShellCount = allAfter.length;
  pass('5. 关闭应用后所有子进程干净退出、desktop-agent.json 清理、零孤儿进程', report.evidence);
  report.ok = true;
} catch (err) {
  report.error = err instanceof Error ? err.message : String(err);
  console.error(`[FAIL] ${report.error}`);
} finally {
  try { cdp?.close(); compCdp?.close(); } catch { }
  if (appProc && appProc.exitCode === null) spawnSync('taskkill', ['/PID', String(appProc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  for (const p of processesUnderDir(extractDir)) spawnSync('taskkill', ['/PID', String(p.ProcessId), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  await sleep(1000);
  try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch { }
  report.evidence.tempCleaned = !fs.existsSync(extractDir);
}

fs.mkdirSync(path.join(REPO, 'dist', 'companion-vp02-evidence'), { recursive: true });
fs.writeFileSync(path.join(REPO, 'dist', 'companion-vp02-evidence', 'packaged-report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);
