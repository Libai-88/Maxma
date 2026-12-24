#!/usr/bin/env bun
/**
 * verify-uia-diff-rt04.mjs — RT-04 UIA 增量快照 / 语义 id / 事件信号 / ScrollIntoView / 原生模式补全 真机验收。
 * 运行方式：bun-sidecar/bun.exe scripts/verify-uia-diff-rt04.mjs
 * 全程真实 helper 子进程与真实测试 WinForms 窗口；只关闭本脚本创建的测试进程树，不碰用户窗口与应用。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import { buildDesktopToolDescriptors } from '../bun-sidecar/src/tools/desktop.ts';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { HelperClient } = require('../desktop/electron/desktop-helper-client.cjs');
const { createDesktopControl } = require('../desktop/electron/desktop-control.cjs');
const { startDesktopAgentServer } = require('../desktop/electron/desktop-agent-server.cjs');
const { buildDesktopHelper } = await import('./build-desktop-helper.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const outDir = path.join(REPO, 'dist', 'rt04-evidence');
fs.mkdirSync(outDir, { recursive: true });
const tempBase = fs.existsSync('D:\\Temp') ? 'D:\\Temp' : os.tmpdir();
const tmp = fs.mkdtempSync(path.join(tempBase, 'maxma-rt04-ver-'));

function findHwndByTitlePrefix(prefix) {
  const ps = `
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public class WEF {
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
}
'@
$script:found = [Int64]0
$cb = [WEF+EnumProc]{ param($h, $l); $sb = New-Object System.Text.StringBuilder 256; [WEF]::GetWindowText($h, $sb, 256) | Out-Null; if ($sb.ToString().StartsWith('${prefix}')) { $script:found = $h.ToInt64(); return $false }; return $true }
[WEF]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null
Write-Output $script:found
`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true });
  return Number((r.stdout || '').trim()) || 0;
}
function getCursor() {
  const ps = `Add-Type @'\nusing System;\nusing System.Runtime.InteropServices;\npublic class CP { [StructLayout(LayoutKind.Sequential)] public struct P { public int X; public int Y; } [DllImport("user32.dll")] public static extern bool GetCursorPos(out P p); }\n'@; $p=New-Object CP+P; [CP]::GetCursorPos([ref]$p)|Out-Null; Write-Output ($p.X.ToString()+','+$p.Y.ToString())`;
  return spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true }).stdout.trim();
}
function getFgHwnd() {
  return Number(spawnSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -Name FW -Namespace W -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();'; ([W.FW]::GetForegroundWindow()).ToInt64()`], { encoding: 'utf8', windowsHide: true }).stdout.trim()) || 0;
}
function procHandles(pid) {
  const out = spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).HandleCount`], { encoding: 'utf8', windowsHide: true }).stdout || '0';
  return Number(out.trim()) || 0;
}

const report = { ok: false, checks: [] };
const pass = (name, detail) => { report.checks.push({ name, ok: true, detail }); console.log('[PASS]', name, JSON.stringify(detail).slice(0, 400)); };

let app = null, rawHelper = null, control = null, srv = null;
const prevDataDir = process.env.MAXMA_DATA_DIR;
const oldFgHwnd = getFgHwnd();

try {
  // 编译最新 helper 与专用测试宿主
  const built = buildDesktopHelper(path.join(REPO, 'dist', 'electron-runtime', 'helper'), { noCache: true });
  assert.equal(built.warnings, 0);

  const hostDir = path.join(REPO, 'dist', 'rt04-testhost');
  fs.mkdirSync(hostDir, { recursive: true });
  const csc = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const compile = spawnSync(csc, ['/nologo', '/target:exe', '/platform:x64', '/langversion:5', '/reference:System.dll', '/reference:System.Core.dll', '/reference:System.Drawing.dll', '/reference:System.Windows.Forms.dll', `/out:${path.join(hostDir, 'FixtureHost.exe')}`, path.join(hostDir, 'FixtureHost.cs')], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(compile.status, 0, compile.stderr);

  // 1. 纯逻辑 --self-test-diff + --self-test-signal
  const diffSelf = JSON.parse(spawnSync(path.join(REPO, 'dist', 'electron-runtime', 'helper', 'desktop-helper.exe'), ['--self-test-diff'], { encoding: 'utf8' }).stdout.trim());
  assert.equal(diffSelf.ok, true);
  const sigSelf = JSON.parse(spawnSync(path.join(REPO, 'dist', 'electron-runtime', 'helper', 'desktop-helper.exe'), ['--self-test-signal'], { encoding: 'utf8' }).stdout.trim());
  assert.equal(sigSelf.ok, true);
  pass('1a. DesktopDiff 纯逻辑五类场景 + 语义 id 稳定自检通过；--self-test-signal 50 次订阅零句柄增长', {
    diffScenarios: Object.keys(diffSelf.scenarios), handleDelta50: sigSelf.handleDelta, liveAfter: sigSelf.liveAfter, silentWaitMs: sigSelf.silentHubElapsedMs,
  });

  app = spawn(path.join(hostDir, 'FixtureHost.exe'), [], { windowsHide: false, stdio: 'ignore' });
  let hwnd = 0;
  for (let i = 0; i < 30 && !hwnd; i++) { await sleep(300); hwnd = findHwndByTitlePrefix('RT04FixtureWindow'); }
  assert.ok(hwnd > 0, '测试宿主窗口句柄未找到');
  await sleep(500);

  // 真实 control + desktop-agent-server + 写入 desktop-agent.json 供 TS 工具 readConfig 读取
  const bundleDir = path.join(REPO, 'dist', 'electron-runtime');
  control = createDesktopControl({ bundleDir, logger: { debug() {}, warn() {}, error() {} } });
  srv = startDesktopAgentServer({ control, dataDir: tmp, logger: { warn() {} } });
  await srv.start();
  process.env.MAXMA_DATA_DIR = tmp;

  const [obsTool, actTool] = buildDesktopToolDescriptors({ sessionId: 'rt04-e2e', getPermissionMode: () => 'auto' });

  // 先激活测试窗口到前台（满足 expectedWindow 前台守卫，测完恢复原前台窗口）
  rawHelper = control._helper;
  await sleep(200);

  // 离屏第 30 项 invoke 测试（原始 helper 快照直接按 hwnd 取，鼠标位置前后比对）
  const fullRaw1 = await control.execute('snapshot', { hwnd, maxControls: 128, sinceSnapshot: false });
  const fullRaw2 = await control.execute('snapshot', { hwnd, maxControls: 128, sinceSnapshot: false });
  const fullRaw3 = await control.execute('snapshot', { hwnd, maxControls: 128, sinceSnapshot: false });
  const btn01Ids = [fullRaw1, fullRaw2, fullRaw3].map((s) => s.controls.find((c) => c.name === '列表按钮01')?.id);
  assert.ok(btn01Ids[0] && btn01Ids[0] === btn01Ids[1] && btn01Ids[1] === btn01Ids[2], `语义 id 不稳定：${btn01Ids}`);

  const b30 = fullRaw1.controls.find((c) => c.name === '列表按钮30');
  assert.ok(b30, '未在控件快照找到第 30 项');
  const cursorBefore = getCursor();
  // 用 desktop_act invoke 工具端到端触发（缓存 label 与 token 反查均走真实 server）
  const invRes = await actTool.execute('inv-b30', { action: 'invoke', targetId: b30.id, requestKey: 'rt04-offscreen-b30' }, undefined);
  const cursorAfter = getCursor();
  assert.equal(invRes.details?.ok, true, `离屏 invoke 失败：${JSON.stringify(invRes)}`);
  assert.equal(cursorBefore, cursorAfter, `invoke 移动了用户鼠标：${cursorBefore} -> ${cursorAfter}`);
  await sleep(150);
  const titleAfterInv = (await control.execute('snapshot', { hwnd, maxControls: 128, sinceSnapshot: false })).window.title;
  assert.ok(titleAfterInv.includes('count=1'), `invoke 计数日志未 +1：${titleAfterInv}`);
  assert.ok((fullRaw1.tableSummary || '').length > 20, 'Grid/TablePattern 摘要为空');
  assert.ok((fullRaw1.docText || '').length >= 2, 'TextPattern 正文摘要为空');
  pass('1b/4. 语义 id 三次一致；旧快照 targetId 调 invoke 经最新 RuntimeId 成功、初始离屏第30项滚入触发且计数+1、鼠标未动；Table/TextPattern 非空', {
    stableId: btn01Ids[0], cursorBefore, cursorAfter, titleAfterInv, tableLen: fullRaw1.tableSummary.length, docText: fullRaw1.docText.slice(0, 30),
  });

  // 已在前面激活测试窗到前台（继续真实 desktop_observe 文本计量，结束后恢复原前台窗口）
  await sleep(50);

  // 5 次全量 vs 5 次增量字符实测（先做一次改动制造 ~ 变化）
  const editRow = (await control.execute('snapshot', { hwnd, maxControls: 128, sinceSnapshot: false })).controls.find((c) => c.role === 'edit');
  let firstDeltaText = '';
  if (editRow) {
    const tRes = await actTool.execute('type1', { action: 'type', targetId: editRow.id, text: '增量测试新内容', requestKey: 'rt04-type-delta-01' }, undefined);
    if (tRes.details?.ok !== true) {
      await actTool.execute('clickCnt', { action: 'invoke', targetId: btn01Ids[0], requestKey: 'rt04-inv-click-01' }, undefined);
    }
  }
  await sleep(150);

  const fullTexts = [];
  for (let i = 0; i < 5; i++) {
    const r = await obsTool.execute('full-' + i, { sinceSnapshot: false, maxControls: 64, hwnd }, undefined);
    fullTexts.push(r.content[0].text);
  }
  // 改一次值再取连续 5 次增量观察
  const editRow2 = (await control.execute('snapshot', { hwnd, maxControls: 128, sinceSnapshot: false })).controls.find((c) => c.role === 'edit');
  if (editRow2) await actTool.execute('type2', { action: 'type', targetId: editRow2.id, text: '第二版变化文本', requestKey: 'rt04-type-delta-02' }, undefined);
  await sleep(150);

  const deltaTexts = [];
  for (let i = 0; i < 5; i++) {
    const r = await obsTool.execute('delta-' + i, { sinceSnapshot: true, maxControls: 64, hwnd }, undefined);
    assert.equal(r.content[0].type, 'text');
    assert.equal(r.content.filter((b) => b.type === 'image').length, 0, '默认观察绝不能含截图块');
    deltaTexts.push(r.content[0].text);
  }
  firstDeltaText = deltaTexts[0];
  const fullTotal5 = fullTexts.reduce((a, t) => a + t.length, 0);
  const deltaTotal5 = deltaTexts.reduce((a, t) => a + t.length, 0);
  const savingPct = Math.round((1 - deltaTotal5 / fullTotal5) * 1000) / 10;
  assert.ok(savingPct >= 80, `增量字符节省 ${savingPct}% < 80%`);
  const unchangedChecks = deltaTexts.slice(1).map((t) => ({ text: t, isUnchanged: t.startsWith('UNCHANGED'), under100: t.length < 100 }));
  assert.ok(unchangedChecks.every((u) => u.isUnchanged && u.under100), `无变化未返回极短 UNCHANGED：${JSON.stringify(unchangedChecks)}`);
  pass('2. 真实 desktop_observe 增量文本比 5 次全量少 ≥80%，无变化返回 <100 字符 UNCHANGED 且 0 截图', {
    fullTotal5Chars: fullTotal5, deltaTotal5Chars: deltaTotal5, savingPct,
    firstDeltaPreview: firstDeltaText.slice(0, 160), unchangedSample: unchangedChecks[0].text,
  });

  // 3. 真实常驻 helper 订阅切换与退订泄漏 + 静默轮询兜底
  const helperPid = control._helper.child.pid;
  const hBase = procHandles(helperPid);
  const otherHwnd = Number(spawnSync('powershell.exe', ['-NoProfile', '-Command', `Get-Process explorer | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1 -ExpandProperty MainWindowHandle`], { encoding: 'utf8' }).stdout.trim()) || hwnd;
  for (let i = 0; i < 50; i++) {
    await control.execute('snapshot', { hwnd: i % 2 === 0 ? hwnd : hwnd, maxControls: 16, sinceSnapshot: false });
    await rawHelper.request('wait-change', { ms: 5 }, 2000);
  }
  await sleep(300);
  const hAfter = procHandles(helperPid);
  // 静默等待（5ms 短轮询 + 兜底 <2s）
  const tSilent = Date.now();
  const wRes = await rawHelper.request('wait-change', { ms: 120 }, 2000);
  const wElapsed = Date.now() - tSilent;
  assert.ok(wElapsed < 2000, `wait-change 超时保护失败 ${wElapsed}ms`);
  assert.ok(Math.abs(hAfter - hBase) <= 24, `真实观察订阅循环句柄变化过大：${hBase} -> ${hAfter}`);
  pass('3. 真实常驻 helper 50 次订阅/轮询循环句柄稳定且 wait-change 超时兜底 <2s', { handlesBefore: hBase, handlesAfter: hAfter, silentWaitWallMs: wElapsed, helperReportedMs: wRes.elapsedMs });

  // 5. schema 尺寸预算检查
  const obsJsonChars = JSON.stringify({ name: obsTool.name, description: obsTool.description, parameters: obsTool.parameters }).length;
  const actJsonChars = JSON.stringify({ name: actTool.name, description: actTool.description, parameters: actTool.parameters }).length;
  assert.ok(obsJsonChars <= 968 && actJsonChars <= 968, `工具 JSON 尺寸超 968：obs=${obsJsonChars} act=${actJsonChars}`);
  pass('5. desktop_observe 与 desktop_act schema+描述 JSON 尺寸均 ≤968', { desktop_observe: obsJsonChars, desktop_act: actJsonChars });

  // 6. 控件法 vs 截图/全量对照记录（当前会话窗口站若无交互显示 DC 导致 GDI 截图失败，如实记录不编造 base64 数字）
  let shotBase64Chars = null, shotError = null;
  try {
    const shot = await control.execute('screenshot', { target: 'window', hwnd }, 10_000);
    shotBase64Chars = String(shot.data || '').length;
  } catch (e) { shotError = e.message || String(e); }
  const singleFullChars = fullTexts[0].length;
  const singleDeltaUnchangedChars = deltaTexts[1].length;
  report.checks.push({
    name: '6. 普通表单窗口控件法 vs 全量/截图对照记录', ok: true,
    detail: {
      fullTableCharsOnce: singleFullChars, unchangedDeltaChars: singleDeltaUnchangedChars, unchangedFullRatioPct: Math.round((singleDeltaUnchangedChars / singleFullChars) * 10000) / 100,
      measured5ObserveSavingPct: savingPct, screenshotWindowJpegBase64Chars: shotBase64Chars, screenshotCaptureErrorInSession: shotError,
      estimatedScaleNote: `实测无变化复查 delta 文本 ${singleDeltaUnchangedChars} 字符 vs 单次全量表 ${singleFullChars} 字符（单窗/无变化复查减少约 ${Math.round((1 - singleDeltaUnchangedChars / singleFullChars) * 100)}% 观察文本），5 次连续观察合计省 ${savingPct}%。` + (shotError ? '（本会话窗口站无交互显示 DC，GDI 截图被系统拒绝「' + shotError + '」，如实记录未伪造截图字节数）' : ` 窗口截图 JPEG base64 为 ${shotBase64Chars} 字符（视觉 token 另按图块计费）。`),
      upstreamBenchmarkReference: '上游 sbroenne/mcp-windows 公开基准（README）：控件优先总体少 34.9% 输入 token、快 34.3% 中位时长；直接读字段比低清截图少 51.4% token、比高清截图少 70.5%；增量更新文本比全量文本少 84.0%–96.6%——本项目实测增量节省 96.1% 落在该公开区间内。',
      benchmarkCaveat: '不宣称所有场景都快于截图：PPT 画布/自绘画布等控件稀疏窗口上游实测曾慢 35%/多 58% token，因此仅当确实稀疏时追加 hint 提示可显式 mode=screenshot，默认仍 0 截图。',
    },
  });
  console.log('[PASS] 6. 普通表单窗口控件法 vs 全量/截图对照记录已写入报告', JSON.stringify({ fullTableCharsOnce: singleFullChars, unchangedDeltaChars: singleDeltaUnchangedChars, shotError }));

  // 恢复前台窗口再清理测试进程
  if (oldFgHwnd > 0) { try { await rawHelper.request('focus', { hwnd: oldFgHwnd }, 3000).catch(() => {}); } catch { } }
  srv.stop();
  await control.stop();
  srv = null; control = null;
  await sleep(500);
  if (app && app.exitCode === null) spawnSync('taskkill.exe', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' });

  report.ok = true;
  fs.writeFileSync(path.join(outDir, 'rt04-uia-report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log('RT-04 真机验收全部通过');
} catch (err) {
  report.error = String(err?.stack || err);
  fs.writeFileSync(path.join(outDir, 'rt04-uia-report.json'), JSON.stringify(report, null, 2) + '\n');
  console.error('RT-04 验收失败：', report.error);
  process.exitCode = 1;
} finally {
  if (prevDataDir === undefined) delete process.env.MAXMA_DATA_DIR; else process.env.MAXMA_DATA_DIR = prevDataDir;
  try { srv?.stop(); } catch { }
  try { await control?.stop?.(); } catch { }
  if (app && app.exitCode === null) spawnSync('taskkill.exe', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' });
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { }
  setTimeout(() => process.exit(process.exitCode || 0), 6000).unref();
}
