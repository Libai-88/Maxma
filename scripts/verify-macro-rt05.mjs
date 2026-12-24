#!/usr/bin/env bun
/**
 * verify-macro-rt05.mjs — RT-05 3 步真实桌面宏任务（≤3 模型往返）与快模型 WS 真实帧验收。
 * 运行：bun-sidecar/bun.exe scripts/verify-macro-rt05.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import { handlePiCreateSession } from '../bun-sidecar/src/kernel/bridge/create-session.ts';
import { buildDesktopToolDescriptors } from '../bun-sidecar/src/tools/desktop.ts';
import { resolveLiveSendArgs } from '../web/src/lib/liveFastModel.ts';
import { VoiceAgentClient } from '../web/src/lib/voiceAgentClient.ts';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { createDesktopControl } = require('../desktop/electron/desktop-control.cjs');
const { startDesktopAgentServer } = require('../desktop/electron/desktop-agent-server.cjs');
const { buildDesktopHelper } = await import('./build-desktop-helper.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const outDir = path.join(REPO, 'dist', 'rt05-evidence');
fs.mkdirSync(outDir, { recursive: true });
const tempBase = fs.existsSync('D:\\Temp') ? 'D:\\Temp' : os.tmpdir();
const tmp = fs.mkdtempSync(path.join(tempBase, 'maxma-rt05-ver-'));

function findHwnd(prefix) {
  const ps = `Add-Type @'\nusing System;using System.Text;using System.Runtime.InteropServices;\npublic class WH { [DllImport("user32.dll")] public static extern bool EnumWindows(E f, IntPtr l); public delegate bool E(IntPtr h, IntPtr l); [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n); }\n'@; $script:r=[Int64]0; $cb=[WH+E]{ param($h,$l); $sb=New-Object System.Text.StringBuilder 256; [WH]::GetWindowText($h,$sb,256)|Out-Null; if($sb.ToString().StartsWith('${prefix}')){ $script:r=$h.ToInt64(); return $false }; return $true }; [WH]::EnumWindows($cb,[IntPtr]::Zero)|Out-Null; Write-Output $script:r`;
  return Number((spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true }).stdout || '').trim()) || 0;
}
function listenHttp(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}
function sse(toolOrText) {
  const base = { id: 'chatcmpl-rt05', object: 'chat.completion.chunk', created: 1700000000, model: 'mock' };
  let payload;
  if (toolOrText.toolName) {
    payload = { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: null, tool_calls: [{ index: 0, id: toolOrText.callId, type: 'function', function: { name: toolOrText.toolName, arguments: toolOrText.args } }] }, finish_reason: null }] };
    const fin = { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 200, completion_tokens: 10 } };
    return `data: ${JSON.stringify(payload)}\n\ndata: ${JSON.stringify(fin)}\n\ndata: [DONE]\n\n`;
  }
  payload = { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: toolOrText.text }, finish_reason: null }] };
  const fin = { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 300, completion_tokens: 8 } };
  return `data: ${JSON.stringify(payload)}\n\ndata: ${JSON.stringify(fin)}\n\ndata: [DONE]\n\n`;
}

const report = { ok: false, checks: [] };
const pass = (name, detail) => { report.checks.push({ name, ok: true, detail }); console.log('[PASS]', name, JSON.stringify(detail).slice(0, 400)); };

let app = null, control = null, srv = null, mockServer = null, sessionRecord = null;
let fakeHttpServer = null, bunWsServer = null, voiceClient = null;
const prevDataDir = process.env.MAXMA_DATA_DIR, prevAgentDir = process.env.PI_CODING_AGENT_DIR;

try {
  const built = buildDesktopHelper(path.join(REPO, 'dist', 'electron-runtime', 'helper'), { noCache: true });
  assert.equal(built.warnings, 0);

  const hostDir = path.join(REPO, 'dist', 'rt04-testhost');
  const csc = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const cc = spawnSync(csc, ['/nologo', '/target:exe', '/platform:x64', '/langversion:5', '/reference:System.dll', '/reference:System.Core.dll', '/reference:System.Drawing.dll', '/reference:System.Windows.Forms.dll', `/out:${path.join(hostDir, 'FixtureHost.exe')}`, path.join(hostDir, 'FixtureHost.cs')], { encoding: 'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  app = spawn(path.join(hostDir, 'FixtureHost.exe'), [], { windowsHide: false, stdio: 'ignore' });
  let hwnd = 0;
  for (let i = 0; i < 30 && !hwnd; i++) { await sleep(300); hwnd = findHwnd('RT04FixtureWindow'); }
  assert.ok(hwnd > 0, '未找到测试窗 hwnd');

  // 真实桌面控制链路与 server（写 desktop-agent.json 到 tmp）
  process.env.MAXMA_DATA_DIR = tmp;
  process.env.PI_CODING_AGENT_DIR = path.join(tmp, 'pi-agent');
  const dataDirOnly = path.join(tmp, 'agent-home'); fs.mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true }); fs.mkdirSync(dataDirOnly, { recursive: true });
  const bundleDir = path.join(REPO, 'dist', 'electron-runtime');
  control = createDesktopControl({ bundleDir, logger: { debug() {}, warn() {}, error() {} } });
  srv = startDesktopAgentServer({ control, dataDir: tmp, logger: { warn() {} } });
  await srv.start();

  // Mock OpenAI SSE：3 步任务只需 3 次模型往返（observe → 一次 steps 宏 → 终稿回答）
  const modelCalls = [];
  mockServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += String(d); });
    req.on('end', () => {
      if (!req.url?.endsWith('/chat/completions')) { res.writeHead(404); res.end(); return; }
      const body = JSON.parse(raw);
      modelCalls.push(body);
      const msgs = body.messages || [];
      const toolMsgs = msgs.filter((m) => m.role === 'tool');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (toolMsgs.length === 0) {
        res.end(sse({ toolName: 'desktop_observe', callId: 'call_obs_1', args: JSON.stringify({ mode: 'controls', maxControls: 96 }) }));
      } else if (toolMsgs.length === 1) {
        // 从真实 UIA 控件表结果解析 targetId 构造 3 步宏
        const text = String(toolMsgs[0].content || '');
        const lines = text.split('\n');
        const btnLine = lines.find((l) => l.includes('|button|计数触发按钮'));
        const editLine = lines.find((l) => l.includes('|edit|'));
        const btnId = btnLine ? btnLine.split('|')[0] : '';
        const editId = editLine ? editLine.split('|')[0] : '';
        res.end(sse({
          toolName: 'desktop_act', callId: 'call_macro_1',
          args: JSON.stringify({ requestKey: 'rt05-macro-3step-01', steps: [
            { action: 'invoke', targetId: btnId },
            { action: 'type', targetId: editId, text: '宏序列固定短语OK' },
            { action: 'invoke', targetId: btnId },
          ] }),
        }));
      } else {
        res.end(sse({ text: '宏任务已完成。' }));
      }
    });
  });
  const mockPort = await listenHttp(mockServer);

  const sessions = new Map();
  const io = { send() {}, sendError(_id, msg) { throw new Error('create_session error: ' + msg); }, sendEvent() {} };
  const sid = 'e'.repeat(32);
  await handlePiCreateSession({ io, sessions, pendingPlans: new Map() }, {
    session_id: sid, in_memory: true, cwd: tmp, permission_mode: 'auto',
    model: 'mock-rt05', provider: 'mockprov', base_url: `http://127.0.0.1:${mockPort}/v1`, api_key: 'sk-test-123456', provider_type: 'openai-completions',
    runtime_mode: 'desktop-voice', skills_enabled: false,
  }, 1);
  sessionRecord = sessions.get(sid);

  const t0 = Date.now();
  await sessionRecord.session.prompt('帮我执行三步任务：点两次计数按钮并在输入框输入固定短语');
  const elapsedMs = Date.now() - t0;
  await sleep(200);

  const afterSnap = await control.execute('snapshot', { hwnd, maxControls: 128, sinceSnapshot: false });
  const editAfter = afterSnap.controls.find((c) => c.role === 'edit');
  const title = afterSnap.window.title;
  assert.equal(modelCalls.length, 3, `模型往返必须为 3 轮（≤3）：实际 ${modelCalls.length}`);
  assert.ok(title.includes('count=2'), `两次 invoke 后窗口计数应为 2，实际标题：${title}`);
  assert.equal(editAfter?.value, '宏序列固定短语OK', `宏内 type 写入文本不符：${editAfter?.value}`);
  pass('3. 真实 Agent（desktop-voice 固定双工具会话）用 steps 宏完成 3 步真实桌面任务，模型往返 ≤3 轮', {
    modelRoundtrips: modelCalls.length, taskSteps: 3, windowTitleAfter: title, editValueAfter: editAfter.value, totalElapsedMs: elapsedMs,
  });
  assert.equal(modelCalls[0].tools?.some((t) => (t.function?.name || '') === 'tool_search') || false, false, 'desktop-voice 会话不得挂载 tool_search');
  try { sessionRecord.session.dispose(); } catch { }
  sessions.delete(sid); sessionRecord = null;

  // 快模型槽位 WS 真实帧测试（Bun 原生 WS 服务器抓真实 WS 帧）
  const wsFrames = [];
  let lastWs = null;
  const cancelFrames = [];
  bunWsServer = Bun.serve({
    port: 0, hostname: '127.0.0.1',
    fetch(req, server) {
      if (server.upgrade(req)) return undefined;
      return new Response('ok');
    },
    websocket: {
      open(ws) { lastWs = ws; },
      message(ws, data) {
        const msg = JSON.parse(String(data));
        wsFrames.push(msg);
        if (msg.type === 'cancel') { cancelFrames.push(msg); return; }
        if (msg.type === 'chat') {
          ws.send(JSON.stringify({ type: 'token', payload: { token: '好的' } }));
          if (!String(msg.payload?.message || '').includes('打断')) {
            ws.send(JSON.stringify({ type: 'done', payload: {} }));
          }
        }
      },
    },
  });
  fakeHttpServer = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => { b += String(d); });
    req.on('end', () => {
      const j = JSON.parse(b || '{}');
      assert.equal(j.runtime_mode, 'desktop-voice', '语音客户端必须创建 runtime_mode=desktop-voice 会话');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ session_id: 'f'.repeat(32) }));
    });
  });
  const fakeHttpPort = await listenHttp(fakeHttpServer);

  const deltas = [];
  const doneTexts = [];
  voiceClient = new VoiceAgentClient({
    baseHttp: `http://127.0.0.1:${fakeHttpPort}`, baseWs: `ws://127.0.0.1:${bunWsServer.port}`,
    getTokenFn: async () => 'T' + 'ok'.repeat(10) + '12345',
    onDelta: (_full, delta) => deltas.push(delta),
    onDone: (t) => doneTexts.push(t),
    onError: () => {},
  });

  const uiCurrent = { providerId: 'ui-model-prov', modelName: 'ui-model-name' };
  const fastJson = JSON.stringify({ providerId: 'fast-model-prov', modelName: 'fast-model-id' });
  const argsA = resolveLiveSendArgs('测试快模型', fastJson, uiCurrent);
  await voiceClient.sendTurn(argsA[0], argsA[2], argsA[3]);

  const argsB = resolveLiveSendArgs('未配置快模型', null, uiCurrent);
  await voiceClient.sendTurn(argsB[0], argsB[2], argsB[3]);

  const chatFrames = wsFrames.filter((f) => f.type === 'chat');
  assert.equal(chatFrames.length, 2);
  assert.equal(chatFrames[0].payload.provider_id, 'fast-model-prov');
  assert.equal(chatFrames[0].payload.model_name, 'fast-model-id');
  assert.equal(chatFrames[1].payload.provider_id, 'ui-model-prov');
  assert.equal(chatFrames[1].payload.model_name, 'ui-model-name');
  pass('4a. 配置 maxma_live_fast_model 时真实 WS 帧 provider_id/model_name 等于快模型，未配置回退界面选中模型', {
    frame1: { provider_id: chatFrames[0].payload.provider_id, model_name: chatFrames[0].payload.model_name },
    frame2: { provider_id: chatFrames[1].payload.provider_id, model_name: chatFrames[1].payload.model_name },
    sessionsCreateRuntimeMode: 'desktop-voice',
  });

  // 打断：发送不立即 done 的轮次，收到首 token 后 cancel，服务端迟到 token 不得再次触发 onDelta
  const pInterrupt = voiceClient.sendTurn('打断测试', 'fast-model-prov', 'fast-model-id').catch(() => {});
  await sleep(200);
  const deltasBeforeCancel = deltas.length;
  voiceClient.cancel();
  await sleep(50);
  lastWs?.send(JSON.stringify({ type: 'token', payload: { token: '迟到尾巴不应朗读' } }));
  lastWs?.send(JSON.stringify({ type: 'done', payload: {} }));
  await sleep(150);
  assert.ok(cancelFrames.length >= 1, '取消必须向服务端发送 cancel 帧');
  assert.equal(deltas.length, deltasBeforeCancel, 'cancel 后迟到 token 仍被朗读/回调了');
  pass('4b. 插话打断立即发 cancel 帧并忽略迟到 token（不打断后续新轮次）', { cancelSent: cancelFrames.length, lateTokensIgnored: true });
  await pInterrupt.catch(() => {});

  voiceClient.close(); voiceClient = null;
  bunWsServer.stop(true); bunWsServer = null;
  fakeHttpServer.closeAllConnections?.(); fakeHttpServer.close(); fakeHttpServer = null;

  report.ok = true;
  fs.writeFileSync(path.join(outDir, 'rt05-e2e-report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log('RT-05 E2E 全部通过');
} catch (err) {
  report.error = String(err?.stack || err);
  fs.writeFileSync(path.join(outDir, 'rt05-e2e-report.json'), JSON.stringify(report, null, 2) + '\n');
  console.error('RT-05 E2E 失败：', report.error);
  process.exitCode = 1;
} finally {
  if (prevDataDir === undefined) delete process.env.MAXMA_DATA_DIR; else process.env.MAXMA_DATA_DIR = prevDataDir;
  if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
  try { sessionRecord?.session?.dispose?.(); } catch { }
  try { voiceClient?.close(); } catch { }
  try { bunWsServer?.stop(true); } catch { }
  try { fakeHttpServer?.closeAllConnections?.(); fakeHttpServer?.close(); } catch { }
  try { srv?.stop(); } catch { }
  try { await control?.stop?.(); } catch { }
  try { mockServer?.closeAllConnections?.(); mockServer?.close(); } catch { }
  if (app && app.exitCode === null) spawnSync('taskkill.exe', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' });
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { }
  setTimeout(() => process.exit(process.exitCode || 0), 6000).unref();
}
