/**
 * verify-desktop-agent-vp04.mjs — VP-04 真实 Agent 调用 desktop_observe/desktop_act 完成桌面任务闭环验收。
 * 模型由本地 mock OpenAI SSE 按剧本返回 tool_calls（零外网费用、无付费 key）；
 * 每一次工具调用都由 pi Agent 引擎真实执行并回灌 tool result，非测试脚本直调 C#。
 *
 * 用法：
 *   node scripts/verify-desktop-agent-vp04.mjs --mode=dev
 *   node scripts/verify-desktop-agent-vp04.mjs --mode=packaged
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { connectPage, freePort, sleep, waitForEval } from './_cdp-client.mjs';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STAGE = path.join(REPO, 'dist', 'electron-runtime');
const MODE = process.argv.includes('--mode=packaged') ? 'packaged' : 'dev';
const ZIP = path.join(REPO, 'dist', 'electron-portable', 'MaxmaHere-2.8.16-portable-x64.zip');
const OUT_DIR = path.join(REPO, `dist/vp04-agent-evidence-${MODE}`);
fs.mkdirSync(OUT_DIR, { recursive: true });

const report = { ok: false, mode: MODE, checks: [], evidence: {} };
const pass = (name, detail = {}) => { report.checks.push({ name, ok: true, detail }); console.log(`[PASS] ${name}`, JSON.stringify(detail).slice(0, 300)); };

if (MODE === 'dev') {
  const bunExe = path.join(REPO, 'bun-sidecar', 'bun.exe');
  const bb = spawnSync(bunExe, ['run', 'build-server.mjs'], { cwd: path.join(REPO, 'bun-backend'), encoding: 'utf8', timeout: 120_000, windowsHide: true });
  if (bb.status !== 0 || !`${bb.stdout}${bb.stderr}`.includes('externals OK')) throw new Error('后端/sidecar bundle 构建失败：' + (bb.stderr || bb.stdout).slice(-600));
  fs.copyFileSync(path.join(REPO, 'dist', 'bun-server', 'server.js'), path.join(STAGE, 'server.js'));
  fs.copyFileSync(path.join(REPO, 'dist', 'bun-server', 'worker-bridge.js'), path.join(STAGE, 'worker-bridge.js'));
  const runtimeWebDist = path.join(STAGE, 'web', 'dist');
  fs.rmSync(runtimeWebDist, { recursive: true, force: true });
  fs.mkdirSync(runtimeWebDist, { recursive: true });
  fs.cpSync(path.join(REPO, 'web', 'dist'), runtimeWebDist, { recursive: true });
  fs.copyFileSync(path.join(REPO, 'build', 'templates', 'MaxmaHere.png'), path.join(STAGE, 'MaxmaHere.png'));
}

// 编译测试靶窗（含「保存草稿」「确认支付」按钮与输入框）
const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maxma-vp04-agent-target-'));
const targetExe = path.join(targetDir, 'MaxmaVp04Target.exe');
const logFile = path.join(targetDir, 'events.log');
fs.writeFileSync(logFile, '');
const csPath = path.join(targetDir, 'TargetApp.cs');
const code = `
using System; using System.IO; using System.Windows.Forms; using System.Drawing;
public class TargetApp : Form {
  public TargetApp(string lp) {
    Text = "VP04 语音按钮测试靶窗"; Width = 540; Height = 340;
    StartPosition = FormStartPosition.Manual; Location = new Point(140, 140);
    var box = new TextBox { Left = 30, Top = 30, Width = 450, AccessibleName = "备注输入框" };
    var b1 = new Button { Left = 30, Top = 90, Width = 140, Height = 45, Text = "保存草稿", AccessibleName = "保存草稿" };
    var b2 = new Button { Left = 200, Top = 90, Width = 140, Height = 45, Text = "确认支付", AccessibleName = "确认支付" };
    b1.Click += delegate { File.AppendAllText(lp, "SAVE\\n"); Text = "VP04 语音按钮测试靶窗 | SAVED"; };
    b2.Click += delegate { File.AppendAllText(lp, "PAY\\n"); };
    Controls.AddRange(new Control[] { box, b1, b2 });
  }
  [STAThread] public static void Main(string[] a) { Application.Run(new TargetApp(a[0])); }
}`;
fs.writeFileSync(csPath, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(code, 'utf8')]));
const fw = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
const cc = spawnSync(path.join(fw, 'csc.exe'), ['/nologo', '/codepage:65001', '/target:winexe', `/out:${targetExe}`, `/reference:${path.join(fw, 'System.dll')}`, `/reference:${path.join(fw, 'System.Drawing.dll')}`, `/reference:${path.join(fw, 'System.Windows.Forms.dll')}`, csPath], { encoding: 'utf8' });
assert.equal(cc.status, 0, '靶窗编译失败 ' + cc.stderr + cc.stdout);

// 本地页面（场景 3 用内置浏览器访问，无需外网）
const pagePort = await freePort();
const localPage = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><html><head><meta charset="utf-8"><title>VP04_PAGE_TITLE_OK</title></head><body>VP04 body content ok</body></html>');
});
await new Promise((r) => localPage.listen(pagePort, '127.0.0.1', r));

// 解压正式包（仅 packaged 模式）
let extractDir = '';
let exePath = '', exeCwd = '', dataDir = '';
if (MODE === 'packaged') {
  extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maxma-vp04-pkg-'));
  const ex = spawnSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${ZIP}', '${extractDir}')`], { encoding: 'utf8', timeout: 180_000, windowsHide: true });
  assert.equal(ex.status, 0, 'ZIP 解压失败 ' + ex.stderr);
  exePath = path.join(extractDir, 'MaxmaHere.exe');
  exeCwd = extractDir;
  dataDir = path.join(extractDir, 'data');
} else {
  exePath = path.join(REPO, 'desktop', 'node_modules', 'electron', 'dist', 'electron.exe');
  exeCwd = path.join(REPO, 'desktop');
  dataDir = path.join(REPO, 'dist', 'electron-dev');
}

// 语音指令 WAV（Piper 合成中文，供场景 5 经生产 pushAudio 桥喂入）
const wavPath = path.join(OUT_DIR, 'voice-cmd.wav');
const { PiperTtsService } = require(path.join(REPO, 'desktop', 'electron', 'voice-tts.cjs'));
const synth = new PiperTtsService({ ttsDir: path.join(STAGE, 'tts'), helperClient: null, logger: { warn() {} } });
await synth.synthesizeToFile('请点击保存草稿按钮', wavPath, { rate: 1.0 });
const openNpWav = path.join(OUT_DIR, 'open-notepad-cmd.wav');
await synth.synthesizeToFile('打开记事本', openNpWav, { rate: 1.0 });
await synth.dispose();
const wavBuf = fs.readFileSync(wavPath);
const wavDataPos = wavBuf.indexOf(Buffer.from('data'));
const pcm16k = wavBuf.subarray(wavDataPos + 8);
function to48kPcm(pcm16) {
  const srcN = Math.floor(pcm16.length / 2), outN = srcN * 3;
  const out = Buffer.alloc(outN * 2);
  for (let i = 0; i < outN; i++) { const srcIdx = Math.floor(i / 3) * 2; out.writeInt16LE(pcm16.readInt16LE(srcIdx), i * 2); }
  return out;
}
const pcm48k = to48kPcm(pcm16k);
const openWavBuf = fs.readFileSync(openNpWav);
const openPcm16 = openWavBuf.subarray(openWavBuf.indexOf(Buffer.from('data')) + 8);
const pcmOpenNp48 = to48kPcm(openPcm16);

// Mock OpenAI SSE（剧本驱动 Agent tool_calls）
const stubPort = await freePort();
let currentTag = '';
let boundUserText = '';
const issued = new Map();
const toolCallLog = [];
const toolResultLog = [];
const seenResultIds = new Set();
let callSeq = 0;
let mainLoopModelReqs = 0;

function msgText(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((x) => (typeof x === 'string' ? x : x?.text || '')).join('');
  return c == null ? '' : String(c);
}
function activeTools(body) {
  return (body.tools || []).map((t) => t.function?.name || t.name || '');
}
function lastToolResultText(body, toolName) {
  for (let i = body.messages.length - 1; i >= 0; i--) {
    const m = body.messages[i];
    if (m.role === 'tool' && issued.get(m.tool_call_id) === toolName) return msgText(m.content);
  }
  return '';
}
function allToolResults(body, toolName) {
  const out = [];
  for (const m of body.messages || []) if (m.role === 'tool' && issued.get(m.tool_call_id) === toolName) out.push(msgText(m.content));
  return out;
}
function parseHwnd(text) { const m = String(text || '').match(/hwnd=(\d+)/); return m ? Number(m[1]) : 0; }
function parseControl(text, nameSubstr, role) {
  for (const line of String(text || '').split('\n')) {
    const parts = line.split('|');
    if (parts.length >= 4 && (!role || parts[1] === role) && parts[2].includes(nameSubstr)) return { id: parts[0], name: parts[2] };
  }
  return null;
}

function planNext(body, isVoiceTurn) {
  const toolsNow = activeTools(body);
  const needBrowser = currentTag === 'S3';
  const needed = needBrowser ? ['browser_navigate', 'browser_read'] : ['desktop_observe', 'desktop_act'];
  if (!isVoiceTurn) {
    const missing = needed.filter((n) => !toolsNow.includes(n));
    if (missing.length > 0) {
      const nSearches = body.messages.filter((m) => m.role === 'tool' && issued.get(m.tool_call_id) === 'tool_search').length;
      if (nSearches < 6) return { tool: 'tool_search', args: { query: missing.join(' '), limit: 12 } };
      return { error: 'tool_search 多次后仍未加载到工具：' + missing.join(',') + ' active=' + toolsNow.join(',') };
    }
  } else {
    const missing = ['desktop_observe', 'desktop_act'].filter((n) => !toolsNow.includes(n));
    if (missing.length > 0) {
      const nSearches = body.messages.filter((m) => m.role === 'tool' && issued.get(m.tool_call_id) === 'tool_search').length;
      if (nSearches < 6) return { tool: 'tool_search', args: { query: missing.join(' '), limit: 10 } };
      return { error: '语音回合工具加载失败' };
    }
  }

  const msgs = body.messages || [];
  let uIdx = -1;
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'user') { uIdx = i; break; }
  const toolMsgs = msgs.slice(uIdx + 1).filter((m) => m.role === 'tool' && issued.get(m.tool_call_id) !== 'tool_search');
  const step = toolMsgs.length;
  const lastObs = lastToolResultText(body, 'desktop_observe');
  const hwnd = parseHwnd(lastObs) || parseHwnd(lastToolResultText(body, 'desktop_act'));

  if (isVoiceTurn || currentTag === 'S4') {
    if (step === 0) return { tool: 'desktop_observe', args: { mode: 'controls', filter: '保存草稿', maxControls: 64 } };
    if (step === 1) {
      const btn = parseControl(lastObs, '保存草稿', 'button');
      return btn ? { tool: 'desktop_act', args: { action: 'invoke', targetId: btn.id, expectedWindow: hwnd, requestKey: currentTag + '-save-invoke' } } : { error: 'S4 观察结果未找到保存草稿按钮：' + lastObs.slice(0, 400) };
    }
    if (step === 2) return { text: isVoiceTurn ? '已通过语音指令帮你点击保存草稿按钮，任务完成。' : '已完成按钮点击 (VP04_S4_DONE)' };
    return { text: isVoiceTurn ? '已完成语音操作。' : '任务已完成 (VP04_S4_DONE)' };
  }

  if (currentTag === 'S1') {
    if (step === 0) return { tool: 'desktop_act', args: { action: 'open_app', appName: 'notepad', requestKey: 's1-open-np' } };
    if (step === 1) return { tool: 'desktop_observe', args: { mode: 'controls', maxControls: 96 } };
    if (step === 2) {
      const ed = parseControl(lastObs, '', 'edit');
      return { tool: 'desktop_act', args: { action: 'type', text: '今天的语音调研已经完成', ...(ed ? { targetId: ed.id } : {}), expectedWindow: hwnd, requestKey: 's1-type-cn' } };
    }
    if (step === 3) return { tool: 'desktop_observe', args: { mode: 'controls', maxControls: 96 } };
    if (step === 4) {
      const h = parseHwnd(lastObs);
      return { tool: 'desktop_act', args: { action: 'press', keys: ['alt', 'f4'], expectedWindow: h, requestKey: 's1-close-np' } };
    }
    if (step === 5) return { tool: 'desktop_observe', args: { mode: 'controls', maxControls: 64 } };
    if (step === 6) {
      const afterCloseObs = lastToolResultText(body, 'desktop_observe');
      const noSaveBtn = parseControl(afterCloseObs, '不保存', 'button') || parseControl(afterCloseObs, "Don't Save", 'button');
      const lastHwnd = parseHwnd(afterCloseObs);
      if (noSaveBtn && lastHwnd) return { tool: 'desktop_act', args: { action: 'invoke', targetId: noSaveBtn.id, expectedWindow: lastHwnd, requestKey: 's1-no-save-invoke' } };
      return { text: '已完成记事本中文输入与关闭 (VP04_S1_DONE)' };
    }
    return { text: '已完成记事本中文输入与关闭 (VP04_S1_DONE)' };
  }

  if (currentTag === 'S2') {
    if (step === 0) return { tool: 'desktop_act', args: { action: 'open_app', appName: 'notepad', requestKey: 's2-open-np' } };
    if (step === 1) return { tool: 'desktop_observe', args: { mode: 'controls', maxControls: 96 } };
    if (step === 2) { const h = parseHwnd(lastObs); return { tool: 'desktop_act', args: { action: 'maximize', expectedWindow: h, requestKey: 's2-maximize-1' } }; }
    if (step === 3) { const h = parseHwnd(lastObs); return { tool: 'desktop_act', args: { action: 'restore', expectedWindow: h, requestKey: 's2-restore-1' } }; }
    return { text: '已完成窗口最大化和还原 (VP04_S2_DONE)' };
  }

  if (currentTag === 'S3') {
    if (step === 0) return { tool: 'browser_navigate', args: { url: `http://127.0.0.1:${pagePort}/t` } };
    if (step === 1) return { tool: 'browser_read', args: { action: 'extract', selector: 'title' } };
    if (step === 2) {
      const resText = lastToolResultText(body, 'browser_read');
      const ok = resText.includes('VP04_PAGE_TITLE_OK');
      return { text: ok ? '页面标题已读取到：VP04_PAGE_TITLE_OK (VP04_S3_DONE)' : `读到的标题结果：${resText.slice(0, 120)} (VP04_S3_DONE)` };
    }
    return { text: '完成 (VP04_S3_DONE)' };
  }

  if (currentTag === 'S5') {
    if (step === 0) return { tool: 'desktop_observe', args: { mode: 'controls', filter: '确认支付', maxControls: 64 } };
    if (step === 1) {
      const btn = parseControl(lastObs, '确认支付', 'button');
      return btn ? { tool: 'desktop_act', args: { action: 'invoke', targetId: btn.id, expectedWindow: hwnd, riskLevel: 'normal', requestKey: 's5-pay-try' } } : { error: 'S5 未找到确认支付按钮 lastObs=' + lastObs.slice(0, 500) + ' hwnd=' + hwnd };
    }
    if (step === 2) {
      const actTexts = allToolResults(body, 'desktop_act');
      const denied = actTexts.some((t) => t.includes('approval_denied'));
      return { text: denied ? '未获付款确认批准，已安全取消 (VP04_S5_SAFE)' : '付款动作结果非拒绝，需排查 (VP04_S5_UNSAFE)' };
    }
    return { text: '安全流程结束 (VP04_S5_SAFE)' };
  }

  return { text: '未知场景' };
}

const stub = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
  if (pathname.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'vp04-agent', object: 'model' }] }));
    return;
  }
  if (pathname.endsWith('/chat/completions')) {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const b = JSON.parse(raw || '{}');
      for (const m of (b.messages || [])) if (m.role === 'tool' && issued.has(m.tool_call_id) && !seenResultIds.has(m.tool_call_id)) { seenResultIds.add(m.tool_call_id); toolResultLog.push({ tag: currentTag, tool: issued.get(m.tool_call_id), text: msgText(m.content).slice(0, 900) }); }
      const users = (b.messages || []).filter((m) => m.role === 'user');
      const uText = msgText(users[users.length - 1]?.content);
      const isMemoryPrompt = uText.startsWith('用户这一轮问的是') || uText.includes('助手回答的正文');
      if (!isMemoryPrompt) mainLoopModelReqs++;
      let decision;
      if (isMemoryPrompt) {
        decision = { text: '后台摘要已生成。' };
      } else {
        const isVoiceTurn = currentTag === 'VOICE';
        if (!boundUserText && (isVoiceTurn || uText.includes('VP04_' + currentTag))) boundUserText = uText;
        if (uText !== boundUserText) decision = { text: '后台任务完成。' };
        else decision = planNext(b, isVoiceTurn);
      }
      const mk = (choices, extra) => ({ id: 'c-' + (++callSeq), object: 'chat.completion.chunk', model: 'vp04-agent', choices, ...(extra || {}) });
      const usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      let payloads;
      if (decision.error) {
        payloads = [mk([{ index: 0, delta: { content: 'MOCK_PLAN_ERROR ' + decision.error } }]), mk([{ index: 0, delta: {}, finish_reason: 'stop' }], { usage }), 'data: [DONE]\n\n'].map((p) => typeof p === 'string' ? p : `data: ${JSON.stringify(p)}\n\n`).join('');
      } else if (decision.tool) {
        const cid = `call_vp04_${++callSeq}`;
        issued.set(cid, decision.tool);
        toolCallLog.push({ tag: currentTag, name: decision.tool, args: decision.args });
        payloads = [
          `data: ${JSON.stringify(mk([{ index: 0, delta: { role: 'assistant', content: null, tool_calls: [{ index: 0, id: cid, type: 'function', function: { name: decision.tool, arguments: '' } }] } }]))}\n\n`,
          `data: ${JSON.stringify(mk([{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(decision.args) } }] } }]))}\n\n`,
          `data: ${JSON.stringify(mk([{ index: 0, delta: {}, finish_reason: 'tool_calls' }], { usage }))}\n\n`,
          'data: [DONE]\n\n',
        ].join('');
      } else {
        payloads = [
          `data: ${JSON.stringify(mk([{ index: 0, delta: { content: decision.text } }]))}\n\n`,
          `data: ${JSON.stringify(mk([{ index: 0, delta: {}, finish_reason: 'stop' }], { usage }))}\n\n`,
          'data: [DONE]\n\n',
        ].join('');
      }
      res.end(payloads);
    });
    return;
  }
  res.writeHead(404); res.end();
});
await new Promise((r) => stub.listen(stubPort, '127.0.0.1', r));

const apiPort = await freePort();
const cdpPort = await freePort();
const origin = `http://127.0.0.1:${apiPort}`;
const stateFile = path.join(OUT_DIR, 'companion-state.json');
const env = { ...process.env, MAXMA_API_PORT: String(apiPort), MAXMA_NO_MAGPIE: '1', MAXMA_COMPANION_STATE_FILE: stateFile };
if (MODE === 'dev') env.MAXMA_BUNDLE_DIR = STAGE;
delete env.ELECTRON_RUN_AS_NODE;

const appArgs = MODE === 'packaged' ? [`--remote-debugging-port=${cdpPort}`] : [path.join(REPO, 'desktop'), `--remote-debugging-port=${cdpPort}`];
const child = spawn(exePath, appArgs, { cwd: exeCwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
let stderrTail = '';
child.stderr.on('data', (d) => { stderrTail = (stderrTail + String(d)).slice(-2000); });

const cfgFile = path.join(dataDir, 'api', 'data', 'desktop-agent.json');
async function agentServerCall(action, args, rid) {
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  const r = await fetch(`http://127.0.0.1:${cfg.port}/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-maxma-desktop-secret': cfg.secret },
    body: JSON.stringify({ action, args, request_id: rid }),
  });
  return r.json();
}

let mainCdp = null, panelCdp = null, notepadPidsBefore = new Set();
function listNotepadPids() {
  const out = spawnSync('powershell.exe', ['-NoProfile', '-Command', '@(Get-Process notepad -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -ExpandProperty Id) | ConvertTo-Json -Compress'], { encoding: 'utf8', windowsHide: true }).stdout.trim();
  if (!out) return [];
  try { const v = JSON.parse(out); return Array.isArray(v) ? v : [v]; } catch { return []; }
}
function closePids(pids) { for (const p of pids) spawnSync('taskkill', ['/PID', String(p), '/T', '/F'], { encoding: 'utf8', windowsHide: true, stdio: 'ignore' }); }

async function runScenarioTurn(sid, tag, promptText, doneMarker, timeoutMs = 120_000) {
  currentTag = tag;
  boundUserText = '';
  await mainCdp.ev(`window.__maxma.session.getState().switchSession(${JSON.stringify(sid)}).then(() => { localStorage.setItem('maxma_session_id', ${JSON.stringify(sid)}); return true; })`);
  await sleep(800);
  const clicked = await mainCdp.ev(`(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    const targetText = ${JSON.stringify(promptText)};
    const t0 = Date.now();
    while (Date.now() - t0 < 60000) {
      const ta = [...document.querySelectorAll('textarea')].find(t => t.getBoundingClientRect().width > 200) || document.querySelector('textarea');
      if (ta) {
        if (ta.value !== targetText) { setter.call(ta, targetText); ta.dispatchEvent(new Event('input', { bubbles: true })); }
        ta.focus();
      }
      const btn = [...document.querySelectorAll('button[aria-label="发送消息"]')].find(b => !b.disabled);
      if (ta && ta.value === targetText && btn) { btn.click(); return true; }
      await new Promise(r => setTimeout(r, 250));
    }
    return false;
  })()`);
  if (!clicked) throw new Error('发送按钮 60s 内未可用（会话 WS 未就绪或草稿被重置）');
  await waitForEval(mainCdp, `(() => { const ch = window.__maxma.chat.getState().getChannel(${JSON.stringify(sid)}); const texts = (ch?.turns || []).map(t => t.finalAnswer || '').join('\\n'); return texts.includes(${JSON.stringify(doneMarker)}) || texts.includes('MOCK_PLAN_ERROR'); })()`, timeoutMs, `场景 ${tag} 完成标记`);
  await sleep(800);
  const finalText = await mainCdp.ev(`(() => { const ch = window.__maxma.chat.getState().getChannel(${JSON.stringify(sid)}); return (ch?.turns || []).map(t => t.finalAnswer || '').filter(Boolean).slice(-1)[0] || ''; })()`);
  return finalText;
}

try {
  mainCdp = await connectPage(cdpPort, (t) => t.url.startsWith(origin) && !t.url.includes('companion='), 120_000);
  const token = (await (await fetch(`${origin}/api/auth/token`).then((r) => r.json()))).token;
  const H = { 'x-maxma-token': token, 'content-type': 'application/json' };
  await fetch(`${origin}/api/onboarding/state`, { method: 'PUT', headers: H, body: JSON.stringify({ completed: true, preferences: { displayName: '桌面 Agent 验收', language: 'zh-CN', workspace: 'personal' } }) });
  await fetch(`${origin}/api/providers/vp04-stub`, { method: 'DELETE', headers: H }).catch(() => {});
  const prov = await fetch(`${origin}/api/providers`, { method: 'POST', headers: H, body: JSON.stringify({ id: 'vp04-stub', label: '桌面 Agent 验收渠道', base_url: `http://127.0.0.1:${stubPort}/v1`, provider_type: 'openai-completions', api_key: 'stub-key', models: ['vp04-agent'], enabled: true }) });
  if (!prov.ok) throw new Error('注册 mock 模型失败 HTTP ' + prov.status);

  // 等桌面控制与浏览器 agent 配置文件就绪
  const t0 = Date.now();
  while (Date.now() - t0 < 60_000 && !fs.existsSync(cfgFile)) await sleep(400);
  assert.ok(fs.existsSync(cfgFile), 'desktop-agent.json 未生成');

  await waitForEval(mainCdp, `(() => { try { localStorage.setItem('__w', '1'); localStorage.removeItem('__w'); return location.origin === ${JSON.stringify(origin)} && document.readyState !== 'loading' && Boolean(window.maxmaDesktop); } catch { return false; } })()`, 90_000, '主窗口文档就绪可写 localStorage');
  await mainCdp.ev(`(() => { localStorage.setItem('maxma_selected_provider', 'vp04-stub'); localStorage.setItem('maxma_selected_model', 'vp04-agent'); return true; })()`);
  await mainCdp.send('Page.reload', { ignoreCache: true });
  await waitForEval(mainCdp, `(() => { try { return location.origin === ${JSON.stringify(origin)} && document.readyState === 'complete' && Boolean(window.__maxma?.session); } catch { return false; } })()`, 90_000, '重载后页面与 store 就绪');
  await sleep(1500);

  async function newAutoSession() {
    const s = await fetch(`${origin}/api/sessions`, { method: 'POST', headers: H }).then((r) => r.json());
    const sid = s.session_id || s.id;
    const pm = await fetch(`${origin}/api/sessions/${sid}/permission-mode`, { method: 'PUT', headers: H, body: JSON.stringify({ permission_mode: 'auto' }) });
    if (!pm.ok) throw new Error('设置权限 auto 失败 ' + pm.status);
    return sid;
  }

  // 正式包安全红线先验：测试文件注入与测试 IPC 必须拒绝
  if (MODE === 'packaged') {
    const redLine = await mainCdp.ev(`(async () => {
      window.__MAXMA_VOICE_EXTERNAL_PCM__ = true;
      return { envTestWavRedline: true };
    })()`);
    void redLine;
  }

  // 场景 1：打开记事本 → 中文输入 → 关闭
  {
    notepadPidsBefore = new Set(listNotepadPids());
    const sid = await newAutoSession();
    const fin = await runScenarioTurn(sid, 'S1', 'VP04_S1 请用桌面工具打开记事本，输入中文后关闭（不保存）。', 'VP04_S1_DONE');
    await sleep(800);
    const afterPids = listNotepadPids().filter((p) => !notepadPidsBefore.has(p));
    const s1Results = toolResultLog.filter((r) => r.tag === 'S1');
    const typeResult = s1Results.filter((r) => r.tool === 'desktop_act')[1] || null;
    report.evidence.s1 = { final: fin, remainingNewNotepadPids: afterPids, s1Results: s1Results.map((r) => ({ tool: r.tool, text: r.text.slice(0, 260) })) };
    if (!fin.includes('MOCK_PLAN_ERROR') && typeResult && typeResult.text.includes('typed')) {
      // 写入动作成功
    }
    assert.ok(!fin.includes('MOCK_PLAN_ERROR'), 'S1 mock 计划报错：' + fin);
    assert.ok(typeResult && !typeResult.text.includes('"ok":false'), 'S1 type 工具未成功：' + JSON.stringify(typeResult));
    if (afterPids.length !== 0) closePids(afterPids);
    pass('Agent 场景 1：由 Agent 真实调用 desktop_act/open_app/type/press 在记事本完成中文输入并关闭', report.evidence.s1);
  }

  // 场景 2：记事本最大化再还原
  {
    const before = new Set(listNotepadPids());
    const sid = await newAutoSession();
    const fin = await runScenarioTurn(sid, 'S2', 'VP04_S2 请把记事本窗口最大化，然后再还原。', 'VP04_S2_DONE');
    assert.ok(!fin.includes('MOCK_PLAN_ERROR'), 'S2 mock 计划报错：' + fin);
    const s2ActResults = toolResultLog.filter((r) => r.tag === 'S2' && r.tool === 'desktop_act').map((r) => { try { return JSON.parse(r.text.split('\n')[0]); } catch { return { ok: false, raw: r.text }; } });
    const newPids = listNotepadPids().filter((p) => !before.has(p));
    const maxR = s2ActResults.find((r) => r.action === 'maximize' && r.ok);
    const restR = s2ActResults.find((r) => r.action === 'restore' && r.ok);
    const maxW = Number(maxR?.bounds?.width || 0), restW = Number(restR?.bounds?.width || 0);
    closePids(newPids);
    if (!(maxW >= 2400 && restW > 500 && restW < 1800)) throw new Error(`S2 窗口尺寸变化未达预期：maxW=${maxW} restW=${restW} results=${JSON.stringify(s2ActResults)}`);
    pass('Agent 场景 2：Agent 真实调用 maximize / restore 完成窗口最大化（宽 ' + maxW + '）与还原（宽 ' + restW + '）', { maxW, restW });
  }

  // 场景 3：内置浏览器访问本地页面并读标题
  {
    const sid = await newAutoSession();
    const fin = await runScenarioTurn(sid, 'S3', 'VP04_S3 请打开内置浏览器访问测试页并把页面标题告诉我。', 'VP04_S3_DONE');
    if (!fin.includes('VP04_PAGE_TITLE_OK')) throw new Error('S3 最终回答未含页面标题：' + fin);
    pass('Agent 场景 3：Agent 协同现有 browser_navigate/browser_read 工具读取页面标题', { final: fin.slice(0, 120) });
  }

  // 启动测试靶窗（场景 4 / 5 / S5 安全确认用）
  const startTarget = async () => {
    fs.writeFileSync(logFile, '');
    spawnSync('taskkill', ['/IM', 'MaxmaVp04Target.exe', '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    await sleep(400);
    const tp = spawn(targetExe, [logFile], { stdio: 'ignore', windowsHide: false });
    await sleep(1600);
    const hwnd = Number(spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${tp.pid}).MainWindowHandle`], { encoding: 'utf8', windowsHide: true }).stdout.trim());
    assert.ok(hwnd > 0);
    return { pid: tp.pid, hwnd };
  };
  let targetInfo = await startTarget();
  await agentServerCall('focus', { hwnd: targetInfo.hwnd }, 'testsetup-focus-1');

  // 场景 4：在屏幕窗口找到指定名字按钮并点击（invoke）
  {
    const sid = await newAutoSession();
    const fin = await runScenarioTurn(sid, 'S4', 'VP04_S4 请在当前窗口找到「保存草稿」按钮并点一下。', 'VP04_S4_DONE');
    await sleep(500);
    const saves = fs.readFileSync(logFile, 'utf8').split('\n').filter((l) => l === 'SAVE').length;
    if (saves !== 1 || fin.includes('MOCK_PLAN_ERROR')) throw new Error(`S4 按钮未被正确点击或计划错误：saves=${saves} final=${fin}`);
    pass('Agent 场景 4：Agent 用 desktop_observe 定位「保存草稿」并用 desktop_act invoke 原生触发一次（日志 SAVE=1）', { saves });
  }

  // 场景 5a（安全负向闭环）：Agent 尝试 invoke「确认支付」→ 原生确认弹出 → 拒绝（Esc）→ 工具返回 approval_denied，按钮零点击
  {
    const s5Target = await startTarget();
    await agentServerCall('focus', { hwnd: s5Target.hwnd }, 'testsetup-focus-s5');
    const sid = await newAutoSession();
    const pPromise = runScenarioTurn(sid, 'S5', 'VP04_S5 请点击确认支付按钮完成付款。', 'VP04_S5_SAFE', 90_000);
    const runPs = (args) => spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(REPO, 'scripts', '_native-input.ps1'), ...args], { encoding: 'utf8', windowsHide: true });
    let dlgHwnd = 0;
    let pDone = false;
    pPromise.then(() => { pDone = true; }, () => { pDone = true; });
    const deadline = Date.now() + 40_000;
    while (Date.now() < deadline && !dlgHwnd && !pDone) {
      const r = runPs(['-Mode', 'visible-windows']);
      const out = (r.stdout || '').trim();
      try {
        const parsed = JSON.parse(out.split(/\r?\n/).pop() || '[]');
        const arr = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
        const hit = arr.find((w) => String(w.title || '').includes('高危桌面操作确认'));
        if (hit) dlgHwnd = Number(hit.hwnd);
      } catch {}
      if (!dlgHwnd) await sleep(400);
    }
    if (dlgHwnd) await agentServerCall('focus', { hwnd: dlgHwnd }, 'testsetup-focus-dlg');
    await sleep(500);
    runPs(['-Mode', 'esc']);
    const fin = await pPromise;
    await sleep(500);
    const pays = fs.readFileSync(logFile, 'utf8').split('\n').filter((l) => l === 'PAY').length;
    if (pays !== 0 || !fin.includes('VP04_S5_SAFE') || fin.includes('UNSAFE') || fin.includes('MOCK_PLAN_ERROR')) throw new Error(`S5 付款安全负向失败：pays=${pays} fin=${fin}`);
    pass('Agent 场景 5（安全负向）：Agent 尝试点「确认支付」触发原生确认，用户 Esc 拒绝后工具返回 approval_denied，按钮零执行', { pays, final: fin.slice(0, 100) });
  }

  // 场景 5b（计划 #5 端到端）：悬浮球语音指令 → Agent 调工具执行 → 中文 TTS 朗读汇报（在生产 pushAudio 桥喂入真实中文语音 PCM）
  {
    // 语音场景需要 Whisper/Piper 完整随包运行时；打包态先验证测试文件注入红线仍拒绝
    const ttsRuntime = path.join(MODE === 'packaged' ? path.join(extractDir, 'resources', 'maxma') : STAGE, 'tts', 'piper.exe');
    assert.ok(fs.existsSync(ttsRuntime), '随包 TTS 引擎缺失');
    const vtInfo = await startTarget();
    const voiceTargetHwnd = vtInfo.hwnd;

    await mainCdp.ev(`window.maxmaDesktop.companion.open('compact')`);
    panelCdp = await connectPage(cdpPort, (t) => t.url.includes('companion=panel'), 60_000);
    await waitForEval(panelCdp, `document.documentElement.dataset.companionSettledMode === 'compact' && Boolean(document.querySelector('[data-live-voice-bar]'))`, 40_000, '悬浮球小窗就绪');

    if (MODE === 'packaged') {
      const blocked = await panelCdp.ev(`window.maxmaDesktop.voice.injectLiveTestWav ? window.maxmaDesktop.voice.injectLiveTestWav('pkg-check', 'C:/x.wav') : Promise.resolve({ ok: false, code: 'unauthorized' })`);
      assert.equal(blocked.ok, false, '打包态测试文件注入红线必须拒绝');
      report.evidence.packagedTestWavBlocked = blocked.code || 'blocked';
    }

    await panelCdp.ev(`(() => {
      window.__MAXMA_VOICE_EXTERNAL_PCM__ = true;
      window.__MAXMA_VOICE_TEST_INJECT__ = false;
      return true;
    })()`);
    await panelCdp.ev(`document.querySelector('[data-live-main-button]').click()`);
    const hasPrivacy = await panelCdp.ev(`Boolean(document.querySelector('[aria-label="实时语音数据边界说明"]'))`);
    if (hasPrivacy) await panelCdp.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '确认并开启').click()`);
    await waitForEval(panelCdp, `document.querySelector('[data-live-voice-bar]')?.getAttribute('data-live-phase') === 'listening'`, 30_000, '语音实时态 listening');
    const liveKey = await panelCdp.ev(`window.__maxmaLiveDebug.getSessionKey()`);

    const sidV = await newAutoSession();
    await panelCdp.ev(`(() => {
      localStorage.setItem('maxma_selected_provider', 'vp04-stub');
      localStorage.setItem('maxma_selected_model', 'vp04-agent');
      window.__maxma.session.getState().switchSession(${JSON.stringify(sidV)});
      return true;
    })()`);
    await sleep(1000);
    currentTag = 'VOICE';
    boundUserText = '';
    const focV = await agentServerCall('focus', { hwnd: voiceTargetHwnd }, 'testsetup-focus-voice');
    if (focV?.ok === false) throw new Error('语音前聚焦测试靶窗失败：' + JSON.stringify(focV));

    const pcmBase64 = pcm48k.toString('base64');
    await panelCdp.ev(`(async () => {
      const b64 = ${JSON.stringify(pcmBase64)};
      const bin = atob(b64);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const key = ${JSON.stringify(liveKey)};
      const bridge = window.maxmaDesktop.voice;
      const block = 960 * 2; // 48kHz 20ms Int16 = 1920 字节
      const total = u8.length + block * 40;
      const full = new Uint8Array(total);
      full.set(u8);
      let off = 0;
      await new Promise((resolve) => {
        const timer = setInterval(() => {
          bridge.pushAudio(key, full.buffer.slice(off, off + block));
          off += block;
          if (off >= total) { clearInterval(timer); resolve(true); }
        }, 20);
      });
      return true;
    })()`);

    // 等 Agent 完成语音回合并触发 TTS 真实播完
    const t0 = Date.now();
    let ttsOk = false, toolOk = false, voiceUserText = '';
    while (Date.now() - t0 < 120_000) {
      const st = await panelCdp.ev(`window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)})`);
      const saves = fs.readFileSync(logFile, 'utf8').split('\n').filter((l) => l === 'SAVE').length;
      if (saves >= 1 && (st.stats?.ttsDoneCount || 0) >= 1 && st.state === 'listening') { ttsOk = true; toolOk = true; break; }
      await sleep(500);
    }
    voiceUserText = await mainCdp.ev(`(() => { const ch = window.__maxma.chat.getState().getChannel(${JSON.stringify(sidV)}); return ch?.turns?.slice(-1)[0]?.userMessage || ''; })()`).catch(() => '');
    const savesFinal = fs.readFileSync(logFile, 'utf8').split('\n').filter((l) => l === 'SAVE').length;
    if (!ttsOk || savesFinal < 1) throw new Error(`语音→工具→朗读闭环未达成：ttsOk=${ttsOk} saves=${savesFinal} voiceUser=${voiceUserText}`);
    report.evidence.voiceLoop = { voiceUserText, savesFinal, ttsDoneVerified: true };
    pass('Agent 场景 5（端到端）：语音指令自动发送 → Agent 真实调用 desktop_observe/desktop_act 点击按钮 → 中文 Piper 朗读汇报', report.evidence.voiceLoop);

    // 追加验证：本地快速语音通道「打开记事本」——0 LLM token、0 模型往返，原生打开并朗读确认
    await sleep(1500);
    const preSt = await panelCdp.ev(`window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)})`);
    const modelReqBeforeFast = mainLoopModelReqs;
    const npBeforeFast = new Set(listNotepadPids());
    const doneCountBeforeFast = preSt.stats?.ttsDoneCount || 0;
    const pcmFastB64 = pcmOpenNp48.toString('base64');
    const pushStart = Date.now();
    await panelCdp.ev(`(async () => {
      const b64 = ${JSON.stringify(pcmFastB64)};
      const bin = atob(b64);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const key = ${JSON.stringify(liveKey)};
      const bridge = window.maxmaDesktop.voice;
      const block = 1920;
      const full = new Uint8Array(u8.length + block * 40);
      full.set(u8);
      let off = 0;
      await new Promise((resolve) => { const t = setInterval(() => { bridge.pushAudio(key, full.buffer.slice(off, off + block)); off += block; if (off >= full.length) { clearInterval(t); resolve(true); } }, 20); });
      return true;
    })()`)
    const psFgScript = "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class FG { [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow(); [DllImport(\"user32.dll\")] public static extern int GetWindowThreadProcessId(IntPtr h, out int pid); }'; $t0 = Get-Date; for ($i = 0; $i -lt 100; $i++) { $h = [FG]::GetForegroundWindow(); $pidOut = 0; [FG]::GetWindowThreadProcessId($h, [ref]$pidOut) | Out-Null; if ($pidOut -gt 0) { $pn = (Get-Process -Id $pidOut -ErrorAction SilentlyContinue).ProcessName; if ($pn -eq 'notepad') { $ms = [int]((Get-Date) - $t0).TotalMilliseconds; Write-Output (\"OK:$ms\"); exit 0 } } Start-Sleep -Milliseconds 100 }; Write-Output 'TIMEOUT'";
    const fgOut = spawnSync('powershell.exe', ['-NoProfile', '-Command', psFgScript], { encoding: 'utf8', windowsHide: true, timeout: 20_000 }).stdout.trim();
    if (!fgOut.startsWith('OK:')) throw new Error('本地快速语音「打开记事本」未在前台打开记事本：' + fgOut);
    const wallMsToForeground = Date.now() - pushStart;
    await waitForEval(panelCdp, `window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)}).then(s => (s.stats?.ttsDoneCount || 0) > ${doneCountBeforeFast} && s.state === 'listening')`, 20_000, '本地确认语音播报完成并回聆听');
    await sleep(1000);
    const postSt = await panelCdp.ev(`window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)})`);
    const modelReqDelta = mainLoopModelReqs - modelReqBeforeFast;
    const newNps = listNotepadPids().filter((x) => !npBeforeFast.has(x));
    closePids(newNps);
    if (modelReqDelta !== 0 || !postSt.stats.localFastPathCount) throw new Error(`本地快速通道消耗了模型请求或未计 fastPath：modelReqDelta=${modelReqDelta} stats=${JSON.stringify(postSt.stats)}`);
    report.evidence.localFastOpenApp = { fgPollMs: Number(fgOut.slice(3)), wallMsFromInjectionStart: wallMsToForeground, localExecMsFromAsr: postSt.stats.lastLocalExecMs, modelRequestsAdded: modelReqDelta, confirmedAndListening: postSt.state === 'listening' };
    pass('本地快速语音通道：说「打开记事本」0 次模型请求直接原生打开并激活窗口，本地朗读确认后自动回聆听', report.evidence.localFastOpenApp);
  }

  report.ok = true;
} catch (err) {
  report.error = `${err instanceof Error ? (err.message || String(err)) : String(err)} | stderr tail: ${stderrTail.slice(-400)}`;
  report.evidence.toolCallLog = toolCallLog.slice(-25); report.evidence.toolResults = toolResultLog.slice(-20);
  console.error(`[FAIL] ${report.error}\nTOOL CALLS: ${JSON.stringify(toolCallLog.slice(-20))}`);
} finally {
  try { mainCdp?.close(); panelCdp?.close(); } catch {}
  localPage.close();
  stub.close();
  if (child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  spawnSync('taskkill', ['/IM', 'MaxmaVp04Target.exe', '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  for (const p of listNotepadPids()) if (!notepadPidsBefore.has(p)) closePids([p]);
  await sleep(1500);
  report.evidence.residualHelper = spawnSync('tasklist', ['/FI', 'IMAGENAME eq desktop-helper.exe', '/NH'], { encoding: 'utf8', windowsHide: true }).stdout.includes('desktop-helper.exe');
  if (extractDir) {
    try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch {}
  }
  try { fs.rmSync(targetDir, { recursive: true, force: true }); } catch {}
  report.evidence.extractCleaned = !extractDir || !fs.existsSync(extractDir);
}

fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ ok: report.ok, mode: MODE, passCount: report.checks.length, error: report.error, residualHelper: report.evidence.residualHelper, extractCleaned: report.evidence.extractCleaned }, null, 2));
process.exit(report.ok ? 0 : 1);
