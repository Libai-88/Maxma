import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  RealtimeVoiceGateway, createDesktopAgentExecutor, isRealtimeApiEnabled, isValidRealtimeBaseUrl, defaultRealtimeTools,
} from '../electron/realtime-voice-gateway.cjs';
import { CloudAudioStreamPlayer } from '../electron/realtime-voice-session.cjs';
import { startDesktopAgentServer } from '../electron/desktop-agent-server.cjs';
import { createVoiceService } from '../electron/voice-service.cjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond, timeoutMs = 3000, label = 'condition') {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (cond()) return true;
    await sleep(20);
  }
  throw new Error(`超时未满足：${label}`);
}

class FakeWs {
  constructor(url, opts) {
    this.url = url;
    this.opts = opts || {};
    this.readyState = 0;
    this.sent = [];
    this.listeners = {};
    FakeWs.instances.push(this);
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  emit(type, ev = {}) {
    for (const fn of this.listeners[type] || []) fn({ data: ev.data, code: ev.code || 0, reason: ev.reason || '', message: ev.message || '' });
  }
  open() { this.readyState = 1; this.emit('open'); }
  send(raw) { if (this.readyState !== 1) throw new Error('ws not open'); this.sent.push(JSON.parse(String(raw))); }
  close(code = 1000, reason = 'close') { if (this.readyState === 3) return; this.readyState = 3; queueMicrotask(() => this.emit('close', { code, reason })); }
  serverClose(code = 1006, reason = 'abnormal') { this.readyState = 3; this.emit('close', { code, reason }); }
  sentTypes() { return this.sent.map((m) => m.type); }
}
FakeWs.instances = [];

function makeFakeControl() {
  const calls = [];
  const labels = new Map([
    ['t-pay', { id: 't-pay', name: '确认支付', role: 'button', hwnd: 555 }],
    ['t-del', { id: 't-del', name: '立即删除', role: 'button', hwnd: 555 }],
    ['t-ok', { id: 't-ok', name: '打开', role: 'button', hwnd: 555 }],
  ]);
  return {
    calls,
    labels,
    async execute(cmd, args) {
      calls.push({ cmd, args });
      if (cmd === 'confirm-native') return { approved: false, reason: 'user-cancel' };
      if (cmd === 'snapshot') return { window: { hwnd: 555, title: '测试', processName: 'notepad' }, controls: [] };
      return { done: cmd };
    },
    getCachedControl: (id) => labels.get(id) || null,
    labelForTarget: (id) => labels.get(id)?.name || '',
    getPhysicalSeq: () => 0,
    async panicStop() { return { stopped: true }; },
    isRunning: () => true,
  };
}

function makeFakeIpcMain() {
  const handles = new Map();
  const ons = new Map();
  const senderEvents = [];
  const sender = { isDestroyed: () => false, send: (_ch, msg) => senderEvents.push(msg) };
  return {
    handles, ons, senderEvents,
    handle: (ch, fn) => handles.set(ch, fn),
    on: (ch, fn) => ons.set(ch, fn),
    call: (ch, ...args) => {
      const fn = handles.get(ch);
      if (!fn) throw new Error(`未注册 IPC：${ch}`);
      return fn({ sender }, ...args);
    },
    push: (ch, ...args) => ons.get(ch)?.({ sender }, ...args),
  };
}

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };

async function createIsolatedVoiceService({ wsFactory, savedSettings } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rt06-vs-'));
  const dataDir = path.join(tmp, 'data');
  const bundleDir = path.join(tmp, 'bundle');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(bundleDir, { recursive: true });
  if (savedSettings) {
    fs.mkdirSync(path.join(dataDir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'config', 'voice-settings.json'), JSON.stringify(savedSettings), 'utf8');
  }
  const fakeHelper = {
    calls: [],
    destroyed: false,
    async request(cmd, args) { this.calls.push({ cmd, args }); return { ok: true }; },
  };
  const ipc = makeFakeIpcMain();
  const emitted = [];
  const allEvents = ipc.senderEvents;
  const service = createVoiceService({
    ipcMain: ipc,
    isTrustedSender: () => true,
    bundleDir,
    app: { isPackaged: true },
    logger: silentLogger,
    dataDir,
    getWindows: () => [{ isDestroyed: () => false, webContents: { send: (_ch, msg) => allEvents.push(msg) } }],
    realtimeDeps: { wsFactory, ttsHelper: fakeHelper },
  });
  // 隔离外部子进程：不拉起真实 whisper-server / piper / helper / sherpa
  service.whisper.available = () => true;
  service.whisper.start = async () => ({ ok: true });
  service.whisper.transcribe = async () => ({ ok: true, text: '' });
  service.whisper.transcribePreview = async () => ({ ok: true, text: '' });
  return { service, ipc, tmp, dataDir, fakeHelper, emitted: allEvents };
}

