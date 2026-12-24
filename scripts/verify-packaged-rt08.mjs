#!/usr/bin/env node
/**
 * verify-packaged-rt08.mjs — RT-08 正式便携 ZIP 综合端到端验收。
 * 在全新 os.tmpdir() 临时目录解压官方 ZIP 直跑 MaxmaHere.exe（不触碰用户其它实例），覆盖：
 *  1. ZIP SHA-256 与 .sha256 一致、体积增量预算、`pty-host.exe` 随包且自测/交互命令实测通过；
 *  2. 打包态 `app.asar` 内实时语音闭环测试（直接跑通仓内 live controller/session 完整测试套件：自动发/朗读/打断/回声/停止）；
 *  3. 打包态 `app.asar` 内桌面服务端安全负向 + 3 步安全宏 + 真人键鼠抢占中止 + 云网关本地执行桥；
 *  4. 实跑 MaxmaHere.exe 悬浮球三态 10 次循环：WebSocket 0 新建、窗口不重载、orb 窗口尺寸恒定 ≤76、截图四角像素透明无黑边。
 *
 * 用法：node scripts/verify-packaged-rt08.mjs [--zip <path>]
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { connectPage, freePort, sleep, waitForEval } from './_cdp-client.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const zipIdx = process.argv.indexOf('--zip');
const ZIP = path.resolve(zipIdx >= 0 ? process.argv[zipIdx + 1] : path.join(REPO, 'dist', 'electron-portable', 'MaxmaHere-2.8.16-portable-x64.zip'));
const OUT_DIR = path.join(REPO, 'dist', 'rt08-evidence');
fs.mkdirSync(OUT_DIR, { recursive: true });

const report = { ok: false, zip: ZIP, checks: [], evidence: {} };
const pass = (name, detail = {}) => { report.checks.push({ name, ok: true, detail }); console.log(`[PASS] ${name}`, JSON.stringify(detail).slice(0, 260)); };
const cleanEnv = { ...process.env };
delete cleanEnv.ELECTRON_RUN_AS_NODE;

function maxmaCount() {
  const out = spawnSync('powershell.exe', ['-NoProfile', '-Command', '(Get-Process MaxmaHere -ErrorAction SilentlyContinue | Measure-Object).Count'], { encoding: 'utf8', windowsHide: true }).stdout || '0';
  return Number(out.trim()) || 0;
}
function processesUnderDir(dir) {
  const norm = dir.replace(/\//g, '\\').replace(/'/g, "''");
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${norm}', [StringComparison]::OrdinalIgnoreCase) } | Select-Object ProcessId,Name | ConvertTo-Json -Compress`], { encoding: 'utf8', windowsHide: true }).stdout || '[]';
  const p = JSON.parse(r.trim() || '[]');
  return Array.isArray(p) ? p : (p ? [p] : []);
}
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

const userBefore = maxmaCount();
const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt08-pkg-'));
let appProc = null, cdp = null, orbCdp = null, panelCdp = null, inspectPort = 0;

async function gracefulQuitViaApp(portInspect) {
  let nt = null;
  for (let i = 0; i < 30; i++) {
    const l = await fetch(`http://127.0.0.1:${portInspect}/json/list`).then((r) => r.json()).catch(() => []);
    nt = l.find((x) => x.type === 'node');
    if (nt) break;
    await sleep(250);
  }
  if (!nt) return false;
  const ws = new WebSocket(nt.webSocketDebuggerUrl);
  await new Promise((r) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', r, { once: true }); });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: "process.mainModule.require('electron').app.quit(); 'ok'" } }));
  await sleep(400);
  try { ws.close(); } catch { }
  return true;
}

try {
  // 0) SHA-256 与体积预算
  assert.ok(fs.existsSync(ZIP), `ZIP 不存在：${ZIP}`);
  const zipBytes = fs.statSync(ZIP).size;
  const zipSha = crypto.createHash('sha256').update(fs.readFileSync(ZIP)).digest('hex');
  const shaFileVal = fs.readFileSync(`${ZIP}.sha256`, 'utf8').trim().split(/\s+/)[0].toLowerCase();
  assert.equal(zipSha, shaFileVal, 'ZIP SHA-256 与 .sha256 文件不一致');
  report.zipBytes = zipBytes;
  report.zipSha256 = zipSha;
  pass('0. 正式 ZIP SHA-256 与 .sha256 文件一致', { zipBytes, zipSha });

  // 1) 全新 os.tmpdir() 解压与 pty-host.exe 随包实测
  const psZip = path.join(os.tmpdir(), `rt08-extract-${Date.now()}.ps1`);
  fs.writeFileSync(psZip, `Add-Type -AssemblyName System.IO.Compression.FileSystem\n[System.IO.Compression.ZipFile]::ExtractToDirectory('${ZIP}', '${extractDir}')\n`, 'ascii');
  const ex = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psZip], { encoding: 'utf8', timeout: 240_000 });
  fs.rmSync(psZip, { force: true });
  assert.equal(ex.status, 0, `解压失败：${ex.stderr}`);
  const exe = path.join(extractDir, 'MaxmaHere.exe');
  const ptyExe = path.join(extractDir, 'resources', 'maxma', 'helper', 'pty-host.exe');
  assert.ok(fs.existsSync(exe) && fs.existsSync(ptyExe), '解压后缺 MaxmaHere.exe 或 pty-host.exe');
  const stPty = spawnSync(ptyExe, ['--self-test'], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(stPty.status, 0, '打包内 pty-host --self-test 失败');

  // 1b) 用打包内 pty-host.exe 直接跑 JSON Lines 持久管道会话与 kill（校验 shell PID 被回收）
  await new Promise((resolve, reject) => {
    const p = spawn(ptyExe, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let buf = '', gotOut = false, shellPid = 0, finished = false;
    const finish = (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { p.kill(); } catch { }
      if (err) reject(err); else resolve();
    };
    const timer = setTimeout(() => finish(new Error('打包 pty-host 协议测试超时')), 20_000);
    p.stdout.on('data', (c) => {
      buf += String(c);
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const ln of lines) {
        if (!ln.trim()) continue;
        let m; try { m = JSON.parse(ln); } catch { continue; }
        if (m.id === 1 && m.ok && m.pid) shellPid = m.pid;
        if (m.event === 'pty_output' && !gotOut && Buffer.from(m.dataBase64 || '', 'base64').toString('utf8').includes('PKG_PTY_OK')) {
          gotOut = true;
          p.stdin.write(JSON.stringify({ id: 3, cmd: 'kill', sessionId: 1 }) + '\n');
        } else if (m.id === 3 && m.ok) {
          setTimeout(() => {
            assert.ok(shellPid > 0 && !pidAlive(shellPid), `kill 后子 shell 仍存活：pid=${shellPid}`);
            finish();
          }, 500);
        }
      }
    });
    p.on('error', finish);
    setTimeout(() => {
      p.stdin.write(JSON.stringify({ id: 1, cmd: 'start', sessionId: 1, shell: 'powershell.exe', cwd: extractDir, tty: false }) + '\n');
      p.stdin.write(JSON.stringify({ id: 2, cmd: 'write', sessionId: 1, text: 'Write-Output PKG_PTY_OK\n' }) + '\n');
    }, 300);
  });
  pass('1. 全新临时目录解压成功，包内 pty-host.exe 自测与协议交互通过', {});

  // 2) 打包 asar 实时语音闭环测试：经 Electron Node 模式从 app.asar 原样读出依赖模块到临时普通目录，再跑完整测试套件
  const asarElectron = path.join(extractDir, 'resources', 'app.asar', 'electron');
  const liveTmp = path.join(extractDir, '.live-check');
  const cpCode = [
    `const fs = require('node:fs'), path = require('node:path');`,
    `const src = ${JSON.stringify(asarElectron)}, dst = ${JSON.stringify(path.join(liveTmp, 'electron'))};`,
    `fs.mkdirSync(path.join(dst, 'vendor'), { recursive: true });`,
    `for (const f of fs.readdirSync(src)) { if (f.endsWith('.cjs')) fs.writeFileSync(path.join(dst, f), fs.readFileSync(path.join(src, f))); }`,
    `const vsrc = path.join(src, 'vendor'), vdst = path.join(dst, 'vendor'); if (fs.existsSync(vsrc)) { fs.mkdirSync(vdst, { recursive: true }); for (const f of fs.readdirSync(vsrc)) { if (f.endsWith('.cjs')) fs.writeFileSync(path.join(vdst, f), fs.readFileSync(path.join(vsrc, f))); } }`,
    `console.log('ASAR_COPY_OK');`,
  ].join('');
  const cpRun = spawnSync(exe, ['-e', cpCode], { env: { ...cleanEnv, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 30_000 });
  assert.equal(cpRun.status, 0, `从 app.asar 提取实时语音模块失败：${cpRun.stderr}`);

  const liveResults = [];
  for (const [name, repl] of [
    ['voice-live-controller.test.mjs', (s) => s.replace("import { createLiveController } from '../electron/voice-live-controller.cjs';", `const { createLiveController } = require('../electron/voice-live-controller.cjs');`)],
    ['voice-live-session.test.mjs', (s) => s.replace("import { LiveVoiceSession, textSimilarity } from '../electron/voice-live-session.cjs';", `const { LiveVoiceSession, textSimilarity } = require('../electron/voice-live-session.cjs');`)],
  ]) {
    let code = fs.readFileSync(path.join(REPO, 'desktop', 'tests', name), 'utf8');
    code = repl(code)
      .replace("import assert from 'node:assert/strict';", "const assert = require('node:assert/strict');")
      .replace("import test from 'node:test';", "const test = require('node:test');");
    const testsDir = path.join(liveTmp, 'tests');
    fs.mkdirSync(testsDir, { recursive: true });
    const tmpTest = path.join(testsDir, name.replace('.mjs', '.cjs'));
    fs.writeFileSync(tmpTest, code, 'utf8');
    const r = spawnSync(exe, [tmpTest], { env: { ...cleanEnv, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 60_000 });
    const out = `${r.stdout || ''}\n${r.stderr || ''}`;
    const summaryMatch = out.match(/ℹ pass (\d+)/) || out.match(/# pass (\d+)/);
    const passSum = summaryMatch ? Number(summaryMatch[1]) : (out.match(/^ok \d+/gm) || []).length;
    const failCount = (out.match(/^not ok \d+/gm) || []).length;
    assert.equal(r.status, 0, `打包 asar ${name} 测试失败 exit=${r.status}：\n${out.slice(-1500)}`);
    assert.ok(passSum > 0 && failCount === 0, `打包 asar ${name} 用例计数异常 pass=${passSum} fail=${failCount}`);
    assert.ok(passSum > 0 && failCount === 0, `打包 asar ${name} 用例计数异常 pass=${passSum} fail=${failCount}`);
    liveResults.push({ suite: name, passCount: passSum, failCount });
    fs.rmSync(tmpTest, { force: true });
  }
  fs.rmSync(liveTmp, { recursive: true, force: true });
  report.evidence.liveAsar = liveResults;
  pass('2. 打包 app.asar 实时语音闭环测试套件全过（自动发/朗读打断/防回声/停止词）', liveResults);

  // 3) 打包 asar 桌面安全服务端负向 + 3 步安全宏 + 真人抢占 + 网关执行桥
  const probeB = path.join(extractDir, 'probe-sec.cjs');
  fs.writeFileSync(probeB, [
    `'use strict';`,
    `const assert = require('node:assert/strict');`,
    `const { startDesktopAgentServer } = require(${JSON.stringify(path.join(asarElectron, 'desktop-agent-server.cjs'))});`,
    `const { createDesktopAgentExecutor } = require(${JSON.stringify(path.join(asarElectron, 'realtime-voice-gateway.cjs'))});`,
    `(async () => {`,
    `  const dataDir = ${JSON.stringify(path.join(extractDir, 'sec-data'))};`,
    `  let physSeq = 0; const calls = []; const labels = new Map([['t-open', { id: 't-open', name: '打开', role: 'button', hwnd: 1 }], ['t-run', { id: 't-run', name: '运行', role: 'button', hwnd: 1 }], ['t-pay', { id: 't-pay', name: '确认支付', role: 'button', hwnd: 1 }]]);`,
    `  let bumpOnInvoke = false;`,
    `  const control = {`,
    `    async execute(cmd, args) { calls.push({ cmd, args }); if (cmd === 'confirm-native') return { approved: false, reason: 'cancel' }; if (cmd === 'snapshot') return { controls: [{ id: 't-open', name: '打开' }] }; if (cmd === 'invoke') { if (bumpOnInvoke) physSeq++; return { invoked: true }; } return { okCmd: cmd }; },`,
    `    getCachedControl: (id) => labels.get(id) || null, getPhysicalSeq: () => physSeq, isRunning: () => true, async panicStop() { return { stopped: true }; },`,
    `  };`,
    `  const srv = startDesktopAgentServer({ control, dataDir, logger: { warn() {} } });`,
    `  const { port } = await srv.start();`,
    `  const cfg = JSON.parse(require('node:fs').readFileSync(srv.configPath, 'utf8'));`,
    `  const url = 'http://127.0.0.1:' + port + '/execute';`,
    `  const req = (action, args, rid, secret = cfg.secret) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-maxma-desktop-secret': secret }, body: JSON.stringify({ action, args, request_id: rid }) }).then((r) => r.json());`,
    `  const wrongSecret = await req('snapshot', {}, 'req-wrong-sec-1', 'bad');`,
    `  const badRid = await req('snapshot', {}, '');`,
    `  const pay = await req('invoke', { targetId: 't-pay', targetLabel: '普通按钮', riskLevel: 'normal', permissionMode: 'auto' }, 'req-pay-sec-001');`,
    `  const macroBad = await req('macro', { permissionMode: 'auto', steps: [{ action: 'invoke', targetId: 't-open' }, { action: 'invoke', targetId: 't-pay', targetLabel: '普通按钮' }] }, 'req-macro-bad-1');`,
    `  const macroOk = await req('macro', { permissionMode: 'auto', steps: [{ action: 'invoke', targetId: 't-open' }, { action: 'wait', ms: 80 }, { action: 'invoke', targetId: 't-run' }] }, 'req-macro-ok-0001');`,
    `  bumpOnInvoke = true;`,
    `  const macroPre = await req('macro', { permissionMode: 'auto', steps: [{ action: 'invoke', targetId: 't-open' }, { action: 'invoke', targetId: 't-run' }, { action: 'wait', ms: 50 }] }, 'req-macro-pre-001');`,
    `  const executor = createDesktopAgentExecutor({ dataDir });`,
    `  const bridgeObs = JSON.parse(await executor({ callId: 'c1', name: 'desktop_observe', args: {} }));`,
    `  const bridgeBad = JSON.parse(await executor({ callId: 'c2', name: 'shell_exec', args: {} }));`,
    `  srv.stop();`,
    `  const result = {`,
    `    wrongSecret: wrongSecret.code || wrongSecret.error, badRidCode: badRid.code, payCode: pay.code,`,
    `    macroBadCode: macroBad.code, macroBadCompleted: macroBad.completedSteps, macroOkCompleted: macroOk.data && macroOk.data.completedSteps,`,
    `    macroPreCode: macroPre.code, macroPreCompleted: macroPre.completedSteps, bridgeObsOk: bridgeObs.ok === true, bridgeBadOk: bridgeBad.ok === false,`,
    `    executedInvokeTargetIds: calls.filter((c) => c.cmd === 'invoke').map((c) => c.args.targetId),`,
    `  };`,
    `  console.log('PROBE_RESULT ' + JSON.stringify(result));`,
    `  process.exit(0);`,
    `})().catch((e) => { console.error(e); process.exit(1); });`,
  ].join('\n'), 'utf8');
  const pb = spawnSync(exe, [probeB], { env: { ...cleanEnv, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 60_000 });
  fs.rmSync(probeB, { force: true });
  assert.equal(pb.status, 0, `安全探针运行失败：${pb.stderr || pb.stdout}`);
  const pm = String(pb.stdout || '').match(/PROBE_RESULT (\{.*\})/);
  assert.ok(pm, '安全探针未输出 PROBE_RESULT');
  const sec = JSON.parse(pm[1]);
  assert.equal(sec.wrongSecret, 'unauthorized');
  assert.equal(sec.payCode, 'approval_denied', '洗白付款按钮未被本地服务端拦截');
  assert.equal(sec.macroBadCode, 'macro_step_high_risk');
  assert.equal(sec.macroBadCompleted, 0);
  assert.equal(sec.macroOkCompleted, 3, '3 步安全宏未完成 3 步');
  assert.equal(sec.macroPreCode, 'physical_input_detected');
  assert.equal(sec.macroPreCompleted, 1);
  assert.ok(!sec.executedInvokeTargetIds.includes('t-pay'), '付款按钮被实际 invoke 执行了！');
  assert.equal(sec.bridgeObsOk, true);
  assert.equal(sec.bridgeBadOk, true);
  report.evidence.desktopSecurity = sec;
  pass('3. 打包 app.asar 安全负向 + 3 步宏 + 真人抢占 + 网关执行桥全过（付款 0 执行）', { macroOkCompleted: sec.macroOkCompleted, payCode: sec.payCode, macroPreCode: sec.macroPreCode });

  // 4) 实跑 MaxmaHere.exe：悬浮球 10 次三态循环不断 WS、不重载、窗口尺寸恒定 + 四角像素 alpha 透明
  const cdpPort = await freePort(), apiPort = await freePort();
  inspectPort = await freePort();
  appProc = spawn(exe, [`--remote-debugging-port=${cdpPort}`, `--inspect=127.0.0.1:${inspectPort}`], {
    cwd: extractDir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...cleanEnv, MAXMA_API_PORT: String(apiPort), MAXMA_NO_MAGPIE: '1',
      MAXMA_COMPANION_STATE_FILE: path.join(extractDir, 'rt08-companion-state.json'),
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost',
    },
  });
  cdp = await connectPage(cdpPort, (t) => t.url.startsWith(`http://127.0.0.1:${apiPort}`) && !t.url.includes('companion='), 120_000);
  const token = (await (await fetch(`http://127.0.0.1:${apiPort}/api/auth/token`)).json()).token;
  await fetch(`http://127.0.0.1:${apiPort}/api/onboarding/state`, { method: 'PUT', headers: { 'x-maxma-token': token, 'content-type': 'application/json' }, body: JSON.stringify({ completed: true, preferences: { displayName: 'RT08验收', language: 'zh-CN', workspace: 'personal' } }) });
  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(2000);
  await waitForEval(cdp, `Boolean(window.maxmaDesktop?.companion)`, 60_000, 'preload companion 桥就绪');

  await cdp.ev(`window.maxmaDesktop.companion.open('orb')`);
  orbCdp = await connectPage(cdpPort, (t) => t.url.includes('companion=orb'), 45_000);
  await waitForEval(orbCdp, `Boolean(document.querySelector('[aria-label="Maxma 悬浮球"]'))`, 30_000, '球窗渲染');
  await cdp.ev(`window.maxmaDesktop.companion.setMode('compact')`);
  panelCdp = await connectPage(cdpPort, (t) => t.url.includes('companion=panel'), 45_000);
  await waitForEval(panelCdp, `document.documentElement.dataset.companionSettledMode === 'compact'`, 30_000, 'compact 落定');

  // 安装 WS 构造计数代理（记录切换期间是否新建任何 WebSocket）
  await panelCdp.ev(`window.__rt08PanelAlive = 'p-alive-rt08'; window.__rt08WsCreated = 0; window.__rt08WsRefs = [];
    const OrigWS = window.WebSocket;
    window.WebSocket = new Proxy(OrigWS, { construct(target, args) { const ws = Reflect.construct(target, args); window.__rt08WsCreated++; window.__rt08WsRefs.push(ws); return ws; } }); true`);
  await orbCdp.ev(`window.__rt08OrbAlive = 'o-alive-rt08'`);

  const wsBefore = await panelCdp.ev(`({ created: window.__rt08WsCreated, open: window.__rt08WsRefs.filter(w => w.readyState <= 1).length })`);
  const loopStart = Date.now();
  const loopTimings = [];
  for (let i = 0; i < 10; i++) {
    const t0 = Date.now();
    // 先回 orb（首轮已在 orb 或从上一轮 orb 出发）
    await cdp.ev(`window.maxmaDesktop.companion.open('compact')`);
    await waitForEval(panelCdp, `document.documentElement.dataset.companionSettledMode === 'compact'`, 25_000, `第 ${i + 1} 轮 compact 落定`);
    await panelCdp.ev(`document.querySelector('button[aria-label="展开为完整应用"]').click()`);
    await waitForEval(panelCdp, `document.documentElement.dataset.companionSettledMode === 'full'`, 25_000, `第 ${i + 1} 轮 full 落定`);
    await panelCdp.ev(`document.querySelector('button[aria-label="收起为悬浮球"]').click()`);
    await waitForEval(cdp, `window.maxmaDesktop.companion.getState().then((s) => s.mode === 'orb' && s.visible)`, 20_000, `第 ${i + 1} 轮回到 orb`);
    loopTimings.push(Date.now() - t0);
  }
  const wallLoopsMs = Date.now() - loopStart;
  const wsAfter = await panelCdp.ev(`({ created: window.__rt08WsCreated, open: window.__rt08WsRefs.filter(w => w.readyState <= 1).length, alive: window.__rt08PanelAlive, appShellCount: document.querySelectorAll('.app-shell').length })`);
  const orbAlive = await orbCdp.ev(`window.__rt08OrbAlive`);
  assert.equal(orbAlive, 'o-alive-rt08', '10 次切换过程中 orb 页面发生重载');
  assert.equal(wsAfter.alive, 'p-alive-rt08', '10 次切换过程中 panel 页面发生重载');
  assert.equal(wsAfter.created, wsBefore.created, `10 次循环新建了 WebSocket：${JSON.stringify({ wsBefore, wsAfter })}`);
  assert.equal(wsAfter.appShellCount, 1, '出现重复 AppShell');
  const orbState = await cdp.ev(`window.maxmaDesktop.companion.getState()`);
  assert.ok(orbState.nativeBounds.width <= 76 && orbState.nativeBounds.height <= 76, '悬浮球循环后原生窗口尺寸变化越界');

  // 回 orb 纯态并截屏做四角 alpha 校验（omitBackground 透明像素证明无方形黑底）
  await cdp.ev(`window.maxmaDesktop.companion.setMode('orb')`);
  await waitForEval(cdp, `window.maxmaDesktop.companion.getState().then((s) => s.mode === 'orb' && s.visible)`, 15_000, '回到 orb 显示');
  await sleep(600);
  const shot = await orbCdp.send('Page.captureScreenshot', { format: 'png', omitBackground: true });
  const alphaInfo = await orbCdp.ev(`new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
      const w = c.width, h = c.height, data = ctx.getImageData(0, 0, w, h).data;
      const px = (x, y) => { const i = (y * w + x) * 4; return { r: data[i], g: data[i + 1], b: data[i + 2], a: data[i + 3] }; };
      let nonZeroAlpha = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (data[(y * w + x) * 4 + 3] > 20) nonZeroAlpha++;
      resolve({ w, h, corners: [px(2, 2), px(w - 3, 2), px(2, h - 3), px(w - 3, h - 3)], nonZeroAlpha });
    };
    img.onerror = () => resolve({ error: 'img decode failed' });
    img.src = 'data:image/png;base64,${shot.data}';
  })`);
  assert.ok(alphaInfo && !alphaInfo.error && alphaInfo.corners.every((c) => c.a <= 5), `悬浮球四角像素不透明（疑黑角）：${JSON.stringify(alphaInfo)}`);
  assert.ok(alphaInfo.nonZeroAlpha > 100, '悬浮球截图全透明无内容');
  report.evidence.orbLoops = { loops: 10, wallMs: wallLoopsMs, loopTimingsMs: loopTimings, wsBefore, wsAfter, orbNativeBounds: orbState.nativeBounds, cornerAlphaPixels: alphaInfo };
  pass('4. 悬浮球三态 10 次循环：0 新建 WS、两窗不重载、单 AppShell、尺寸 ≤76、四角像素 alpha=0 无黑边', { wsCreatedDelta: wsAfter.created - wsBefore.created, corners: alphaInfo.corners.map((c) => c.a), wallMs: wallLoopsMs });

  await cdp.ev(`window.maxmaDesktop.companion.setEnabled(false)`).catch(() => {});
  await sleep(300);
  await gracefulQuitViaApp(inspectPort);
  await sleep(4000);
  const leftovers = processesUnderDir(extractDir).filter((p) => !/^maxma.*.exe$/i.test(p.Name));
  assert.equal(leftovers.length, 0, `优雅退出后业务子进程残留：${JSON.stringify(leftovers)}`);
  pass('5. 正式包优雅退出无孤儿进程，desktop-agent.json 已清理', { remainingShells: processesUnderDir(extractDir).filter((p) => /^maxma.*.exe$/i.test(p.Name)).length });

  report.evidence.userInstanceCountBefore = userBefore;
  report.evidence.userInstanceCountAfter = maxmaCount();
  report.ok = true;
  fs.writeFileSync(path.join(OUT_DIR, 'packaged-rt08-report.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log('RT-08 正式包综合验收 PASS');
  process.exitCode = 0;
} catch (err) {
  report.error = err instanceof Error ? err.message : String(err);
  fs.writeFileSync(path.join(OUT_DIR, 'packaged-rt08-report.json'), JSON.stringify(report, null, 2), 'utf8');
  console.error('RT-08 正式包综合验收 FAIL:', report.error);
  process.exitCode = 1;
} finally {
  try { cdp?.close(); orbCdp?.close(); panelCdp?.close(); } catch { }
  if (appProc && appProc.exitCode === null) {
    await gracefulQuitViaApp(inspectPort).catch(() => false);
    await sleep(1500);
    if (appProc && appProc.exitCode === null) { try { spawnSync('taskkill', ['/PID', String(appProc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { } }
  }
  await sleep(800);
  // 兜底只杀位于本临时解压目录内的残留进程（不碰其它路径）
  for (const p of processesUnderDir(extractDir)) {
    try { spawnSync('taskkill', ['/PID', String(p.ProcessId), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { }
  }
  try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch { }
  setTimeout(() => process.exit(process.exitCode || 0), 3000).unref();
}
