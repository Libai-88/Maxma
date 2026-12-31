#!/usr/bin/env node
/**
 * desktop-prefetch-e2e.mjs — 真机验证：换前台 → 实时观察 → 显式预取 → 单次命中。
 *
 * 走的是真实链路：desktop-agent-server(HTTP) → desktop-control → desktop-helper.exe(UIA/Win32)。
 * 目标窗口用 scripts/desktop-e2e-form.ps1 起的受控 WinForms 小窗（两个同名「发送」按钮 + 输入框 + 复选），
 * 从不读用户正在用的程序；另起一个「停车窗」保证 focus 一定是一次真实的前台切换。
 * 全程 ~2 秒，结束两个窗体进程一起杀掉。
 *
 * 用法：node scripts/desktop-prefetch-e2e.mjs [--bundle-dir dist/electron-runtime] [--json]
 * 断言：focus 必须校验前台变化，首个 snapshot 走实时采集；
 *       显式 prefetch 后 snapshot 必须命中且 age<2500ms；之后再次走实时采集。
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
const asJson = process.argv.includes('--json');
const formScript = path.join(__dirname, 'desktop-e2e-form.ps1');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startForm(title, left, top) {
  // windowsHide 必须为 false：STARTUPINFO 的 SW_HIDE 会让 WinForms 首窗口隐藏，UIA 拿不到子控件。控制台由 ps1 自己藏。
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-File', formScript,
    '-Title', title, '-Left', String(left), '-Top', String(top), '-AutoCloseSeconds', '20'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const hwnd = new Promise((resolve, reject) => {
    let buf = '';
    const to = setTimeout(() => reject(new Error(`等待窗口句柄超时（12s）：${title}`)), 12_000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      buf += d;
      const m = buf.match(/^\s*(\d{4,})\s*$/m);
      if (m) { clearTimeout(to); resolve(Number(m[1])); }
    });
    child.once('exit', (code) => { clearTimeout(to); reject(new Error(`窗体进程提前退出 code=${code}：${title}`)); });
  });
  return { child, hwnd };
}

async function main() {
  const result = { ok: false, checks: {}, steps: [] };
  const { createDesktopControl } = require(path.join(repoRoot, 'desktop', 'electron', 'desktop-control.cjs'));
  const { startDesktopAgentServer } = require(path.join(repoRoot, 'desktop', 'electron', 'desktop-agent-server.cjs'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maxma-prefetch-e2e-'));
  const quiet = { info() {}, warn() {}, error() {}, debug() {} };
  const control = createDesktopControl({ bundleDir, logger: quiet });
  const server = startDesktopAgentServer({ control, dataDir, logger: quiet });
  const forms = [];
  let port = 0;
  let secret = '';
  let rid = 0;

  async function post(action, args, timeoutMs = 15_000) {
    const request_id = `e2e-${String(++rid).padStart(4, '0')}-${Math.random().toString(36).slice(2, 8)}`;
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

    // 0) 停车窗 + 目标窗（都受控）；谁最后抢到前台都行，步骤 2 会处理
    forms.push(startForm('Maxma E2E Park', 560, 80));
    const parkHwnd = await forms[0].hwnd;
    forms.push(startForm('Maxma E2E Target', 80, 80));
    const targetHwnd = await forms[1].hwnd;
    await sleep(350);
    result.steps.push({ step: 'forms-ready', parkHwnd, targetHwnd });

    const park = await post('focus', { hwnd: parkHwnd });
    if (!park.ok || park.data?.focused !== true) throw new Error('无法切到测试停车窗');
    result.steps.push({ step: 'park', verify: park.data?.verify || null, wallMs: park.wallMs });

    // 2) focus 必须报告前台变化。切窗后不在命令线程插入控件扫描。
    const focus = await post('focus', { hwnd: targetHwnd });
    if (!focus.ok) throw new Error('focus 失败：' + (focus.error || focus.code));
    const v = focus.data?.verify || {};
    result.checks.formFocused = focus.data?.focused === true;
    result.checks.focusVerifiedForeground = v.changed === true && v.by === 'foreground';
    result.steps.push({ step: 'focus', focused: focus.data?.focused, verify: v, focusFallback: focus.data?.focusFallback === true, wallMs: focus.wallMs });

    const afterSwitch = await post('snapshot', { maxControls: 48, sinceSnapshot: false, usePrefetch: true });
    if (!afterSwitch.ok) throw new Error('切窗后 snapshot 失败：' + (afterSwitch.error || afterSwitch.code));
    result.checks.noImplicitPrefetch = afterSwitch.data?.fromPrefetch !== true;

    // 3) 显式预取仍然能被 observe 单次消费。
    const prefetch = await control.execute('prefetch', { maxControls: 48 }, 10_000);
    result.checks.prefetched = prefetch.prefetched === true && prefetch.hwnd === targetHwnd;
    const snap1 = await post('snapshot', { maxControls: 48, sinceSnapshot: false, usePrefetch: true });
    if (!snap1.ok) throw new Error('snapshot#1 失败：' + (snap1.error || snap1.code));
    const names = Array.isArray(snap1.data?.controls) ? snap1.data.controls.map((c) => c.name) : [];
    result.checks.hitAfterExplicitPrefetch = snap1.data?.fromPrefetch === true;
    result.checks.hitAgeMs = Number(snap1.data?.prefetchAgeMs ?? -1);
    result.checks.hitFresh = result.checks.hitAgeMs >= 0 && result.checks.hitAgeMs < 2500;
    result.checks.controls = names.length;
    result.checks.hasSendButtons = names.filter((n) => n === '发送').length === 2;
    result.steps.push({ step: 'snapshot-hit', fromPrefetch: snap1.data?.fromPrefetch === true, prefetchAgeMs: snap1.data?.prefetchAgeMs, controls: names.length, wallMs: snap1.wallMs });

    // 4) 再观察一次：预取是单次消费，必须走实时采集（不能拿旧表糊弄）
    const snap2 = await post('snapshot', { maxControls: 48, sinceSnapshot: false, usePrefetch: true });
    if (!snap2.ok) throw new Error('snapshot#2 失败：' + (snap2.error || snap2.code));
    result.checks.secondMiss = !(snap2.data?.fromPrefetch === true);
    result.steps.push({ step: 'snapshot-live', fromPrefetch: snap2.data?.fromPrefetch === true, controls: Array.isArray(snap2.data?.controls) ? snap2.data.controls.length : 0, wallMs: snap2.wallMs });

    const exact = await post('snapshot', { hwnd: targetHwnd, exactName: '发送' });
    const exactRows = exact.data?.controls || [];
    result.checks.exactPreservesDuplicates = exact.ok && exactRows.length === 2 &&
      exactRows.every((row) => row.name === '发送') && exactRows[0].id !== exactRows[1].id;
    const missing = await post('snapshot', { hwnd: targetHwnd, exactName: 'Maxma fixture has no such control' });
    result.checks.exactMissIsEmpty = missing.ok && missing.data?.controls?.length === 0;

    result.ok = Object.entries(result.checks)
      .filter(([k]) => typeof result.checks[k] === 'boolean')
      .every(([, val]) => val === true);
  } catch (err) {
    result.error = String(err?.message || err);
  } finally {
    for (const f of forms) { try { f.child.kill(); } catch { /* ignore */ } }
    try { await control.stop(); } catch { /* ignore */ }
    try { server.stop(); } catch { /* ignore */ }
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const s of result.steps) console.log('[prefetch-e2e]', JSON.stringify(s));
    if (result.error) console.log('[prefetch-e2e] ERROR:', result.error);
    console.log(`[prefetch-e2e] ${result.ok ? 'PASS' : 'FAIL'} checks=${JSON.stringify(result.checks)}`);
  }
  process.exit(result.ok ? 0 : 1);
}

main();