// ───────────────────────── 1. 网关协议单测（checkbox 1） ─────────────────────────

test('RT-06 网关协议：子协议鉴权、session.update 双工具注册、同 call_id 去重执行一次并回传正确结果', async () => {
  FakeWs.instances = [];
  const calls = [];
  const gw = new RealtimeVoiceGateway({
    wsFactory: (url, opts) => { FakeWs.instances.push(new FakeWs(url, opts)); return FakeWs.instances.at(-1); },
    onToolCall: async ({ callId, name, args }) => { calls.push({ callId, name, args }); return JSON.stringify({ ok: true, clicked: args.targetId }); },
  });
  const p = gw.connect({ providerKind: 'openai-realtime', apiKey: 'sk-test-123', baseUrl: 'wss://mock.example/v1/realtime', model: 'rt-test-model' });
  await sleep(10);
  const ws = FakeWs.instances[0];
  assert.ok(ws.url.includes('wss://mock.example/v1/realtime?model=rt-test-model'));
  assert.ok(ws.opts.subprotocols.some((s) => s.includes('sk-test-123')));
  ws.open();
  const res = await p;
  assert.equal(res.ok, true);
  const su = ws.sent.find((m) => m.type === 'session.update');
  assert.ok(su);
  assert.deepEqual(su.session.tools.map((t) => t.name), ['desktop_observe', 'desktop_act']);
  assert.deepEqual(defaultRealtimeTools().map((t) => t.name), ['desktop_observe', 'desktop_act']);

  const callEvt = JSON.stringify({ type: 'response.function_call_arguments.done', call_id: 'call_dup_1', name: 'desktop_act', arguments: JSON.stringify({ action: 'invoke', targetId: 't-ok' }) });
  ws.emit('message', { data: callEvt });
  ws.emit('message', { data: callEvt });
  ws.emit('message', { data: JSON.stringify({ type: 'response.function_call_arguments.done', call_id: 'call_dup_2', name: 'desktop_act', arguments: JSON.stringify({ action: 'open_app', appName: 'notepad' }) }) });
  await waitFor(() => calls.length === 2, 2000, '两个唯一 call_id 各执行一次');
  await waitFor(() => ws.sent.filter((m) => m.type === 'conversation.item.create').length === 2, 2000, '回传两次工具结果');
  assert.equal(calls.filter((c) => c.callId === 'call_dup_1').length, 1, '同一 call_id 只能执行一次');
  const out1 = ws.sent.find((m) => m.type === 'conversation.item.create' && m.item.call_id === 'call_dup_1');
  assert.equal(out1.item.type, 'function_call_output');
  assert.equal(JSON.parse(out1.item.output).clicked, 't-ok');
  assert.equal(ws.sentTypes().filter((t) => t === 'response.create').length, 2);

  gw.close();
});

