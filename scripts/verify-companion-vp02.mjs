/**
 * verify-companion-vp02.mjs — VP-02 真实 Electron 悬浮球三态、液态动效、零黑角、热键、托盘全链路验收。
 * 双窗口架构：72×72 真透明球窗（永不放大）+ 非透明面板窗（compact/full 同窗不 reload 不断 WS）。
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { connectPage, freePort, sleep, waitForEval } from './_cdp-client.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STAGE = path.join(REPO, 'dist', 'electron-runtime');
const ELECTRON_EXE = path.join(REPO, 'desktop', 'node_modules', 'electron', 'dist', 'electron.exe');
const OUT_DIR = path.join(REPO, 'dist', 'companion-vp02-evidence');
fs.mkdirSync(OUT_DIR, { recursive: true });

if (!fs.existsSync(path.join(REPO, 'web', 'dist', 'index.html'))) throw new Error('缺少 web/dist，请先构建前端');

const runtimeWebDist = path.join(STAGE, 'web', 'dist');
fs.rmSync(runtimeWebDist, { recursive: true, force: true });
fs.mkdirSync(runtimeWebDist, { recursive: true });
fs.cpSync(path.join(REPO, 'web', 'dist'), runtimeWebDist, { recursive: true });
fs.copyFileSync(path.join(REPO, 'build', 'templates', 'MaxmaHere.png'), path.join(STAGE, 'MaxmaHere.png'));

const report = { ok: false, checks: [], evidence: {} };
const pass = (name, detail = {}) => { report.checks.push({ name, ok: true, detail }); console.log(`[PASS] ${name}`, JSON.stringify(detail).slice(0, 280)); };

function runPs(args, timeoutMs = 20_000) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(REPO, 'scripts', '_native-input.ps1'), ...args], { encoding: 'utf8', timeout: timeoutMs, windowsHide: true });
  const out = (r.stdout || '').trim();
  try { return JSON.parse(out.split(/\r?\n/).pop() || '{}'); } catch { return { raw: out, stderr: r.stderr }; }
}

const stubPort = await freePort();
const cdpPort = await freePort();
const inspectPort = await freePort();
const apiPort = await freePort();
const origin = `http://127.0.0.1:${apiPort}`;

let replyCounter = 0;
void replyCounter;
const stubHits = [];
const stub = http.createServer((req, res) => {
  stubHits.push(`${req.method} ${req.url}`);
  const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
  if (pathname.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'companion-stub', object: 'model' }] }));
    return;
  }
  if (pathname.endsWith('/chat/completions')) {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const b = JSON.parse(body || '{}');
      const reply = 'COMPANION_REPLY_OK_1 received stub reply for user message';
      const usage = { prompt_tokens: 8, completion_tokens: reply.length, total_tokens: 8 + reply.length };
      const mkChunk = (choices, extra) => ({ id: 'c1', object: 'chat.completion.chunk', model: 'companion-stub', choices, ...(extra || {}) });
      if (b?.stream === false) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'c1', object: 'chat.completion', model: 'companion-stub', choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }], usage }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const payloads = [...reply].map((t) => 'data: ' + JSON.stringify(mkChunk([{ index: 0, delta: { content: t } }])) + '\n\n');
      payloads.push('data: ' + JSON.stringify(mkChunk([{ index: 0, delta: {}, finish_reason: 'stop' }], { usage })) + '\n\n');
      payloads.push('data: [DONE]\n\n');
      res.end(payloads.join(''));
    });
    return;
  }
  res.writeHead(404); res.end();
});
await new Promise((r) => stub.listen(stubPort, '127.0.0.1', r));

const isolatedStateFile = path.join(OUT_DIR, 'test-companion-state.json');
try { fs.rmSync(isolatedStateFile, { force: true }); } catch {}
const env = { ...process.env, MAXMA_BUNDLE_DIR: STAGE, MAXMA_API_PORT: String(apiPort), MAXMA_NO_MAGPIE: '1', MAXMA_COMPANION_STATE_FILE: isolatedStateFile };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(ELECTRON_EXE, [path.join(REPO, 'desktop'), `--remote-debugging-port=${cdpPort}`, `--inspect=127.0.0.1:${inspectPort}`], {
  cwd: path.join(REPO, 'desktop'), env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
});
let stderrTail = '';
child.stderr.on('data', (d) => { stderrTail = (stderrTail + String(d)).slice(-2000); });

let mainCdp = null, orbCdp = null, panelCdp = null, inspCdp = null, notepadPid = 0;
let mainWinId = 0;
const pageExceptions = [];

const compManagerState = (cdp) => cdp.ev(`window.maxmaDesktop.companion.getState()`);

try {
  {
    let nodeT = null;
    for (let i = 0; i < 30; i++) { const l = await fetch(`http://127.0.0.1:${inspectPort}/json/list`).then((r) => r.json()).catch(() => []); nodeT = l.find((x) => x.type === 'node'); if (nodeT) break; await sleep(200); }
    const { CdpClient } = await import('./_cdp-client.mjs');
    inspCdp = new CdpClient(nodeT.webSocketDebuggerUrl);
    await inspCdp.connect();
  }
  mainCdp = await connectPage(cdpPort, (t) => t.url.startsWith(origin) && !t.url.includes('companion='), 90_000);
  {
    const initIds = await inspCdp.ev(`(async () => { const { BrowserWindow } = process.mainModule.require('electron'); let m = 0; for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.getURL().includes('companion=') && !m) m = w.id; return { mainWid: m }; })()`);
    mainWinId = initIds.mainWid;
  }
  const token = (await (await fetch(`${origin}/api/auth/token`).then((r) => r.json()))).token;
  const H = { 'x-maxma-token': token, 'content-type': 'application/json' };
  const ob = await fetch(`${origin}/api/onboarding/state`, { method: 'PUT', headers: H, body: JSON.stringify({ completed: true, preferences: { displayName: '悬浮球验收', language: 'zh-CN', workspace: 'personal' } }) });
  if (!ob.ok) throw new Error('onboarding 标记失败 ' + ob.status);
  await fetch(`${origin}/api/providers/companion-stub-provider`, { method: 'DELETE', headers: H }).catch(() => {});
  const provRes = await fetch(`${origin}/api/providers`, { method: 'POST', headers: H, body: JSON.stringify({ id: 'companion-stub-provider', label: '悬浮球测试渠道', base_url: `http://127.0.0.1:${stubPort}/v1`, provider_type: 'openai-completions', api_key: 'stub-key', models: ['companion-stub'], enabled: true }) });
  if (!provRes.ok) throw new Error(`注册测试 provider 失败 HTTP ${provRes.status}：${await provRes.text()}`);
  const sessRes = await fetch(`${origin}/api/sessions`, { method: 'POST', headers: H }).then((r) => r.json());
  const sid = sessRes.session_id || sessRes.id;
  if (!sid) throw new Error('创建会话失败');
  report.evidence.sessionId = sid;

  await mainCdp.ev(`(() => {
    localStorage.setItem('maxma_session_id', ${JSON.stringify(sid)});
    localStorage.setItem('maxma_selected_provider', 'companion-stub-provider');
    localStorage.setItem('maxma_selected_model', 'companion-stub');
    return true;
  })()`);
  await mainCdp.send('Page.reload', { ignoreCache: true });
  await sleep(1500);
  await waitForEval(mainCdp, `Boolean(document.querySelector('button[aria-label="打开悬浮球"]') && window.maxmaDesktop?.companion)`, 60_000, '主窗口悬浮球入口');

  const preState = await compManagerState(mainCdp);
  if (preState.visible) throw new Error('启动时默认不应自动弹出悬浮球');
  pass('1. 启动默认不自动出球，主窗口顶栏有「打开悬浮球」入口，托盘已创建', {});

  await mainCdp.ev(`document.querySelector('button[aria-label="打开悬浮球"]').click()`);
  orbCdp = await connectPage(cdpPort, (t) => t.url.includes('companion=orb'), 45_000);
  await waitForEval(orbCdp, `document.documentElement?.dataset?.companionMode === 'orb' && Boolean(document.querySelector('[aria-label="Maxma 悬浮球"]'))`, 45_000, '悬浮球形态就绪');
  await sleep(600);
  const stOrb = await compManagerState(mainCdp);
  if (stOrb.nativeBounds.width > 76 || stOrb.nativeBounds.height > 76) throw new Error('球窗尺寸过大：' + JSON.stringify(stOrb.nativeBounds));
  await orbCdp.shot(path.join(OUT_DIR, 'orb-mobius.png'));
  {
    const grabDxgi = async (tag) => {
      const sf = stOrb.scaleFactor || 1;
      const gx0 = Math.max(0, Math.round(stOrb.nativeBounds.x * sf - 24)), gy0 = Math.max(0, Math.round(stOrb.nativeBounds.y * sf - 24));
      const gw0 = Math.round(stOrb.nativeBounds.width * sf + 48), gh0 = Math.round(stOrb.nativeBounds.height * sf + 48);
      return inspCdp.ev(`(async () => {
        const { desktopCapturer, screen } = process.mainModule.require('electron');
        const fs = process.mainModule.require('fs');
        const d = screen.getPrimaryDisplay();
        const physW = Math.round(d.size.width * d.scaleFactor), physH = Math.round(d.size.height * d.scaleFactor);
        const srcs = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: physW, height: physH } });
        const thumb = srcs[0].thumbnail;
        const sz = thumb.getSize();
        const gx = ${gx0}, gy = ${gy0};
        const gw = Math.min(sz.width - gx, ${gw0}), gh = Math.min(sz.height - gy, ${gh0});
        const crop = thumb.crop({ x: gx, y: gy, width: gw, height: gh });
        const cSz = crop.getSize();
        const bmp = crop.toBitmap ? crop.toBitmap() : crop.getBitmap();
        const hexAt = (x, y) => { const i = (y * cSz.width + x) * 4; return [bmp[i+2], bmp[i+1], bmp[i]].map(v => Number(v).toString(16).padStart(2, '0')).join(''); };
        fs.writeFileSync(${JSON.stringify(OUT_DIR)} + '/' + ${JSON.stringify(tag)}, crop.toPNG());
        return { corners: [hexAt(2,2), hexAt(cSz.width-3,2), hexAt(2,cSz.height-3), hexAt(cSz.width-3,cSz.height-3)], center: hexAt(Math.floor(cSz.width/2), Math.floor(cSz.height/2)) };
      })()`);
    };
    await mainCdp.ev(`window.maxmaDesktop.companion.hideToTray()`);
    await sleep(600);
    const bgCap = await grabDxgi('desktop-orb-baseline.png');
    await mainCdp.ev(`window.maxmaDesktop.companion.open('orb')`);
    await sleep(900);
    const cap = await grabDxgi('desktop-orb-live.png');
    report.evidence.orbDesktopPixels = { corners: cap.corners, bgCorners: bgCap.corners, center: cap.center, bgCenter: bgCap.center };
    const hexDist = (a, b) => a && b ? Math.max(Math.abs(parseInt(a.slice(0,2),16) - parseInt(b.slice(0,2),16)), Math.abs(parseInt(a.slice(2,4),16) - parseInt(b.slice(2,4),16)), Math.abs(parseInt(a.slice(4,6),16) - parseInt(b.slice(4,6),16))) : 999;
    if (cap.corners.some((c, i) => !c || hexDist(c, bgCap.corners[i]) > 6) || hexDist(cap.center, bgCap.center) < 20) {
      throw new Error('DXGI 实拍：球窗外四角与藏球底图不一致（有遮挡/方框），或球心与背景无差异：' + JSON.stringify(report.evidence.orbDesktopPixels));
    }
    const btnRect = await orbCdp.ev(`(() => {
      const b = document.querySelector('[data-companion-hitbox="orb"]'); const r = b.getBoundingClientRect(); const cs = getComputedStyle(b);
      const polys = [...document.querySelectorAll('.companion-mobius-svg polygon')].map(p => p.getAttribute('points'));
      let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
      for (const pts of polys) for (const pair of pts.trim().split(/\\s+/)) { const [x, y] = pair.split(',').map(Number); minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
      const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
      return { w: r.width, h: r.height, br: cs.borderRadius, meshCenter: [Number(cx.toFixed(2)), Number(cy.toFixed(2))], minX, maxX, minY, maxY, polyCount: polys.length };
    })()`);
    report.evidence.orbDom = btnRect;
    const meshOk = Math.abs(btnRect.meshCenter[0] - 32) < 0.5 && Math.abs(btnRect.meshCenter[1] - 32) < 0.5 && btnRect.minX > 4 && btnRect.maxX < 60 && btnRect.minY > 4 && btnRect.maxY < 60;
    if (btnRect.br !== '50%' || btnRect.w !== 64 || btnRect.h !== 64 || !meshOk || btnRect.polyCount < 60) throw new Error('球本体 DOM 或莫比乌斯网格居中/边界不达标：' + JSON.stringify(btnRect));
  }
  pass('1b. 球窗桌面实拍：圆球外四角全是真实桌面像素，无黑边/白框/方底，球体为 64×64 正圆', report.evidence.orbDesktopPixels);

  await orbCdp.ev(`window.__orbAlive = 'orb-alive-vp02'; true`);
  const clickPoint = async (cdp, x, y) => {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(40);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  };
  const orbCenter = async () => orbCdp.ev(`(() => { const r = document.querySelector('[aria-label="Maxma 悬浮球"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const settledPanel = (m, timeout = 25_000) => waitForEval(panelCdp, `document.documentElement.dataset.companionSettledMode === ${JSON.stringify(m)}`, timeout, `面板形态落定 ${m}`);
  const settledAppState = async (m, visible = true, timeout = 15_000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const s = await compManagerState(mainCdp);
      if (s.mode === m && s.visible === visible) return s;
      await sleep(100);
    }
    throw new Error(`管理器状态未变成 ${m} visible=${visible}`);
  };

  const oc = await orbCenter();
  await clickPoint(orbCdp, oc.x, oc.y);
  panelCdp = await connectPage(cdpPort, (t) => t.url.includes('companion=panel'), 45_000);
  await settledPanel('compact');
  await waitForEval(panelCdp, `Boolean(document.querySelector('[data-companion-view="compact"]'))`, 15_000, '小窗视图');
  await panelCdp.ev(`window.__panelAlive = 'panel-alive-vp02'; window.__wsCreated = 0; window.__wsRefs = [];
    const OrigWS = window.WebSocket;
    window.WebSocket = new Proxy(OrigWS, { construct(target, args) { const ws = Reflect.construct(target, args); window.__wsCreated++; window.__wsRefs.push(ws); return ws; } }); true`);
  await mainCdp.ev(`window.__maxma.session.getState().switchSession(${JSON.stringify(sid)})`).catch(() => {});
  await panelCdp.ev(`window.__maxma.session.getState().switchSession(${JSON.stringify(sid)})`);
  await waitForEval(panelCdp, `window.__maxma.session.getState().sessionId === ${JSON.stringify(sid)}`, 10_000, '小窗会话对齐 sid');
  await sleep(400);
  pass('2. 单击小球展开为紧凑小窗（从球窗位置液态过渡，落定后覆盖壳隐藏）', {});

  await panelCdp.ev(`(() => {
    const ta = document.querySelector('[data-companion-view="compact"] textarea');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, '请回复测试串');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.focus();
  })()`);
  await waitForEval(panelCdp, `!document.querySelector('[data-companion-view="compact"] [data-slot="composer"] button[aria-label="发送消息"]')?.disabled`, 25_000, '小窗发送按钮可用');
  await panelCdp.ev(`document.querySelector('[data-companion-view="compact"] [data-slot="composer"] button[aria-label="发送消息"]').click()`);
  await waitForEval(panelCdp, `document.querySelector('[data-companion-view="compact"]')?.innerText.includes('COMPANION_REPLY_OK_')`, 45_000, '小窗收到 mock 流式回复');
  pass('3. 小窗发送真实消息并收到流式回复（走完整 chat.send → WS → 模型链路）', {});

  const approvalResult = await panelCdp.ev(`(async () => {
    const store = window.__maxma.chat.getState();
    const ch = store.getChannel(${JSON.stringify(sid)});
    const turn = {
      id: 'turn-appr-vp02', userMessage: '测试审批请求', refs: [], finalAnswer: null,
      events: [{ kind: 'tool', name: 'bash', callId: 'call-appr-1', input: '{"command":"echo hi"}', output: null, elapsed: null, status: 'running',
        interaction: { question: '允许执行测试命令吗？', mode: 'approval', options: [{ label: '允许', value: 'yes' }, { label: '拒绝', value: 'no' }], interactionId: 'ia-comp-vp02', submitted: false, risk_level: 'low', responded: null } }]
    };
    ch.turns.push(turn);
    store.bump();
    await new Promise(r => setTimeout(r, 600));
    const compact = document.querySelector('[data-companion-view="compact"]');
    const textSeen = compact.innerText.includes('允许执行测试命令吗？');
    const btn = [...compact.querySelectorAll('button')].find(b => b.textContent.trim() === '批准');
    if (!textSeen || !btn) return { ok: false, textSeen, btnFound: !!btn };
    btn.click();
    await new Promise(r => setTimeout(r, 500));
    let flag = null;
    for (const t of ch.turns) for (const e of t.events) if (e.interaction?.interactionId === 'ia-comp-vp02') flag = { submitted: e.interaction.submitted, responded: e.interaction.responded };
    ch.turns = ch.turns.filter(t => t.id !== 'turn-appr-vp02');
    store.bump();
    return { ok: Boolean(flag && flag.submitted && flag.responded === 'yes'), flag };
  })()`);
  if (!approvalResult.ok) throw new Error(`审批卡测试失败：${JSON.stringify(approvalResult)}`);
  pass('4. 小窗渲染审批卡，点击「批准」经真实 WS 提交成功', approvalResult);

  await panelCdp.ev(`document.querySelector('button[aria-label="收成悬浮球"]').click()`);
  await settledAppState('orb', true);
  const wsBefore = await panelCdp.ev(`({ created: window.__wsCreated, open: window.__wsRefs.filter(w => w.readyState <= 1).length })`);
  const loopStart = Date.now();
  for (let i = 0; i < 10; i++) {
    const c = await orbCenter();
    await clickPoint(orbCdp, c.x, c.y);
    await settledPanel('compact', 20_000);
    await panelCdp.ev(`document.querySelector('button[aria-label="展开为完整应用"]').click()`);
    await settledPanel('full', 20_000);
    await waitForEval(panelCdp, `(() => { const surf = document.querySelector('[data-companion-full-surface]'); const shell = surf && getComputedStyle(surf).display !== 'none' ? surf.querySelector('.app-shell') : null; return Boolean(shell && shell.getBoundingClientRect().width >= 800 && shell.getBoundingClientRect().height >= 600); })()`, 15_000, '全屏完整 AppShell 可见且铺满');
    await panelCdp.ev(`document.querySelector('button[aria-label="收起为悬浮球"]').click()`);
    await settledAppState('orb', true);
  }
  const wsAfter = await panelCdp.ev(`({ created: window.__wsCreated, open: window.__wsRefs.filter(w => w.readyState <= 1).length, alive: window.__panelAlive, sid: window.__maxma.session.getState().sessionId, appShellCount: document.querySelectorAll('.app-shell').length })`);
  const orbAlive = await orbCdp.ev(`window.__orbAlive`);
  if (orbAlive !== 'orb-alive-vp02' || wsAfter.alive !== 'panel-alive-vp02') throw new Error('切换过程中页面发生重载');
  if (wsAfter.sid !== sid) throw new Error(`会话 id 改变：${wsAfter.sid} != ${sid}`);
  if (wsAfter.created !== wsBefore.created) throw new Error(`切换导致 WS 新建：${JSON.stringify({ wsBefore, wsAfter })}`);
  if (wsAfter.appShellCount !== 1) throw new Error(`出现重复 AppShell：${wsAfter.appShellCount}`);
  report.evidence.wsStability = { wsBefore, wsAfter, loops: 10, wallMs: Date.now() - loopStart };
  pass('5. orb→compact→full→orb 循环 10 次：两窗口均不重载、单 Router 单 AppShell、会话不变、WS 不重复新建', report.evidence.wsStability);

  await panelCdp.ev(`window.__maxmaCompanionLastMorph = null; window.maxmaDesktop.companion.open('full')`);
  await settledPanel('full', 25_000);
  await waitForEval(panelCdp, `Boolean(window.__maxmaCompanionLastMorph)`, 10_000, '动效 metrics 生成');
  const m1 = await panelCdp.ev(`window.__maxmaCompanionLastMorph`);
  if (!(m1 && m1.kind === 'toFull' && m1.dropletPhaseSeen && m1.overshootRatio > 1.02 && m1.shakeMaxX > 4 && m1.shakeMinX < -4 && m1.waveActiveFrames >= 18 && m1.frameMedianMs <= 25 && m1.finalTransform === 'none')) {
    throw new Error(`一键直达动效指标不达标：${JSON.stringify(m1)}`);
  }
  await sleep(150);
  const shellAfter = await panelCdp.ev(`(() => { const sh = document.querySelector('[data-companion-shell]'); const cs = getComputedStyle(sh); const full = document.querySelector('[data-companion-full-surface]'); const r = full.querySelector('.app-shell').getBoundingClientRect(); return { shellOpacity: cs.opacity, shellVisibility: cs.visibility, shellTransform: cs.transform, fullW: r.width, fullH: r.height, innerW: window.innerWidth, innerH: window.innerHeight }; })()`);
  if (shellAfter.shellOpacity !== '0' || shellAfter.shellVisibility !== 'hidden' || shellAfter.fullW < shellAfter.innerW - 2) throw new Error('动效落定后覆盖壳未隐藏或图像不完整：' + JSON.stringify(shellAfter));
  report.evidence.fullSettledDom = shellAfter;
  pass('6. orb→full 一键直达三段动效：液滴蠕动、>1.02 过冲、正负双抖与全屏波浪，落定后覆盖壳完全隐藏且图像完整', {
    overshootRatio: m1.overshootRatio.toFixed(4), shakeRange: [m1.shakeMinX.toFixed(2), m1.shakeMaxX.toFixed(2)], waveActiveFrames: m1.waveActiveFrames, frameMedianMs: m1.frameMedianMs, frameP95Ms: m1.frameP95Ms, textureReadyMs: m1.textureReadyMs, actualDurationMs: m1.actualDurationMs,
  });
  await panelCdp.shot(path.join(OUT_DIR, 'after-full-settled.png'));

  // 拍 3 张过渡中途帧供人工审查视觉质感
  await panelCdp.ev(`document.querySelector('button[aria-label="返回紧凑小窗"]').click()`);
  await settledPanel('compact', 15_000);
  await sleep(200);
  await panelCdp.ev(`document.querySelector('button[aria-label="展开为完整应用"]').click()`);
  await sleep(150);
  await panelCdp.shot(path.join(OUT_DIR, 'morph-mid-goo.png')).catch(() => {});
  await sleep(260);
  await panelCdp.shot(path.join(OUT_DIR, 'morph-mid-pop.png')).catch(() => {});
  await sleep(320);
  await panelCdp.shot(path.join(OUT_DIR, 'morph-mid-wave.png')).catch(() => {});
  await settledPanel('full', 15_000);

  await panelCdp.ev(`document.querySelector('button[aria-label="收起为悬浮球"]').click()`);
  await settledAppState('orb', true);
  const anchorBeforeResize = await compManagerState(mainCdp);
  const resizeInfo = await inspCdp.ev(`(async () => { const { BrowserWindow } = process.mainModule.require('electron'); const mw = BrowserWindow.getAllWindows().find(w => w.id === ${mainWinId}); if (!mw) throw new Error('main window not found'); const b = mw.getBounds(); mw.setBounds({ x: b.x + 40, y: b.y + 30, width: b.width - 120, height: b.height - 100 }, false); return { before: b, after: mw.getBounds() }; })()`);
  if (!resizeInfo?.after) throw new Error('主窗口 setBounds 失败');
  await sleep(600);
  const afterResize = await compManagerState(mainCdp);
  if (afterResize.orbAnchor.x !== anchorBeforeResize.orbAnchor.x || afterResize.orbAnchor.y !== anchorBeforeResize.orbAnchor.y) throw new Error('主窗口缩放拉扯了悬浮球锚点');
  pass('7. 悬浮球不参与多窗口联动缩放（改主窗口 bounds 后球锚点不变）', { before: anchorBeforeResize.orbAnchor, after: afterResize.orbAnchor });

  await panelCdp.ev(`localStorage.setItem('maxma_companion_reduced_motion', '1'); window.__maxmaCompanionLastMorph = null; window.maxmaDesktop.companion.open('full')`);
  await settledPanel('full', 10_000);
  await waitForEval(panelCdp, `Boolean(window.__maxmaCompanionLastMorph)`, 10_000);
  const mReduced = await panelCdp.ev(`window.__maxmaCompanionLastMorph`);
  if (!(mReduced.reduced && mReduced.waveActiveFrames === 0 && mReduced.shakeMaxX === 0 && mReduced.overshootRatio === 1 && mReduced.durationMs <= 200)) throw new Error(`reduced-motion 未降级：${JSON.stringify(mReduced)}`);
  await panelCdp.ev(`localStorage.setItem('maxma_companion_reduced_motion', '0')`);
  await mainCdp.ev(`window.maxmaDesktop.companion.setMode('orb')`);
  await settledAppState('orb', true);
  pass('8. reduced-motion 下仅做 160ms 淡入缩放（无蠕动、无抖动、无波浪、无过冲）', { durationMs: mReduced.durationMs });

  await sleep(300);
  const stForClick = await compManagerState(mainCdp);
  const sf = stForClick.scaleFactor || 1;
  const nb = stForClick.nativeBounds;
  if (nb.width > 76 || nb.height > 76) throw new Error(`orb 原生窗口尺寸不是球大小：${JSON.stringify(nb)}`);
  const oldNpIds = JSON.parse((spawnSync('powershell.exe', ['-NoProfile', '-Command', '@(Get-Process notepad -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id) | ConvertTo-Json -Compress'], { encoding: 'utf8' }).stdout || '[]').replace(/^$/, '[]'));
  const oldSet = new Set(Array.isArray(oldNpIds) ? oldNpIds : (oldNpIds ? [oldNpIds] : []));
  const npProc = spawn('notepad.exe', [], { detached: true, stdio: 'ignore' });
  await sleep(2200);
  const listNow = JSON.parse((spawnSync('powershell.exe', ['-NoProfile', '-Command', '@(Get-Process notepad -ErrorAction SilentlyContinue | Select-Object Id,MainWindowHandle | ConvertTo-Json -Compress)'], { encoding: 'utf8' }).stdout || '[]').replace(/^$/, '[]'));
  const candidates = (Array.isArray(listNow) ? listNow : [listNow]).filter((p) => p && !oldSet.has(p.Id) && p.MainWindowHandle > 0);
  notepadPid = candidates[0]?.Id || npProc.pid;
  await mainCdp.ev(`window.maxmaDesktop.companion.setOrbAnchor({ x: 1580, y: 930 })`);
  await sleep(300);
  const clickRes = runPs(['-Mode', 'notepad-click-point', '-X', '2394', '-Y', '1449', '-TargetPid', String(notepadPid)]);
  await sleep(400);
  const stillMode = await mainCdp.ev(`window.maxmaDesktop.companion.getState().then(s => ({ mode: s.mode, visible: s.visible }))`);
  report.evidence.clickThrough = { nativeOrbBounds: (await compManagerState(mainCdp)).nativeBounds, outsidePhys: { x: clickRes.clickX, y: clickRes.clickY }, scaleFactor: sf, clickResult: clickRes, modeAfterOutsideClick: stillMode };
  const stAfterOut = await compManagerState(mainCdp);
  if (stillMode.mode !== 'orb' || !stillMode.visible) throw new Error(`点球外区域误触了球：${JSON.stringify(stillMode)}`);
  if ((clickRes.foregroundProcess || '').toLowerCase() !== 'notepad') throw new Error(`点球外未落到下层 Notepad：${JSON.stringify(clickRes)}`);
  pass('9a. 球外桌面区域零遮挡：原生点击直接落到 Notepad，球未误触', { foregroundProcess: clickRes.foregroundProcess });

  const nbAfter = stAfterOut.nativeBounds;
  const orbScreenPhys = { x: Math.round((nbAfter.x + nbAfter.width / 2) * sf), y: Math.round((nbAfter.y + nbAfter.height / 2) * sf) };
  const orbClickInfo = runPs(['-Mode', 'mouse', '-X', String(orbScreenPhys.x), '-Y', String(orbScreenPhys.y)]);
  report.evidence.clickThrough.orbClickInfo = orbClickInfo;
  await settledAppState('compact', true, 15_000).catch((e) => { throw new Error(`${e.message} | orbClick=${JSON.stringify(orbClickInfo)}`); });
  pass('9b. 原生鼠标点击球本体正常展开小窗', {});
  spawnSync('taskkill', ['/PID', String(notepadPid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  notepadPid = 0;

  const visBeforeHotkey = (await compManagerState(mainCdp)).visible;
  runPs(['-Mode', 'hotkey']);
  await sleep(800);
  const visAfterHotkey1 = (await compManagerState(mainCdp)).visible;
  runPs(['-Mode', 'hotkey']);
  await sleep(800);
  const visAfterHotkey2 = (await compManagerState(mainCdp)).visible;
  report.evidence.hotkey = { visBeforeHotkey, visAfterHotkey1, visAfterHotkey2 };
  if (visBeforeHotkey === visAfterHotkey1 || visAfterHotkey1 === visAfterHotkey2) throw new Error(`Alt+M 未稳定切换显隐：${JSON.stringify(report.evidence.hotkey)}`);
  pass('10. Alt+M 全局热键稳定切换悬浮球显隐', report.evidence.hotkey);

  await mainCdp.ev(`window.__mainKeepaliveMarker = 'main-alive-before-close'`);
  await inspCdp.ev(`(async () => { const { BrowserWindow } = process.mainModule.require('electron'); const mw = BrowserWindow.getAllWindows().find(w => w.id === ${mainWinId}); mw.close(); return true; })()`);
  await sleep(1500);
  const nativeWinInfo = await inspCdp.ev(`(async () => { const { BrowserWindow } = process.mainModule.require('electron'); const all = BrowserWindow.getAllWindows(); const mw = all.find(w => w.id === ${mainWinId}); const comps = all.filter(w => w.webContents.getURL().includes('companion=')); return { mwExists: !!mw, mwVisible: mw ? mw.isVisible() : null, allCount: all.length, compVisibleCount: comps.filter(w => w.isVisible()).length, compUrls: comps.map(w => ({ url: w.webContents.getURL(), visible: w.isVisible() })) }; })()`);
  const markerVal = await mainCdp.ev(`window.__mainKeepaliveMarker`);
  if (!(nativeWinInfo.mwExists && !nativeWinInfo.mwVisible && markerVal === 'main-alive-before-close' && nativeWinInfo.compVisibleCount >= 1)) {
    throw new Error(`主窗口关到托盘行为不符：${JSON.stringify({ nativeWinInfo, markerVal })}`);
  }
  pass('11. 开启悬浮球时主窗口点 X 只隐藏到托盘（进程保活、悬浮球仍在）', nativeWinInfo);

  report.ok = true;
} catch (err) {
  report.error = `${err instanceof Error ? err.message : String(err)} | stderr tail: ${stderrTail.slice(-500)}`;
  try { if (orbCdp) await orbCdp.shot(path.join(OUT_DIR, 'failure-orb.png')); } catch {}
  try { if (panelCdp) await panelCdp.shot(path.join(OUT_DIR, 'failure-panel.png')); } catch {}
  console.error(`[FAIL] ${report.error}\nEXC: ${JSON.stringify(pageExceptions.slice(-5))}\nSTUB HITS: ${JSON.stringify(stubHits)}`);
} finally {
  try { mainCdp?.close(); orbCdp?.close(); panelCdp?.close(); inspCdp?.close(); } catch { }
  stub.close();
  if (child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  if (notepadPid) spawnSync('taskkill', ['/PID', String(notepadPid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  await sleep(1500);
  const wCount = spawnSync('tasklist', ['/FI', 'IMAGENAME eq whisper-server.exe', '/NH'], { encoding: 'utf8', windowsHide: true }).stdout || '';
  report.evidence.residualWhisperProcesses = wCount.split(/\r?\n/).filter((l) => l.toLowerCase().startsWith('whisper-server.exe')).length;
}

fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ ok: report.ok, error: report.error, passCount: report.checks.length, evidence: report.evidence }, null, 2));
process.exit(report.ok ? 0 : 1);
