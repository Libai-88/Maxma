#!/usr/bin/env node
/**
 * desktop-som-e2e.mjs — 真机验证「控件编号（SoM）」整条链路（受控 WinForms 窗体，不读用户窗口）：
 *   文本快照带稳定编号 → 用编号 invoke（勾选复选）→ 状态变了、编号不变 → 用编号 click（点输入框中心）
 *   → 截图标注（琥珀数字）落盘成 jpg 供肉眼核对。
 * 用法：node scripts/desktop-som-e2e.mjs [--bundle-dir dist/electron-runtime] [--out dist/som-annotated-sample.jpg] [--json]
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function arg(name, dflt) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}
const bundleDir = path.resolve(repoRoot, arg('--bundle-dir', path.join('dist', 'electron-runtime')));
const outFile = path.resolve(repoRoot, arg('--out', path.join('dist', 'som-annotated-sample.jpg')));
const asJson = process.argv.includes('--json');
const formScript = path.join(__dirname, 'desktop-e2e-form.ps1');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startForm(title, left, top) {
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-File', formScript,
    '-Title', title, '-Left', String(left), '-Top', String(top), '-AutoCloseSeconds', '25'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const hwnd = new Promise((resolve, reject) => {
    let buf = '';
    const to = setTimeout(() => reject(new Error(`等待窗口句柄超时：${title}`)), 12_000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      buf += d;
      const m = buf.match(/^\s*(\d{4,})\s*$/m);
      if (m) { clearTimeout(to); resolve(Number(m[1])); }
    });
    child.once('exit', (code) => { clearTimeout(to); reject(new Error(`窗体进程提前退出 code=${code}`)); });
  });
  return { child, hwnd };
}

async function main() {
  const result = { ok: false, checks: {}, steps: [] };
  const { createDesktopControl } = require(path.join(repoRoot, 'desktop', 'electron', 'desktop-control.cjs'));
  const { startDesktopAgentServer } = require(path.join(repoRoot, 'desktop', 'electron', 'desktop-agent-server.cjs'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maxma-som-e2e-'));
  const quiet = { info() {}, warn() {}, error() {}, debug() {} };
  const control = createDesktopControl({ bundleDir, logger: quiet });
  const server = startDesktopAgentServer({ control, dataDir, logger: quiet });
  const forms = [];
  let port = 0;
  let secret = '';
  let rid = 0;

  async function post(action, args, timeoutMs = 15_000) {
    const request_id = `som-${String(++rid).padStart(4, '0')}-${Math.random().toString(36).slice(2, 8)}`;
    const t0 = Date.now();
    const res = await fetch(`http://127.0.0.1:${port}/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-maxma-desktop-secret': secret },
      body: JSON.stringify({ action, args, request_id }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = await res.json();
    return { ...json, wallMs: Date.now() - t0 };
  }

  try {
    ({ port } = await server.start());
    secret = JSON.parse(fs.readFileSync(server.configPath, 'utf8')).secret;

    forms.push(startForm('Maxma E2E Park', 560, 80));
    const parkHwnd = await forms[0].hwnd;
    forms.push(startForm('Maxma E2E Target', 80, 80));
    const targetHwnd = await forms[1].hwnd;
    await sleep(350);

    // 确保前台不是目标窗（否则 focus 不产生 foreground 变化，验不到 real path；也不影响编号本身）
    const fg0 = await post('snapshot', { maxControls: 4, sinceSnapshot: false, usePrefetch: false });
    if (Number(fg0.data?.window?.hwnd || 0) === targetHwnd) { await post('focus', { hwnd: parkHwnd }); await sleep(80); }
    const focus = await post('focus', { hwnd: targetHwnd });
    // 远程桌面/前台被其他程序独占时，Windows 前台锁会拒绝后台切窗（focused=false）：这不是编号链路的问题——
    // 快照按 hwnd 直接取，invoke 走原生 UIA 不依赖前台，只有真实鼠标 click 需要前台，缺前台时跳过 click 并如实标注 PARTIAL。
    const fgOk = Boolean(focus.ok && focus.data?.focused === true);
    if (!fgOk) result.steps.push({ step: 'focus-unavailable', verify: focus.data?.verify || focus.error || focus.code || null });

    // 1) 文本快照：每个控件都要有编号，且全局唯一
    const snap1 = await post('snapshot', { maxControls: 48, sinceSnapshot: false, usePrefetch: false, hwnd: targetHwnd });
    if (!snap1.ok) throw new Error('snapshot 失败：' + (snap1.error || snap1.code));
    const controls = Array.isArray(snap1.data?.controls) ? snap1.data.controls : [];
    const numbered = controls.filter((c) => Number.isInteger(Number(c.n)) && Number(c.n) > 0);
    const nos = numbered.map((c) => Number(c.n));
    result.checks.allNumbered = controls.length > 0 && numbered.length === controls.length;
    result.checks.uniqueNumbers = new Set(nos).size === nos.length;
    const byName = (name, role) => numbered.find((c) => c.name === name && (!role || c.role === role));
    const remember = byName('记住我', 'checkbox');
    const draft = numbered.find((c) => c.role === 'edit');
    const sends = numbered.filter((c) => c.name === '发送');
    result.checks.foundTargets = !!remember && !!draft && sends.length === 2;
    result.steps.push({ step: 'snapshot-numbered', controls: controls.length, maxNo: Math.max(...nos), sample: numbered.slice(0, 6).map((c) => `${c.n}|${c.role}|${c.name}`), wallMs: snap1.wallMs });
    if (!remember || !draft) throw new Error('没找到测试控件（记住我 / 输入框）');

    // 2) 用编号 invoke 勾选「记住我」：原生 TogglePattern，不注入鼠标
    const inv = await post('invoke', { targetId: String(remember.n), expectedWindow: targetHwnd });
    if (!inv.ok) throw new Error('invoke 失败：' + (inv.error || inv.code));
    result.checks.invokeByNumber = inv.data?.invoked === true && inv.data?.pattern === 'toggle';
    await sleep(120);

    // 3) 再快照：状态真的变了（state=true），且编号没变（稳定，不重排）
    const snap2 = await post('snapshot', { maxControls: 48, sinceSnapshot: false, usePrefetch: false, hwnd: targetHwnd });
    const remember2 = (snap2.data?.controls || []).find((c) => c.role === 'checkbox');
    result.checks.toggledState = remember2?.state === true;
    result.checks.numberStable = Number(remember2?.n) === Number(remember.n);
    result.steps.push({ step: 'invoke-by-number', targetId: remember.n, pattern: inv.data?.pattern, wallMs: inv.wallMs, stateAfter: remember2?.state, numberAfter: remember2?.n });

    // 4) 只给编号 click 输入框：助手解析控件中心 → 点中 → 焦点变化（verify changed by focus）；需要目标窗确实在前台（否则真实鼠标会点到别处）
    if (fgOk) {
      const clk = await post('click', { targetId: String(draft.n), expectedWindow: targetHwnd });
      if (!clk.ok) throw new Error('click 失败：' + (clk.error || clk.code));
      result.checks.clickByNumber = clk.data?.clicked === true && clk.data?.method === 'uia-center';
      result.checks.clickVerified = clk.data?.verify?.changed === true;
      result.steps.push({ step: 'click-by-number', targetId: draft.n, clickedAt: [clk.data?.x, clk.data?.y], method: clk.data?.method, verify: clk.data?.verify || null, wallMs: clk.wallMs });
      await sleep(100);
    } else {
      result.skipped = result.skipped || [];
      result.skipped.push('click-by-number');
    }

    // 5) 截图标注：落盘 jpg 供肉眼核对（编号与文本表同源）
    const shot = await post('screenshot', { target: 'window', hwnd: targetHwnd, maxWidth: 900, annotate: true }, 20_000);
    if (!shot.ok) throw new Error('screenshot 失败：' + (shot.error || shot.code));
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, Buffer.from(String(shot.data?.data || ''), 'base64'));
    result.checks.annotated = shot.data?.annotated === true && Number(shot.data?.marked || 0) >= 5;
    result.steps.push({ step: 'screenshot-annotated', marked: shot.data?.marked, size: [shot.data?.width, shot.data?.height], bytes: fs.statSync(outFile).size, wallMs: shot.wallMs });

    result.ok = Object.values(result.checks).every((v) => v === true);
    result.partial = !result.ok && Array.isArray(result.skipped) && result.skipped.length > 0 && Object.values(result.checks).every((v) => v === true || v === undefined);
  } catch (err) {
    result.error = String(err?.message || err);
  } finally {
    for (const f of forms) { try { f.child.kill(); } catch { /* ignore */ } }
    try { await control.stop(); } catch { /* ignore */ }
    try { server.stop(); } catch { /* ignore */ }
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  if (asJson) console.log(JSON.stringify(result, null, 2));
  else {
    for (const s of result.steps) console.log('[som-e2e]', JSON.stringify(s));
    if (result.error) console.log('[som-e2e] ERROR:', result.error);
    console.log(`[som-e2e] ${result.ok ? 'PASS' : result.partial ? 'PARTIAL' : 'FAIL'} checks=${JSON.stringify(result.checks)}${result.skipped ? ' skipped=' + JSON.stringify(result.skipped) : ''} out=${outFile}`);
  }
  process.exit(result.ok || result.partial ? 0 : 1);
}

main();