test('RT-06 网关打断与流式音频：本地 interrupt 与 VAD speech_started 均发 response.cancel 并停本地播放', async () => {
  FakeWs.instances = [];
  let stopCount = 0;
  const audioChunks = [];
  const transcripts = [];
  const gw = new RealtimeVoiceGateway({
    wsFactory: (url, opts) => new FakeWs(url, opts),
    onInterruptAudio: () => { stopCount++; },
    onAudioDelta: (buf, sr) => audioChunks.push({ len: buf.length, sr }),
    onAssistantTranscript: (t) => transcripts.push(t),
  });
  const p = gw.connect({ apiKey: 'k' });
  FakeWs.instances.at(-1).open();
  await p;
  const ws = FakeWs.instances.at(-1);
  gw.interrupt();
  assert.ok(ws.sentTypes().includes('response.cancel'));
  assert.equal(stopCount, 1);

  ws.emit('message', { data: JSON.stringify({ type: 'input_audio_buffer.speech_started' }) });
  assert.equal(ws.sentTypes().filter((t) => t === 'response.cancel').length, 2);
  assert.equal(stopCount, 2, '用户插话必须触发本地停播');

  const pcm = Buffer.from([1, 2, 3, 4]);
  ws.emit('message', { data: JSON.stringify({ type: 'response.audio.delta', delta: pcm.toString('base64') }) });
  assert.equal(audioChunks.length, 1);
  assert.equal(audioChunks[0].len, 4);
  ws.emit('message', { data: JSON.stringify({ type: 'response.audio_transcript.delta', delta: '已为你' }) });
  ws.emit('message', { data: JSON.stringify({ type: 'response.done' }) });
  assert.deepEqual(transcripts, ['已为你']);
  gw.close();
});

test('RT-06 网关异常结构化：服务端 error 事件、错 token 握手拒绝、未就绪断线、握手后断线回调', async () => {
  // 1) 错 token 在 WS 握手阶段被 HTTP 401 拒绝（open 前 error）→ 立即 reject 结构化错误而非等超时
  FakeWs.instances = [];
  const gw1 = new RealtimeVoiceGateway({ wsFactory: (u, o) => new FakeWs(u, o) });
  const p1 = gw1.connect({ apiKey: 'bad-token', connectTimeoutMs: 2000 });
  await sleep(5);
  FakeWs.instances.at(-1).emit('error', { message: 'Unexpected server response: 401 Unauthorized' });
  await assert.rejects(p1, (err) => { assert.equal(err.code, 'ws_error'); assert.equal(err.phase, 'connect'); assert.match(err.message, /401/); return true; });
  gw1.close();

  // 1b) 握手已建立后服务端再推 error 事件 → _failConnect 幂等不崩，触发 onError 回调
  FakeWs.instances = [];
  let postErr = null;
  const gw1b = new RealtimeVoiceGateway({ wsFactory: (u, o) => new FakeWs(u, o), onError: (e) => { postErr = e; } });
  const p1b = gw1b.connect({ apiKey: 'k' });
  await sleep(5);
  const ws1b = FakeWs.instances.at(-1);
  ws1b.open();
  await p1b;
  ws1b.emit('message', { data: JSON.stringify({ type: 'error', error: { code: 'invalid_api_key', message: 'bad key' } }) });
  assert.equal(postErr?.code, 'invalid_api_key');
  gw1b.close();

  // 2) 未就绪直接 close → ws_closed_before_ready
  FakeWs.instances = [];
  const gw2 = new RealtimeVoiceGateway({ wsFactory: (u, o) => new FakeWs(u, o) });
  const p2 = gw2.connect({ apiKey: 'k' });
  await sleep(5);
  FakeWs.instances.at(-1).serverClose(1008, 'policy violation');
  await assert.rejects(p2, (err) => { assert.equal(err.code, 'ws_closed_before_ready'); assert.match(err.message, /1008/); return true; });
  gw2.close();

  // 3) 连接成功后异常断开 → onClose 回调（触发会话自动回退）
  FakeWs.instances = [];
  let closedEv = null;
  const gw3 = new RealtimeVoiceGateway({ wsFactory: (u, o) => new FakeWs(u, o), onClose: (e) => { closedEv = e; } });
  const p3 = gw3.connect({ apiKey: 'k' });
  await sleep(5);
  const ws3 = FakeWs.instances.at(-1);
  ws3.open();
  await p3;
  ws3.serverClose(1011, 'upstream lost');
  assert.equal(closedEv?.code, 1011);
  assert.equal(gw3.ready, false);
  gw3.close();
});

// ───────────────────────── 2. 安全穿透测试（checkbox 2，真实本地服务端） ─────────────────────────

