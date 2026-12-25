#!/usr/bin/env node
/**
 * som-pilot-capture.mjs — 采集 SoM 小样本对照实验用的「真实窗口」控件表 fixture。
 * 依次短暂打开几个系统自带应用（记事本 / 计算器 / 文件资源管理器 / 设置），把前台窗口的真实 UIA 控件表
 * （含编号 n、16 位 id、role、name、centerXY、state）存成 JSON，供 som-pilot.mjs 离线跑对照实验。
 * 不读用户已有窗口内容，每个应用只取前台窗口快照，采完立即关闭并恢复原来的前台窗口。
 * 用法：node scripts/som-pilot-capture.mjs [--only notepad,calc] [--out-dir dist/som-pilot/fixtures]
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
function arg(name, dflt) { const i = process.argv.indexOf(name); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt; }
const bundleDir = path.resolve(repoRoot, 'dist', 'electron-runtime');
const outDir = path.resolve(repoRoot, arg('--out-dir', path.join('dist', 'som-pilot', 'fixtures')));
const only = arg('--only', '') ? arg('--only', '').split(',') : null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const APPS = [
  { key: 'notepad', label: '记事本(空白)', match: /记事本|Notepad/i, launch: () => { spawn('notepad.exe', [], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); } },
  { key: 'paint', label: '画图', match: /画图|Paint/i, launch: () => { spawn(path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'mspaint.exe'), [], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); } },
  { key: 'explorer', label: '资源管理器(docs)', match: /docs/i, launch: () => { spawn('explorer.exe', ['D:\\Maxma\\MaxmaHere\\docs'], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); } },
  { key: 'settings', label: '设置(显示)', match: /设置|Settings/i, launch: () => { spawn('cmd.exe', ['/c', 'start', '', 'ms-settings:display'], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); } },
];

// 这个会话里新起的进程拿不到前台，所以先按标题找到窗口句柄，再用受控 focus 切前台（真实链路：前台切换 → 自适应预取）
function findWindow(regexSource) {
  const script = `Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -match '${regexSource.replace(/'/g, "''")}' } | ForEach-Object { "$($_.Id)|$([int64]$_.MainWindowHandle)|$($_.MainWindowTitle)" }`;
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { timeout: 8000, encoding: 'utf8' });
    const rows = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => { const [pid, hwnd, title] = l.split('|'); return { pid: Number(pid), hwnd: Number(hwnd), title }; });
    return rows.find((r) => r.hwnd > 0) || null;
  } catch { return null; }
}

function closeByHwnd(hwnd) {
  // 只关我们采样的那个窗口（按 MainWindowHandle 匹配），不用 taskkill /IM 误杀用户自己的同类窗口
  const ps = `$p = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -eq ${hwnd} }; foreach ($x in $p) { [void]$x.CloseMainWindow() }`;
  try { execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], { timeout: 8000, stdio: 'ignore' }); } catch { /* ignore */ }
}

function closeExplorer(urlHint) {
  const ps = `$sh = New-Object -ComObject Shell.Application; foreach ($w in @($sh.Windows())) { try { if ($w.LocationURL -like '*${urlHint}*') { $w.Quit() } } catch {} }`;
  try { execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], { timeout: 8000, stdio: 'ignore' }); } catch { /* ignore */ }
}

