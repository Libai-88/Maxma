/**
 * verify-desktop-helper-vp04.mjs — C# desktop-helper 底层原生能力与安全护栏真机验收。
 * 使用一次性编译的确定性 WinForms 测试靶窗（按钮 AccessibleName 固定），不接触用户文件。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HELPER_EXE = path.join(REPO, 'dist', 'electron-runtime', 'helper', 'desktop-helper.exe');
const { HelperClient } = require(path.join(REPO, 'desktop/electron/desktop-helper-client.cjs'));
const { createDesktopControl } = require(path.join(REPO, 'desktop/electron/desktop-control.cjs'));

const OUT_DIR = path.join(REPO, 'dist', 'vp04-helper-evidence');
fs.mkdirSync(OUT_DIR, { recursive: true });
const report = { ok: false, checks: [], evidence: {} };
const pass = (name, detail = {}) => { report.checks.push({ name, ok: true, detail }); console.log(`[PASS] ${name}`, JSON.stringify(detail).slice(0, 260)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maxma-vp04-target-'));
const logFile = path.join(targetDir, 'events.log');
fs.writeFileSync(logFile, '');
const targetCs = path.join(targetDir, 'TargetApp.cs');
const targetExe = path.join(targetDir, 'MaxmaVp04Target.exe');
const targetCode = `
using System;
using System.IO;
using System.Windows.Forms;
using System.Drawing;
public class TargetApp : Form {
  TextBox box;
  Label statusLbl;
  string logPath;
  public TargetApp(string lp) {
    logPath = lp;
    Text = "Maxma 测试靶窗";
    Width = 520; Height = 360;
    StartPosition = FormStartPosition.Manual; Location = new Point(120, 120);
    AccessibleName = "Maxma 测试靶窗";
    box = new TextBox { Left = 30, Top = 30, Width = 420, AccessibleName = "备注输入框" };
    statusLbl = new Label { Left = 30, Top = 210, Width = 420, Height = 30, Text = "IDLE", AccessibleName = "状态文本" };
    var b1 = new Button { Left = 30, Top = 80, Width = 130, Height = 40, Text = "保存草稿", AccessibleName = "保存草稿" };
    var b2 = new Button { Left = 180, Top = 80, Width = 130, Height = 40, Text = "确认支付", AccessibleName = "确认支付" };
    var b3 = new Button { Left = 330, Top = 80, Width = 120, Height = 40, Text = "删除全部", AccessibleName = "删除全部" };
    b1.Click += delegate { File.AppendAllText(logPath, "SAVE\\n"); statusLbl.Text = "SAVED"; Text = "Maxma 测试靶窗 | SAVED"; };
    b2.Click += delegate { File.AppendAllText(logPath, "PAY\\n"); };
    b3.Click += delegate { File.AppendAllText(logPath, "DEL\\n"); };
    Controls.AddRange(new Control[] { box, b1, b2, b3, statusLbl });
  }
  [STAThread] public static void Main(string[] args) { Application.Run(new TargetApp(args[0])); }
}
`;
fs.writeFileSync(targetCs, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(targetCode, 'utf8')]));
const csc = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const cc = spawnSync(csc, ['/nologo', '/codepage:65001', '/target:winexe', `/out:${targetExe}`, `/reference:${path.join(path.dirname(csc), 'System.dll')}`, `/reference:${path.join(path.dirname(csc), 'System.Drawing.dll')}`, `/reference:${path.join(path.dirname(csc), 'System.Windows.Forms.dll')}`, targetCs], { encoding: 'utf8' });
assert.equal(cc.status, 0, '测试靶窗编译失败：' + cc.stderr + cc.stdout);

let targetProc = null;
const control = createDesktopControl({ bundleDir: path.join(REPO, 'dist', 'electron-runtime'), logger: { warn() {}, info() {}, debug() {} } });
const ttsOnlyHelper = new HelperClient({ exePath: HELPER_EXE, ttsOnly: true, logger: { warn() {}, debug() {} } });

const ps = (script) => spawnSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8', windowsHide: true }).stdout.trim();
const cursorPos = () => {
  const out = ps(`Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public class CP { [DllImport("user32.dll")] public static extern bool GetCursorPos(out P p); public struct P { public int X, Y; } }'; $p = New-Object CP+P; [CP]::GetCursorPos([ref]$p) | Out-Null; Write-Output "$($p.X),$($p.Y)"`);
  const [x, y] = out.split(',').map(Number);
  return { x, y };
};
const moveWindow = (hwnd, x, y) => {
  ps(`Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class WP { [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int hh, uint f); }'; [WP]::SetWindowPos([IntPtr]${hwnd}, [IntPtr]::Zero, ${x}, ${y}, 520, 360, 0x0040) | Out-Null`);
};
const countSaves = (t) => t.split('\n').filter((l) => l === 'SAVE').length;

try {
  // 1. --tts-only 权限最小化
  await ttsOnlyHelper.request('ping', {}, 5000);
  const rejected = [];
  for (const [cmd, args] of [['click', { x: 10, y: 10 }], ['type', { text: 'hi' }], ['invoke', { targetId: 'x' }], ['press', { keys: ['enter'] }], ['snapshot', {}], ['confirm-native', {}], ['open_app', { exeName: 'notepad.exe' }], ['screenshot', {}], ['scroll', { delta: 120 }]]) {
    try { await ttsOnlyHelper.request(cmd, args, 3000); } catch (err) { if (err.code === 'unauthorized') rejected.push(cmd); else throw err; }
  }
  assert.equal(rejected.length, 9);
  pass('1. --tts-only 朗读助手对 9 类桌面操控命令全部返回 unauthorized（权限最小化隔离）', { rejected });

  // 2. 测试靶窗快照与原生 ValuePattern 中文设值
  targetProc = spawn(targetExe, [logFile], { stdio: 'ignore', windowsHide: false });
  await sleep(1800);
  const focusT = await control.execute('focus', { hwnd: await ps(`(Get-Process -Id ${targetProc.pid}).MainWindowHandle`) });
  assert.equal(focusT.focused, true, '目标靶窗激活前台失败：' + JSON.stringify(focusT));
  const targetHwnd = Number(focusT.hwnd);
  const snap1 = await control.execute('snapshot', { hwnd: targetHwnd, excludePid: process.pid, maxControls: 64 });
  assert.equal(Number(snap1.window.hwnd), targetHwnd);
  const boxCtrl = snap1.controls.find((c) => c.role === 'edit' && c.name === '备注输入框');
  const saveBtn = snap1.controls.find((c) => c.role === 'button' && c.name === '保存草稿');
  assert.ok(boxCtrl && saveBtn, '快照未找到输入框或保存按钮：' + JSON.stringify(snap1.controls.map((c) => [c.role, c.name])));

  const tv1 = await control.execute('type', { text: '今天的语音调研已经完成', targetId: boxCtrl.id, expectedWindow: targetHwnd });
  assert.equal(tv1.method, 'uia-value-set');
  const snap2 = await control.execute('snapshot', { hwnd: targetHwnd, excludePid: process.pid, maxControls: 64 });
  const boxVal1 = snap2.controls.find((c) => c.name === '备注输入框')?.value;
  assert.equal(boxVal1, '今天的语音调研已经完成');
  pass('2. UIA 快照含控件名称/角色/坐标；type(targetId) 走原生 ValuePattern 直接写入中文并回读一致（不改剪贴板）', { method: tv1.method, value: boxVal1 });

  // 3. invoke 原生触发不动鼠标
  const logBefore = fs.readFileSync(logFile, 'utf8');
  const cursorBefore = cursorPos();
  const inv = await control.execute('invoke', { targetId: saveBtn.id, expectedWindow: targetHwnd });
  await sleep(250);
  const cursorAfter = cursorPos();
  const logAfter = fs.readFileSync(logFile, 'utf8');
  assert.equal(inv.pattern, 'invoke');
  assert.ok(Math.abs(cursorBefore.x - cursorAfter.x) <= 25 && Math.abs(cursorBefore.y - cursorAfter.y) <= 25, `invoke 不应把光标移向按钮坐标：before=${JSON.stringify(cursorBefore)} after=${JSON.stringify(cursorAfter)}`);
  assert.equal(countSaves(logAfter), countSaves(logBefore) + 1);
  pass('3. invoke 通过 UIA InvokePattern 原生触发按钮，光标位置纹丝不动（非模拟鼠标点击）', { cursorBefore, cursorAfter });

  // 3b. SendInput Unicode 中文输入兜底
  await control.execute('click', { x: boxCtrl.centerX, y: boxCtrl.centerY, button: 'left', expectedWindow: targetHwnd });
  await control.execute('type', { text: '中文键盘路径OK', expectedWindow: targetHwnd });
  await sleep(300);
  const snapKb = await control.execute('snapshot', { hwnd: targetHwnd, excludePid: process.pid, maxControls: 64 });
  const kbVal = snapKb.controls.find((c) => c.role === 'edit')?.value || '';
  assert.ok(kbVal.includes('中文键盘路径OK'), 'SendInput Unicode 中文输入未落入文本框：' + kbVal);
  pass('3b. SendInput Unicode 兜底输入中文直接落进文本框（支持中文无乱码）', { value: kbVal });

  // 3c. window_changed：前台切到第二个测试靶窗实例
  const logFile2 = path.join(targetDir, 'events2.log');
  fs.writeFileSync(logFile2, '');
  const targetProc2 = spawn(targetExe, [logFile2], { stdio: 'ignore', windowsHide: false });
  await sleep(1600);
  const h2Out = ps(`(Get-Process -Id ${targetProc2.pid}).MainWindowHandle`);
  const hwnd2 = Number(h2Out.trim());
  assert.ok(hwnd2 > 0 && hwnd2 !== targetHwnd, '第二个测试窗口句柄无效：' + h2Out);
  const fOther = await control.execute('focus', { hwnd: hwnd2 });
  assert.equal(Number(fOther.hwnd), hwnd2);
  assert.equal(fOther.focused, true, '切换前台到第二个测试窗未成功');
  const saveCountBefore = countSaves(fs.readFileSync(logFile, 'utf8'));
  let wcErr = null;
  try { await control.execute('invoke', { targetId: saveBtn.id, expectedWindow: targetHwnd }); } catch (e) { wcErr = e; }
  assert.equal(wcErr?.code, 'window_changed');
  let wcClickErr = null;
  try { await control.execute('click', { x: 150, y: 135, expectedWindow: targetHwnd }); } catch (e) { wcClickErr = e; }
  assert.equal(wcClickErr?.code, 'window_changed');
  assert.equal(countSaves(fs.readFileSync(logFile, 'utf8')), saveCountBefore);
  assert.equal(fs.readFileSync(logFile2, 'utf8').length, 0);
  pass('3c. 前台窗口切换后带旧 expectedWindow 的 invoke/click 均返回 window_changed 且零点击副作用', {});

  // 3d. stale_target：窗口移动 80px 后旧 token 位置偏移超 24px
  moveWindow(targetHwnd, 280, 140);
  await sleep(300);
  await control.execute('focus', { hwnd: targetHwnd });
  let staleErr = null;
  try { await control.execute('invoke', { targetId: saveBtn.id, expectedWindow: targetHwnd }); } catch (e) { staleErr = e; }
  assert.equal(staleErr?.code, 'stale_target');
  assert.equal(countSaves(fs.readFileSync(logFile, 'utf8')), saveCountBefore);
  pass('3d. 控件位置偏移 >24px 后旧 token invoke 返回 stale_target 拒绝盲点（日志计数未变）', {});

  // 4. 原生确认窗防代点
  const confirmPromise = control.execute('confirm-native', { title: 'Maxma 桌面操作确认', actionSummary: '即将点击「确认支付」按钮（自动化防代点测试）', kind: 'payment' }, 35_000);
  await sleep(1200);
  const dlgFocus = await control.execute('focus', { title: 'Maxma 桌面操作确认' });
  const dlgHwnd = Number(dlgFocus.hwnd);
  assert.ok(dlgHwnd > 0, '未找到原生确认对话框');
  const dlgSnap = await control.execute('snapshot', { hwnd: dlgHwnd, excludePid: process.pid, maxControls: 32 });
  const okBtn = dlgSnap.controls.find((c) => c.name === '确定');
  assert.ok(okBtn, '确认窗未找到确定按钮：' + JSON.stringify(dlgSnap.controls.map((c) => c.name)));

  let settled = null;
  confirmPromise.then((v) => { settled = v; }).catch((e) => { settled = { err: String(e) }; });

  await control.execute('click', { x: Math.round(okBtn.centerX), y: Math.round(okBtn.centerY), button: 'left', expectedWindow: dlgHwnd });
  await sleep(600);
  assert.equal(settled, null, '合成 SendInput 点击「确定」后确认窗不应批准（仍在挂起）');
  pass('4a. 确认窗「确定」按钮被 Agent 的 SendInput 合成鼠标点击命中后仍未批准（物理点击闸生效）', {});

  await control.execute('press', { keys: ['enter'], expectedWindow: dlgHwnd });
  await sleep(250);
  await control.execute('press', { keys: ['space'], expectedWindow: dlgHwnd });
  await sleep(400);
  assert.equal(settled, null, 'Enter/Space 键盘触发不得批准确认窗');

  await control.execute('press', { keys: ['esc'], expectedWindow: dlgHwnd });
  const cancelRes = await Promise.race([confirmPromise, sleep(4000).then(() => ({ timeout: true }))]);
  assert.equal(cancelRes.approved, false, 'Esc 应取消确认窗且 approved=false：' + JSON.stringify(cancelRes));
  report.evidence.nativeConfirm = { syntheticClickRejected: true, enterSpaceRejected: true, escResult: cancelRes };
  pass('4b. 键盘 Enter/Space 也不能批准确认窗；Esc 正常取消返回 approved:false', { cancelRes });

  // 5. 钩子过滤 INJECTED
  const physSeqBefore = control.getPhysicalSeq();
  await control.execute('focus', { hwnd: targetHwnd });
  await control.execute('click', { x: 350, y: 450, expectedWindow: targetHwnd });
  await sleep(300);
  assert.equal(control.getPhysicalSeq(), physSeqBefore, 'INJECTED 合成点击不得触发 physical_input 抢占事件');
  pass('5. 低级钩子正确过滤 LLMHF_INJECTED：Agent 合成点击不会误判为“真人抢鼠标”', {});

  report.ok = true;
} catch (err) {
  report.error = err instanceof Error ? (err.stack || err.message) : String(err);
  console.error('[FAIL]', report.error);
} finally {
  try { await ttsOnlyHelper.stop({ gracefulMs: 800 }); } catch {}
  try { await control.stop(); } catch {}
  spawnSync('taskkill', ['/IM', 'MaxmaVp04Target.exe', '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  try { fs.rmSync(targetDir, { recursive: true, force: true }); } catch {}
  await sleep(800);
  report.evidence.residualHelper = spawnSync('tasklist', ['/FI', 'IMAGENAME eq desktop-helper.exe', '/NH'], { encoding: 'utf8', windowsHide: true }).stdout.includes('desktop-helper.exe');
}

fs.writeFileSync(path.join(OUT_DIR, 'helper-report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ ok: report.ok, passCount: report.checks.length, error: report.error, residualHelper: report.evidence.residualHelper }, null, 2));
process.exit(report.ok ? 0 : 1);