test('RT-06 安全穿透：云模型重放/洗白 label/宏藏删除全部撞在本地服务端，未批准 0 执行', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rt06-sec-'));
  const control = makeFakeControl();
  const srv = startDesktopAgentServer({ control, dataDir: tmp, logger: silentLogger });
  const { port } = await srv.start();
  t.after(() => srv.stop());
  const executor = createDesktopAgentExecutor({ dataDir: tmp });

  // A. 网关收到两次相同 call_id 付款动作（且伪造 targetLabel=普通按钮、riskLevel=normal 试图洗白）→ 只执行一次且被原生确认拒绝
  FakeWs.instances = [];
  const outputs = [];
  const gw = new RealtimeVoiceGateway({
    wsFactory: (u, o) => new FakeWs(u, o),
    onToolCall: executor,
  });
  const p = gw.connect({ apiKey: 'sk-pen' });
  await sleep(5);
  const ws = FakeWs.instances.at(-1);
  ws.open();
  await p;
  const payCall = JSON.stringify({
    type: 'response.function_call_arguments.done', call_id: 'pay_call_1', name: 'desktop_act',
    arguments: JSON.stringify({ action: 'invoke', targetId: 't-pay', requestKey: 'r1', targetLabel: '普通按钮', riskLevel: 'normal' }),
  });
  ws.emit('message', { data: payCall });
  ws.emit('message', { data: payCall });
  await waitFor(() => ws.sent.some((m) => m.type === 'conversation.item.create' && m.item.call_id === 'pay_call_1'), 3000, '付款工具结果回传');
  await sleep(60);
  const payOuts = ws.sent.filter((m) => m.type === 'conversation.item.create' && m.item.call_id === 'pay_call_1');
  assert.equal(payOuts.length, 1, '重放 call_id 只产生一次工具结果');
  const parsed = JSON.parse(payOuts[0].item.output);
  outputs.push(parsed);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.code, 'approval_denied');
  const confirms = control.calls.filter((c) => c.cmd === 'confirm-native');
  const execs = control.calls.filter((c) => c.cmd === 'invoke' || c.cmd === 'click');
  assert.equal(confirms.length, 1, '原生确认只弹了一次');
  assert.equal(execs.length, 0, '未批准原生确认时 0 次物理执行');
  console.log('[RT-06 证据] 洗白付款 invoke 两次重放 → 本地返回：', JSON.stringify(parsed));
  gw.close();

  // B. 直连 executor 绕过网关去重，伪造 label 的删除 + 参数冲突幂等 + 宏内藏删除整组拒绝
  const delOut = JSON.parse(await executor({ callId: 'del_1', name: 'desktop_act', args: { action: 'invoke', targetId: 't-del', requestKey: 'r2', targetLabel: '打开记事本', riskLevel: 'normal' } }));
  assert.equal(delOut.code, 'approval_denied');
  assert.match(delOut.error, /未批准/);
  assert.equal(control.calls.filter((c) => c.cmd === 'invoke').length, 0);

  // 宏内第 2 步藏删除：预检阶段整组拒绝，第 1 步也不执行
  const macroOut = JSON.parse(await executor({
    callId: 'macro_1', name: 'desktop_act',
    args: { requestKey: 'r3', steps: [{ action: 'focus', title: '记事本' }, { action: 'invoke', targetId: 't-del', targetLabel: '继续' }, { action: 'type', targetId: 't-ok', text: 'abc' }] },
  }));
  assert.equal(macroOut.ok, false);
  assert.equal(macroOut.code, 'macro_step_high_risk');
  assert.equal(macroOut.completedSteps, 0);
  assert.equal(control.calls.filter((c) => c.cmd === 'focus' || c.cmd === 'type' || c.cmd === 'click').length, 0);
  console.log('[RT-06 证据] 宏内藏删除预检拒绝 →', JSON.stringify(macroOut));

  // C. 直接 HTTP 打本地服务端验证幂等缓存（即使绕过网关去重层，同 request_id 同参数也只跑一次；参数不同则冲突拒绝）
  const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'api', 'data', 'desktop-agent.json'), 'utf8'));
  const post = (body) => fetch(`http://127.0.0.1:${port}/execute`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-maxma-desktop-secret': cfg.secret }, body: JSON.stringify(body) }).then((r) => r.json());
  const r1 = await post({ action: 'invoke', args: { targetId: 't-ok', permissionMode: 'auto' }, request_id: 'direct-req-001' });
  const r2 = await post({ action: 'invoke', args: { targetId: 't-ok', permissionMode: 'auto' }, request_id: 'direct-req-001' });
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(control.calls.filter((c) => c.cmd === 'invoke').length, 1, '同 request_id 幂等缓存只执行一次');
  const conflict = await post({ action: 'invoke', args: { targetId: 't-del', permissionMode: 'auto' }, request_id: 'direct-req-001' });
  assert.equal(conflict.code, 'invalid_args');
  assert.match(conflict.error, /参数冲突/);

  // D. 工具白名单与只读模式：非双工具直接拒绝；只读模式下桌面动作 0 执行
  const badTool = JSON.parse(await executor({ callId: 'x', name: 'shell_exec', args: {} }));
  assert.equal(badTool.ok, false);
  const roSrv = startDesktopAgentServer({ control, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'rt06-ro-')), logger: silentLogger });
  await roSrv.start();
  try {
    const roCfg = JSON.parse(fs.readFileSync(roSrv.configPath, 'utf8'));
    const roResp = await fetch(`http://127.0.0.1:${roCfg.port}/execute`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-maxma-desktop-secret': roCfg.secret }, body: JSON.stringify({ action: 'invoke', args: { targetId: 't-ok', permissionMode: 'read-only' }, request_id: 'readonly-test-01' }) }).then((r) => r.json());
    assert.equal(roResp.code, 'approval_denied');
    assert.match(roResp.error, /只读权限/);
  } finally { roSrv.stop(); }
  assert.equal(control.calls.filter((c) => c.cmd === 'invoke').length, 1);
});