async function main() {
  const { createDesktopControl } = require(path.join(repoRoot, 'desktop', 'electron', 'desktop-control.cjs'));
  const { startDesktopAgentServer } = require(path.join(repoRoot, 'desktop', 'electron', 'desktop-agent-server.cjs'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maxma-som-pilot-'));
  const quiet = { info() {}, warn() {}, error() {}, debug() {} };
  const control = createDesktopControl({ bundleDir, logger: quiet });
  const server = startDesktopAgentServer({ control, dataDir, logger: quiet });
  let port = 0; let secret = ''; let rid = 0;
  async function post(action, args, timeoutMs = 15_000) {
    const request_id = `cap-${String(++rid).padStart(4, '0')}-${Math.random().toString(36).slice(2, 8)}`;
    const t0 = Date.now();
    const res = await fetch(`http://127.0.0.1:${port}/execute`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-maxma-desktop-secret': secret }, body: JSON.stringify({ action, args, request_id }), signal: AbortSignal.timeout(timeoutMs) });
    const json = await res.json();
    return { ...json, wallMs: Date.now() - t0 };
  }
  fs.mkdirSync(outDir, { recursive: true });
  const report = [];
  try {
    ({ port } = await server.start());
    secret = JSON.parse(fs.readFileSync(server.configPath, 'utf8')).secret;
    const fg0 = await post('snapshot', { maxControls: 4, sinceSnapshot: false, usePrefetch: false });
    const restoreHwnd = Number(fg0.data?.window?.hwnd || 0);

    for (const app of APPS) {
      if (only && !only.includes(app.key)) continue;
      const entry = { key: app.key, label: app.label, ok: false };
      try {
        try { app.launch(); } catch (e) { throw new Error('启动失败：' + String(e?.message || e)); }
        let win = null;
        const deadline = Date.now() + 16_000;
        while (Date.now() < deadline && !win) {
          await sleep(900);
          win = findWindow(app.match.source);
        }
        if (!win) throw new Error('未找到窗口：' + app.match);
        // 切到前台（也顺带触发一次真实的「前台切换 → 自动预取」），稍等一下让窗口完成激活/首帧排版
        // 某些前台环境（如浏览器/远程桌面占焦点）下 SetForegroundWindow 会被前台锁拒绝：此时不放弃取样，
        // 改为按 hwnd 直接快照该窗口（UIA 快照本来就支持指定 hwnd），并在报告里如实记 focusOk=false。
        const f = await post('focus', { hwnd: win.hwnd });
        const focusOk = Boolean(f.ok && f.data?.focused === true);
        if (!focusOk) console.log('[capture] focus 未确认：' + JSON.stringify(f.data?.verify || f.error || f.code || f));
        await sleep(650);
        const r = await post('snapshot', { maxControls: 64, sinceSnapshot: false, usePrefetch: false, hwnd: win.hwnd }, 30_000);
        if (!r.ok) throw new Error('snapshot 失败:' + (r.error || r.code));
        const snap = r.data; const w = snap.window || {};
        const controls = Array.isArray(snap.controls) ? snap.controls : [];
        if (controls.length === 0) throw new Error('控件表为空（title=' + w.title + '）');
        const fixture = { key: app.key, label: app.label, capturedAt: new Date().toISOString(), focusOk, window: { title: w.title, cls: w.cls, hwnd: w.hwnd, w: w.w, h: w.h }, controls, truncated: controls.length >= 64, wallMs: r.wallMs };
        fs.writeFileSync(path.join(outDir, `${app.key}.json`), JSON.stringify(fixture, null, 2));
        entry.ok = true; entry.title = w.title; entry.controls = controls.length; entry.wallMs = r.wallMs; entry.focusOk = focusOk;
        await sleep(250);
        try { if (app.key === 'explorer') closeExplorer('MaxmaHere'); else closeByHwnd(win.hwnd); } catch { /* ignore */ }
        await sleep(450);
      } catch (e) { entry.error = String(e?.message || e); }
      report.push(entry);
      console.log('[capture]', JSON.stringify(entry));
    }
    if (restoreHwnd) { try { await post('focus', { hwnd: restoreHwnd }); } catch { /* ignore */ } }
  } catch (e) {
    console.log('[capture] FATAL', String(e?.message || e));
  } finally {
    try { await control.stop(); } catch { /* ignore */ }
    try { server.stop(); } catch { /* ignore */ }
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  process.exit(report.length > 0 && report.every((r) => r.ok) ? 0 : 1);
}
main();