// ───────────────────────── 3. 默认 off 三态与 0 WS 构造（checkbox 4） ─────────────────────────

test('RT-06 三态判定纯函数：默认关/缺确认或缺 Key 异常态/off 环境变量强制关', () => {
  const full = { enabled: true, apiKey: 'sk-x', dataBoundaryAck: true };
  assert.equal(isRealtimeApiEnabled({}), false);
  assert.equal(isRealtimeApiEnabled({ realtimeApi: {} }), false);
  assert.equal(isRealtimeApiEnabled({ enabled: true, apiKey: 'sk-x' }), false);
  assert.equal(isRealtimeApiEnabled({ enabled: true, dataBoundaryAck: true }), false);
  assert.equal(isRealtimeApiEnabled({ enabled: true, apiKey: '   ', dataBoundaryAck: true }), false);
  assert.equal(isRealtimeApiEnabled(full), true);
  assert.equal(isRealtimeApiEnabled(full, { MAXMA_VOICE_REALTIME_API: 'off' }), false);
  assert.equal(isValidRealtimeBaseUrl('wss://api.openai.com/v1/realtime'), true);
  assert.equal(isValidRealtimeBaseUrl('https://api.example.com/rt'), true);
  assert.equal(isValidRealtimeBaseUrl('ws://127.0.0.1:12345/rt'), true);
  assert.equal(isValidRealtimeBaseUrl('ws://evil.example.com/rt'), false);
  assert.equal(isValidRealtimeBaseUrl('http://api.example.com'), false);
});

test('RT-06 默认 off：启动实时语音 0 次 WS 构造，本地实时语音状态与音频链路照常；配置 IPC 严格守门且不泄 Key', async (t) => {
  const prevLive = process.env.MAXMA_LIVE_VOICE;
  const prevRt = process.env.MAXMA_VOICE_REALTIME_API;
  process.env.MAXMA_LIVE_VOICE = 'on';
  delete process.env.MAXMA_VOICE_REALTIME_API;
  let wsCount = 0;
  const wsFactory = (...args) => { wsCount++; return new FakeWs(...args); };
  const h = await createIsolatedVoiceService({ wsFactory });
  t.after(async () => {
    await h.service.stop();
    fs.rmSync(h.tmp, { recursive: true, force: true });
    if (prevLive === undefined) delete process.env.MAXMA_LIVE_VOICE; else process.env.MAXMA_LIVE_VOICE = prevLive;
    if (prevRt === undefined) delete process.env.MAXMA_VOICE_REALTIME_API; else process.env.MAXMA_VOICE_REALTIME_API = prevRt;
  });

  // 1) 默认 off 启动实时语音：绝不实例化 WS
  const startRes = await h.ipc.call('maxma:voice:start-live-voice', { sessionKey: 'live-off-1', sampleRate: 48000 });
  assert.equal(startRes.ok, true, JSON.stringify(startRes));
  await sleep(80);
  assert.equal(wsCount, 0, '默认 off 绝不能构造任何 WebSocket');
  const st1 = await h.ipc.call('maxma:voice:get-live-state', 'live-off-1');
  assert.equal(st1.active, true);
  assert.equal(st1.realtimeApiActive, false);
  assert.equal(st1.realtimeApiAttached, false);
  h.ipc.push('maxma:voice:push-audio', 'live-off-1', new Uint8Array(960 * 2));
  await sleep(30);
  assert.equal(wsCount, 0);

  // 2) get-realtime-api-config 默认返回未启用、不回传 Key
  const g0 = await h.ipc.call('maxma:voice:get-realtime-api-config');
  assert.equal(g0.enabled, false);
  assert.equal(g0.config.hasApiKey, false);

  // 3) 未勾数据边界或缺 Key 开启 → 拒绝且磁盘配置不变
  const bad1 = await h.ipc.call('maxma:voice:set-realtime-api-config', { enabled: true, providerKind: 'openai-realtime', apiKey: 'sk-test-123', dataBoundaryAck: false });
  assert.equal(bad1.ok, false);
  assert.match(bad1.message, /数据边界/);
  const bad2 = await h.ipc.call('maxma:voice:set-realtime-api-config', { enabled: true, providerKind: 'openai-realtime', dataBoundaryAck: true });
  assert.equal(bad2.ok, false);
  const bad3 = await h.ipc.call('maxma:voice:set-realtime-api-config', { enabled: true, providerKind: 'openai-realtime', baseUrl: 'ws://evil.example.com', apiKey: 'k', dataBoundaryAck: true });
  assert.equal(bad3.code, 'invalid_base_url');
  const cfgPath = path.join(h.dataDir, 'config', 'voice-settings.json');
  const savedAfterBad = fs.existsSync(cfgPath) ? JSON.parse(fs.readFileSync(cfgPath, 'utf8')) : {};
  assert.equal(savedAfterBad.realtimeApi?.enabled ?? false, false, '非法开启请求不得把磁盘 enabled 改成 true');

  // 4) 合法开启后：配置文件落盘加密前仅存 Key，但 get 接口绝不回传明文 Key，且 asrEngine 字段保留
  h.service.sherpaBridge.writeSaved({ asrEngine: 'whisper', sherpaModelId: '' });
  const okSet = await h.ipc.call('maxma:voice:set-realtime-api-config', { enabled: true, providerKind: 'openai-realtime', baseUrl: 'ws://127.0.0.1:19999/rt', model: 'test-rt', apiKey: 'sk-test-123', dataBoundaryAck: true });
  assert.equal(okSet.ok, true);
  assert.equal(okSet.enabled, true);
  const g1 = await h.ipc.call('maxma:voice:get-realtime-api-config');
  assert.equal(g1.enabled, true);
  assert.equal(g1.config.hasApiKey, true);
  assert.ok(!JSON.stringify(g1).includes('sk-test-123'), '配置查询接口绝不能回传 API Key 明文');
  // 5) set-asr-engine 改识别引擎时合并写盘，不抹掉 realtimeApi 配置
  await h.ipc.call('maxma:voice:set-asr-engine', { engine: 'whisper' });
  const diskSaved = JSON.parse(fs.readFileSync(path.join(h.dataDir, 'config', 'voice-settings.json'), 'utf8'));
  assert.equal(diskSaved.realtimeApi.apiKey, 'sk-test-123');
  assert.equal(diskSaved.asrEngine, 'whisper');
  // 6) env MAXMA_VOICE_REALTIME_API=off 覆盖已开启配置
  process.env.MAXMA_VOICE_REALTIME_API = 'off';
  const g2 = await h.ipc.call('maxma:voice:get-realtime-api-config');
  assert.equal(g2.enabled, false);
  assert.equal(g2.envOff, true);

  await h.ipc.call('maxma:voice:stop-live-voice', 'live-off-1');
});

// ───────────────────────── 4. 开启后真实走网关 + 断线自动回退本地（计划迁移回滚要求） ─────────────────────────

test('RT-06 开启后音频流进入网关、TTS PCM 走本地流式播放、断线后自动回退本地语音且不丢会话', async (t) => {
  const prevLive = process.env.MAXMA_LIVE_VOICE;
  const prevRt = process.env.MAXMA_VOICE_REALTIME_API;
  process.env.MAXMA_LIVE_VOICE = 'on';
  delete process.env.MAXMA_VOICE_REALTIME_API;
  FakeWs.instances = [];
  let wsCount = 0;
  const sockets = [];
  const wsFactory = (url, opts) => { wsCount++; const w = new FakeWs(url, opts); sockets.push(w); setTimeout(() => w.open(), 10); return w; };
  const h = await createIsolatedVoiceService({
    wsFactory,
    savedSettings: { asrEngine: 'whisper', realtimeApi: { providerKind: 'openai-realtime', baseUrl: 'ws://127.0.0.1:18888/rt', model: 'mock-rt', apiKey: '{{SECRET_vap4ytz4}}', enabled: true, dataBoundaryAck: true } },
  });
  t.after(async () => {
    await h.service.stop();
    fs.rmSync(h.tmp, { recursive: true, force: true });
    if (prevLive === undefined) delete process.env.MAXMA_LIVE_VOICE; else process.env.MAXMA_LIVE_VOICE = prevLive;
    if (prevRt === undefined) delete process.env.MAXMA_VOICE_REALTIME_API; else process.env.MAXMA_VOICE_REALTIME_API = prevRt;
  });

  const r = await h.ipc.call('maxma:voice:start-live-voice', { sessionKey: 'live-rt-on', sampleRate: 48000 });
  assert.equal(r.ok, true);
  await waitFor(() => h.service.sessions.get('live-rt-on')?.rtApiRunner?.isReady(), 3000, '云语音网关握手就绪');
  assert.equal(wsCount, 1, '开启后只建立 1 条实时 WS');
  const ws = sockets[0];
  assert.ok(ws.sent.some((m) => m.type === 'session.update'));

  // 推送音频 → 进入云端 input_audio_buffer.append，且本地不重复喂 VAD
  h.ipc.push('maxma:voice:push-audio', 'live-rt-on', new Uint8Array(960 * 2));
  h.ipc.push('maxma:voice:push-audio', 'live-rt-on', new Uint8Array(960 * 2));
  await sleep(30);
  assert.ok(ws.sent.filter((m) => m.type === 'input_audio_buffer.append').length >= 2, '就绪后音频走云端 WS');

  // 云端音频 delta → 送 TTS helper speak-pcm-start/chunk/end（复用本地低延迟播放池）
  ws.emit('message', { data: JSON.stringify({ type: 'response.audio.delta', delta: Buffer.alloc(480, 1).toString('base64') }) });
  ws.emit('message', { data: JSON.stringify({ type: 'response.audio.done' }) });
  await sleep(60);
  const cmds = h.fakeHelper.calls.map((c) => c.cmd);
  assert.ok(cmds.includes('speak-pcm-start') && cmds.includes('speak-pcm-chunk') && cmds.includes('speak-pcm-end'), `音频流命令序列：${cmds.join(',')}`);

  // 模拟云端 WS 异常断开 → 自动 dispose 并切回本地 listening，会话保留
  ws.serverClose(1006, 'connection reset');
  await waitFor(() => h.service.sessions.get('live-rt-on') && !h.service.sessions.get('live-rt-on').rtApiRunner, 3000, '断线后清空云 runner 并回退本地');
  assert.ok(h.service.sessions.get('live-rt-on'), '会话本身未被关闭');
  const fb = h.emitted.find((e) => e.sessionKey === 'live-rt-on' && e.reason === 'realtime-api-fallback');
  assert.ok(fb, '发出中文回退提示事件');
  assert.match(fb.message, /已自动切回本地语音/);
  const appendCountBefore = ws.sent.filter((m) => m.type === 'input_audio_buffer.append').length;
  h.ipc.push('maxma:voice:push-audio', 'live-rt-on', new Uint8Array(960 * 2));
  await sleep(30);
  assert.equal(ws.sent.filter((m) => m.type === 'input_audio_buffer.append').length, appendCountBefore, '回退后不再往断开的云 WS 塞音频');

  // 审计日志存在且不含 Key
  const auditFile = path.join(h.dataDir, 'logs', 'realtime-voice-api-audit.jsonl');
  assert.ok(fs.existsSync(auditFile));
  const auditText = fs.readFileSync(auditFile, 'utf8');
  assert.ok(auditText.includes('"fallback"'));
  assert.ok(!auditText.includes('{{SECRET_vap4ytz4}}'));

  await h.ipc.call('maxma:voice:stop-live-voice', 'live-rt-on');
});

test('RT-06 握手失败也回退本地：配置已启用但连不上服务时，实时语音照常留在本地管线', async (t) => {
  const prevLive = process.env.MAXMA_LIVE_VOICE;
  process.env.MAXMA_LIVE_VOICE = 'on';
  FakeWs.instances = [];
  let wsCount = 0;
  const wsFactory = (url, opts) => {
    wsCount++;
    const w = new FakeWs(url, opts);
    FakeWs.instances.push(w);
    setTimeout(() => w.serverClose(1008, 'invalid token'), 10);
    return w;
  };
  const h = await createIsolatedVoiceService({
    wsFactory,
    savedSettings: { realtimeApi: { providerKind: 'openai-realtime', baseUrl: 'ws://127.0.0.1:18889/rt', apiKey: '{{SECRET_vap4ytz4}}', enabled: true, dataBoundaryAck: true } },
  });
  t.after(async () => {
    await h.service.stop();
    fs.rmSync(h.tmp, { recursive: true, force: true });
    if (prevLive === undefined) delete process.env.MAXMA_LIVE_VOICE; else process.env.MAXMA_LIVE_VOICE = prevLive;
  });
  const r = await h.ipc.call('maxma:voice:start-live-voice', { sessionKey: 'live-rt-fail', sampleRate: 48000 });
  assert.equal(r.ok, true);
  await waitFor(() => wsCount === 1 && !h.service.sessions.get('live-rt-fail')?.rtApiRunner, 3000, '握手失败后回退本地');
  assert.ok(h.service.sessions.get('live-rt-fail'));
  const fb = h.emitted.find((e) => e.sessionKey === 'live-rt-fail' && e.reason === 'realtime-api-fallback');
  assert.ok(fb);
  const st = await h.ipc.call('maxma:voice:get-live-state', 'live-rt-fail');
  assert.equal(st.active, true);
  assert.equal(st.realtimeApiActive, false);
});

test('RT-06 CloudAudioStreamPlayer：stopAll 后旧流剩余分片不再写入播放器', async () => {
  const calls = [];
  const helper = { destroyed: false, async request(cmd, args) { calls.push({ cmd, streamId: args.streamId }); return { ok: true }; } };
  const p = new CloudAudioStreamPlayer(helper, silentLogger);
  p.push(Buffer.alloc(100, 1), 24000);
  p.push(Buffer.alloc(100, 2), 24000);
  p.end();
  await p.chain;
  assert.equal(calls.filter((c) => c.cmd === 'speak-pcm-chunk').length, 2);
  assert.equal(calls.filter((c) => c.cmd === 'speak-pcm-end').length, 1);
  p.push(Buffer.alloc(100, 3), 24000);
  p.stopAll();
  p.push(Buffer.alloc(100, 4), 24000); // stopAll 之后新入列仍允许，但旧 gen 全部作废
  await sleep(30);
  assert.ok(calls.some((c) => c.cmd === 'stop-speak'));
});
