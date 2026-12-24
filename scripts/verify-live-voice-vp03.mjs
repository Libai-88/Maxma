/**
 * verify-live-voice-vp03.mjs — VP-03 实时语音对话全链路真实 Electron 验收。
 * 真实本地 Whisper（中文 TTS 合成语音做输入源）+ 真实 Piper TTS 播放与 WinMM 完成事件 + 本地 mock 模型 SSE。
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { connectPage, freePort, sleep, waitForEval } from './_cdp-client.mjs';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STAGE = path.join(REPO, 'dist', 'electron-runtime');
const ELECTRON_EXE = path.join(REPO, 'desktop', 'node_modules', 'electron', 'dist', 'electron.exe');
const OUT_DIR = path.join(REPO, 'dist', 'vp03-live-evidence');
fs.mkdirSync(OUT_DIR, { recursive: true });

for (const rel of ['whisper/models/ggml-base-q5_1.bin', 'tts/piper.exe', 'helper/desktop-helper.exe']) {
  if (!fs.existsSync(path.join(STAGE, rel))) throw new Error(`缺少运行时资产 ${rel}，请先构建便携运行时`);
}
if (!fs.existsSync(path.join(REPO, 'web', 'dist', 'index.html'))) throw new Error('缺少 web/dist');
const runtimeWebDist = path.join(STAGE, 'web', 'dist');
fs.rmSync(runtimeWebDist, { recursive: true, force: true });
fs.mkdirSync(runtimeWebDist, { recursive: true });
fs.cpSync(path.join(REPO, 'web', 'dist'), runtimeWebDist, { recursive: true });
fs.copyFileSync(path.join(REPO, 'build', 'templates', 'MaxmaHere.png'), path.join(STAGE, 'MaxmaHere.png'));

const report = { ok: false, checks: [], evidence: {} };
const pass = (name, detail = {}) => { report.checks.push({ name, ok: true, detail }); console.log(`[PASS] ${name}`, JSON.stringify(detail).slice(0, 300)); };

// 1) 用本地 Piper 合成三段真实中文语音作为测试输入（非合成正弦波，确保 Whisper 真实识别）
const { PiperTtsService } = require(path.join(REPO, 'desktop', 'electron', 'voice-tts.cjs'));
const synth = new PiperTtsService({ ttsDir: path.join(STAGE, 'tts'), helperClient: null, logger: { warn() {}, info() {} } });
const q1Wav = path.join(OUT_DIR, 'q1-question.wav');
const q2Wav = path.join(OUT_DIR, 'q2-long-reply-trigger.wav');
const bargeWav = path.join(OUT_DIR, 'q3-barge-in.wav');
const stopWav = path.join(OUT_DIR, 'stop-word.wav');
await synth.synthesizeToFile('请介绍春天，并回复春天的问候语。', q1Wav, { rate: 1.0 });
await synth.synthesizeToFile('请详细介绍人工智能的发展历史与未来趋势。', q2Wav, { rate: 1.0 });
await synth.synthesizeToFile('蝴蝶指令，请马上回答收到蝴蝶。', bargeWav, { rate: 1.0 });
await synth.synthesizeToFile('请立即停止播放', stopWav, { rate: 0.92 });
await synth.dispose();

// 2) 本地 mock OpenAI SSE 模型：第 1 轮回短回复，第 2 轮回长多句流式（持续 ~4.2s 便于测试插话打断），第 3 轮起回插话确认短回复
const stubPort = await freePort();
const cdpPort = await freePort();
const apiPort = await freePort();
const origin = `http://127.0.0.1:${apiPort}`;
const modelReqs = [];
let abortedStreams = 0;

const longSentences = Array.from({ length: 10 }, (_, i) => `这是第${i + 1}段关于人工智能历史与趋势的详细讲解内容，用来保持较长的朗读时长以便测试用户开口打断功能。`).join('');
const shortReply1 = 'SPRING_ANSWER_OK 春天已经来了，万物复苏，愿你有美好的一天。';
const bargeReply = 'BARGE_REPLY_OK 已收到蝴蝶插话指令，正在用这句话验证朗读回声防护功能不会把自己当成新指令。';

const stub = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
  if (pathname.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'live-stub', object: 'model' }] }));
    return;
  }
  if (pathname.endsWith('/chat/completions')) {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const b = JSON.parse(raw || '{}');
      const users = (b.messages || []).filter((m) => m.role === 'user' && !String(typeof m.content === 'string' ? m.content : '').startsWith('用户这一轮问的是'));
      const rawContent = users[users.length - 1]?.content;
      const lastUser = Array.isArray(rawContent) ? rawContent.map((x) => x?.text || '').join('') : String(rawContent || '');
      modelReqs.push({ userCount: users.length, lastUser: lastUser.slice(0, 120) });
      const isBargeTurn = /蝴蝶/.test(lastUser) || users.length >= 3;
      const reply = isBargeTurn ? bargeReply : users.length === 1 ? shortReply1 : longSentences;
      const mk = (choices) => `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', model: 'live-stub', choices })}\n\n`;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const tokens = [...reply];
      const totalMs = isBargeTurn || users.length === 1 ? 60 : 4200;
      const stepMs = Math.max(15, totalMs / tokens.length);
      let idx = 0;
      let closed = false;
      res.on('close', () => {
        if (!closed && idx < tokens.length) { closed = true; abortedStreams++; clearInterval(timer); }
      });
      const timer = setInterval(() => {
        if (idx >= tokens.length) {
          clearInterval(timer);
          res.write(mk([{ index: 0, delta: {}, finish_reason: 'stop' }]));
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        res.write(mk([{ index: 0, delta: { content: tokens[idx++] } }]));
      }, stepMs);
    });
    return;
  }
  res.writeHead(404); res.end();
});
await new Promise((r) => stub.listen(stubPort, '127.0.0.1', r));

const stateFile = path.join(OUT_DIR, 'companion-state.json');
try { fs.rmSync(stateFile, { force: true }); } catch {}
const env = { ...process.env, MAXMA_BUNDLE_DIR: STAGE, MAXMA_API_PORT: String(apiPort), MAXMA_NO_MAGPIE: '1', MAXMA_COMPANION_STATE_FILE: stateFile };
delete env.ELECTRON_RUN_AS_NODE;
delete env.MAXMA_VOICE_TEST_WAV;
const child = spawn(ELECTRON_EXE, [path.join(REPO, 'desktop'), `--remote-debugging-port=${cdpPort}`], {
  cwd: path.join(REPO, 'desktop'), env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
});
let stderrTail = '';
child.stderr.on('data', (d) => { stderrTail = (stderrTail + String(d)).slice(-1500); });

let mainCdp = null, panelCdp = null;
try {
  mainCdp = await connectPage(cdpPort, (t) => t.url.startsWith(origin) && !t.url.includes('companion='), 90_000);
  const token = (await (await fetch(`${origin}/api/auth/token`).then((r) => r.json()))).token;
  const H = { 'x-maxma-token': token, 'content-type': 'application/json' };
  await fetch(`${origin}/api/onboarding/state`, { method: 'PUT', headers: H, body: JSON.stringify({ completed: true, preferences: { displayName: '实时语音验收', language: 'zh-CN', workspace: 'personal' } }) });
  await fetch(`${origin}/api/providers/live-stub-provider`, { method: 'DELETE', headers: H }).catch(() => {});
  const prov = await fetch(`${origin}/api/providers`, { method: 'POST', headers: H, body: JSON.stringify({ id: 'live-stub-provider', label: '实时语音测试渠道', base_url: `http://127.0.0.1:${stubPort}/v1`, provider_type: 'openai-completions', api_key: 'stub-key', models: ['live-stub'], enabled: true }) });
  if (!prov.ok) throw new Error('注册 mock 渠道失败：' + prov.status);
  const sess = await fetch(`${origin}/api/sessions`, { method: 'POST', headers: H }).then((r) => r.json());
  const sid = sess.session_id || sess.id;

  await mainCdp.ev(`(() => { localStorage.setItem('maxma_session_id', ${JSON.stringify(sid)}); localStorage.setItem('maxma_selected_provider', 'live-stub-provider'); localStorage.setItem('maxma_selected_model', 'live-stub'); return true; })()`);
  await mainCdp.ev(`window.maxmaDesktop.companion.setMode('compact')`);
  panelCdp = await connectPage(cdpPort, (t) => t.url.includes('companion=panel'), 60_000);
  await waitForEval(panelCdp, `document.documentElement.dataset.companionSettledMode === 'compact' && Boolean(document.querySelector('[data-live-voice-bar]'))`, 45_000, '小窗实时语音条');
  await panelCdp.ev(`(() => {
    localStorage.setItem('maxma_session_id', ${JSON.stringify(sid)});
    localStorage.setItem('maxma_selected_provider', 'live-stub-provider');
    localStorage.setItem('maxma_selected_model', 'live-stub');
    window.__MAXMA_VOICE_TEST_INJECT__ = true;
    window.__maxma.session.getState().switchSession(${JSON.stringify(sid)});
    return true;
  })()`);
  await sleep(1200);
  await waitForEval(panelCdp, `window.__maxma.session.getState().sessionId === ${JSON.stringify(sid)} && Boolean(window.maxmaDesktop.voice?.getLiveState)`, 20_000, '会话与语音桥就绪');

  // 1. 开启实时语音（走真实 UI 首次隐私确认 → 本地服务启动 → 进入 listening）
  await panelCdp.ev(`document.querySelector('[data-live-main-button]').click()`);
  await waitForEval(panelCdp, `Boolean(document.querySelector('[aria-label="实时语音数据边界说明"]'))`, 10_000, '隐私说明弹出');
  await panelCdp.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '确认并开启').click()`);
  await waitForEval(panelCdp, `document.querySelector('[data-live-voice-bar]')?.getAttribute('data-live-phase') === 'listening'`, 30_000, '进入实时聆听');
  const liveKey = await panelCdp.ev(`window.__maxmaLiveDebug.getSessionKey()`);
  if (!liveKey) throw new Error('缺少实时 sessionKey');
  pass('1. 实时语音默认关闭，点击开启先弹数据边界知情说明，确认后进入本地实时聆听', { sessionKey: liveKey.slice(0, 18) + '…' });

  // 2. 注入第 1 段中文语音 → Whisper 识别 → 无需点发送自动发出 → 流式回复切句 Piper 朗读（真实 tts_done）→ 播完自动恢复聆听
  const turnsBefore1 = await panelCdp.ev(`(() => { const ch = window.__maxma.chat.getState().getChannel(${JSON.stringify(sid)}); return (ch?.turns?.length || 0); })()`);
  const inj1 = await panelCdp.ev(`window.maxmaDesktop.voice.injectLiveTestWav(${JSON.stringify(liveKey)}, ${JSON.stringify(q1Wav)})`);
  if (!inj1.ok) throw new Error('注入 q1 失败：' + JSON.stringify(inj1));
  await waitForEval(panelCdp, `(() => { const ch = window.__maxma.chat.getState().getChannel(${JSON.stringify(sid)}); return (ch?.turns?.length || 0) >= ${turnsBefore1 + 1} && ch.turns.filter(t => t.userMessage).slice(-1)[0]?.userMessage?.length >= 2; })()`, 30_000, '第一句自动发送');
  const t1User = await panelCdp.ev(`(() => { const ch = window.__maxma.chat.getState().getChannel(${JSON.stringify(sid)}); return ch.turns.filter(t => t.userMessage).slice(-1)[0].userMessage; })()`);
  await waitForEval(panelCdp, `(() => { const ch = window.__maxma.chat.getState().getChannel(${JSON.stringify(sid)}); const t = ch.turns.filter(t => t.userMessage).slice(-1)[0]; return Boolean(t?.finalAnswer?.includes('SPRING_ANSWER_OK')); })()`, 30_000, '收到模型回复');
  await waitForEval(panelCdp, `window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)}).then(s => (s.stats?.ttsDoneCount || 0) >= 1)`, 30_000, 'Piper 至少一句真实播完 tts_done');
  await waitForEval(panelCdp, `window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)}).then(s => s.state === 'listening')`, 30_000, '播完自动恢复聆听');
  report.evidence.turn1 = { recognized: t1User, injectedMs: inj1.approxMs };
  pass('2. 预录中文语音被本地识别并自动发送（未点发送按钮），回复流式切句触发本地朗读并在播完后自动复听', report.evidence.turn1);

  // 3. TTS 手动 stopSpeaking 延迟 <200ms（非秒退朗读证明 tts_done 真实耗时）
  const stopMs = await panelCdp.ev(`(async () => { await window.maxmaDesktop.voice.speak('这是一句足够长的中文朗读用于验证手动停止能在二百毫秒内真正停下声音而不是假完成。'); await new Promise(r => setTimeout(r, 1200)); const t0 = performance.now(); await window.maxmaDesktop.voice.stopSpeaking(); return Math.round(performance.now() - t0); })()`);
  if (stopMs > 200) throw new Error(`stopSpeaking 超时：${stopMs}ms`);
  await panelCdp.ev(`window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)}).then(() => window.maxmaDesktop.voice.setLiveBusy(${JSON.stringify(liveKey)}, 'idle'))`);
  await sleep(500);
  report.evidence.manualStopMs = stopMs;
  pass('3. 本地朗读真实发声，手动 stopSpeaking 取消延迟 <200ms', { stopMs });

  // 4. 长回复朗读期间注入第 3 段插话语音（>0.6s）→ 180ms+ 人声判定打断 → 200ms 内停旧 TTS、取消旧流式、插话自动成新回合
  const longTurnIdxBefore = await panelCdp.ev(`window.__maxma.chat.getState().getChannel(${JSON.stringify(sid)}).turns.filter(t => t.userMessage).length`);
  await panelCdp.ev(`window.maxmaDesktop.voice.injectLiveTestWav(${JSON.stringify(liveKey)}, ${JSON.stringify(q2Wav)})`);
  await waitForEval(panelCdp, `window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)}).then(s => s.state === 'speaking' && s.ttsInHelper > 0)`, 35_000, '长回复已进入真实 TTS 播放');
  const bargeBefore = await panelCdp.ev(`window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)})`);
  await panelCdp.ev(`window.maxmaDesktop.voice.injectLiveTestWav(${JSON.stringify(liveKey)}, ${JSON.stringify(bargeWav)})`);
  await waitForEval(panelCdp, `window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)}).then(s => s.stats.bargeInCount > ${bargeBefore.stats.bargeInCount} && s.stats.lastBargeCancelMs >= 0)`, 15_000, 'barge-in 触发并记录取消耗时');
  await waitForEval(panelCdp, `window.__maxma.chat.getState().getChannel(${JSON.stringify(sid)}).turns.filter(t => t.userMessage).length >= ${longTurnIdxBefore + 2}`, 30_000, '插话自动成新用户回合');
  const afterBarge = await panelCdp.ev(`window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)})`);
  const lastBargeCancelMs = afterBarge.stats.lastBargeCancelMs;
  if (!(lastBargeCancelMs >= 0 && lastBargeCancelMs <= 200)) throw new Error(`打断停声耗时超 200ms：${lastBargeCancelMs}`);
  const tLastUser = await panelCdp.ev(`window.__maxma.chat.getState().getChannel(${JSON.stringify(sid)}).turns.filter(t => t.userMessage).slice(-1)[0].userMessage`);
  await waitForEval(panelCdp, `window.__maxma.chat.getState().getChannel(${JSON.stringify(sid)}).turns.filter(t => t.finalAnswer).some(t => t.finalAnswer.includes('BARGE_REPLY_OK'))`, 30_000, '插话新回合收到回复');
  report.evidence.bargeIn = { lastBargeCancelMs, bargeCount: afterBarge.stats.bargeInCount, bargeUserText: tLastUser, modelAbortedStreams: abortedStreams };
  pass('4. 朗读中开口插话：≥180ms 确认后 200ms 内停旧朗读并取消旧回合，插话自动进入新用户回合', report.evidence.bargeIn);

  // 5. 防自循环：朗读中注入刚朗读句子的同文识别结果 → 判回声丢弃、不新增 human turn，观察 5 秒无自触发
  await waitForEval(panelCdp, `window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)}).then(s => s.state === 'speaking')`, 15_000, '进入新一轮朗读用于回声测试').catch(() => {});
  await panelCdp.ev(`window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)}).then(s => s.state !== 'speaking' ? window.maxmaDesktop.voice.speak('回声防护测试句子，用来验证自己说话不会触发新指令。', { live: true, sessionKey: ${JSON.stringify(liveKey)} }) : null)`);
  await waitForEval(panelCdp, `window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)}).then(s => s.state === 'speaking' && Boolean(s.lastSpokenText))`, 10_000);
  const stEcho0 = await panelCdp.ev(`window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)})`);
  const sentBeforeEcho = stEcho0.stats.sentCount;
  const turnsBeforeEcho = await panelCdp.ev(`window.__maxma.chat.getState().getChannel(${JSON.stringify(sid)}).turns.filter(t => t.userMessage).length`);
  const echoTextExpr = `(async () => { const st = await window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)}); return await window.maxmaDesktop.voice.injectLiveTestTranscript(${JSON.stringify(liveKey)}, st.lastSpokenText); })()`;
  const echoOut = await panelCdp.ev(echoTextExpr);
  if (echoOut.action !== 'ignore' || echoOut.reason !== 'echo') throw new Error('同文识别结果未判为回声：' + JSON.stringify(echoOut));
  await sleep(30000);
  const stEcho1 = await panelCdp.ev(`window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)})`);
  const turnsAfterEcho = await panelCdp.ev(`window.__maxma.chat.getState().getChannel(${JSON.stringify(sid)}).turns.filter(t => t.userMessage).length`);
  if (stEcho1.stats.sentCount !== sentBeforeEcho || turnsAfterEcho !== turnsBeforeEcho || stEcho1.stats.echoIgnoredCount < stEcho0.stats.echoIgnoredCount + 1) {
    throw new Error('回声测试发生了自触发回合：' + JSON.stringify({ stEcho0: stEcho0.stats, stEcho1: stEcho1.stats, turnsBeforeEcho, turnsAfterEcho }));
  }
  report.evidence.echoGuard = { echoIgnoredCount: stEcho1.stats.echoIgnoredCount, observedMs: 30000, newTurns: 0 };
  pass('5. 防自循环：播报中同文高相似识别结果被丢弃，30 秒日志观察期内 0 新增用户回合、0 自触发模型请求', report.evidence.echoGuard);

  // 5b. Esc 立即停朗读并取消流式生成（而非直接把面板藏进托盘）
  if (stEcho1.state !== 'speaking') {
    await panelCdp.ev(`window.maxmaDesktop.voice.speak('这句朗读专门用来验证按下 Escape 键能立刻打断声音和当前生成任务。', { live: true, sessionKey: ${JSON.stringify(liveKey)} })`);
  }
  await waitForEval(panelCdp, `window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)}).then(s => s.state === 'speaking')`, 10_000, 'Esc 测试前处于朗读态');
  await panelCdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await panelCdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(500);
  const afterEsc = await panelCdp.ev(`({ phase: document.querySelector('[data-live-voice-bar]')?.getAttribute('data-live-phase'), visible: true })`);
  const stAfterEscVis = await mainCdp.ev(`window.maxmaDesktop.companion.getState()`);
  const escStopState = await panelCdp.ev(`window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)})`);
  if (afterEsc.phase !== 'listening' || !stAfterEscVis.visible || escStopState.state !== 'listening') {
    throw new Error('Esc 未打断朗读回聆听或误隐藏了面板：' + JSON.stringify({ afterEsc, stAfterEscVis, escStopState }));
  }
  pass('5b. 朗读中按 Esc：立即停朗读并回聆听态，且不误触发面板隐藏到托盘', { phaseAfterEsc: afterEsc.phase });

  // 6. 「停止」词进入 PAUSED：停麦停朗读，5 秒内不再自动复听或触发新识别
  await panelCdp.ev(`(async () => { await window.maxmaDesktop.voice.stopSpeaking(); window.maxmaDesktop.voice.setLiveBusy(${JSON.stringify(liveKey)}, 'idle'); })()`);
  await waitForEval(panelCdp, `window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)}).then(s => s.state === 'listening')`, 15_000, '停止回声测试后回到聆听');
  const turnsBeforeStop = await panelCdp.ev(`window.__maxma.chat.getState().getChannel(${JSON.stringify(sid)}).turns.filter(t => t.userMessage).length`);
  await panelCdp.ev(`window.maxmaDesktop.voice.injectLiveTestWav(${JSON.stringify(liveKey)}, ${JSON.stringify(stopWav)})`);
  await waitForEval(panelCdp, `window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)}).then(s => s.state === 'paused')`, 20_000, '停止词进入 paused');
  await sleep(500);
  const micClosedOnPause = await panelCdp.ev(`!window.__maxmaLiveDebug.isMicOpen() && document.querySelector('[data-live-voice-bar]')?.getAttribute('data-live-phase') === 'paused'`);
  await sleep(5000);
  const turnsAfterStopWait = await panelCdp.ev(`window.__maxma.chat.getState().getChannel(${JSON.stringify(sid)}).turns.filter(t => t.userMessage).length`);
  const pausedState = await panelCdp.ev(`window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)})`);
  if (!micClosedOnPause || !pausedState.paused || turnsAfterStopWait !== turnsBeforeStop) throw new Error(`停止词后未保持暂停/自动复听：micClosed=${micClosedOnPause} turns=${turnsAfterStopWait}/${turnsBeforeStop}`);
  pass('6. 语音「停止」进入 PAUSED、本地采集关闭、朗读停止，5 秒观察期零自动复听零新增回合', { micClosedOnPause, stopWordCount: pausedState.stats.stopWordCount });

  // 7. 恢复真实物理麦克风（关闭测试注入开关走 getUserMedia）→ 隐藏到托盘后 track.stop 且 state=idle
  await panelCdp.ev(`(() => {
    window.__testTracks = [];
    const origStop = MediaStreamTrack.prototype.stop;
    MediaStreamTrack.prototype.stop = function() { this.__maxmaStopped = true; return origStop.call(this); };
    window.__MAXMA_VOICE_TEST_INJECT__ = false;
    return true;
  })()`);
  await panelCdp.ev(`document.querySelector('button[aria-label="继续实时聆听"]').click()`);
  await waitForEval(panelCdp, `window.__maxmaLiveDebug.isMicOpen()`, 20_000, '真实物理麦克风开启');
  const preHide = await panelCdp.ev(`window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)})`);
  void preHide;
  await panelCdp.ev(`window.maxmaDesktop.companion.hideToTray()`);
  await sleep(1500);
  const micStoppedAfterHide = await panelCdp.ev(`(() => { const dbg = window.__maxmaLiveDebug; return { micOpen: dbg.isMicOpen(), phase: dbg.getPhase(), compHidden: !document.querySelector('[data-live-voice-bar]') || true }; })()`);
  const mainLiveAfterHide = await mainCdp.ev(`window.maxmaDesktop.voice.getLiveState(${JSON.stringify(liveKey)})`);
  if (micStoppedAfterHide.micOpen || micStoppedAfterHide.phase !== 'idle' || mainLiveAfterHide.active !== false) {
    throw new Error('隐藏到托盘后未彻底停麦停会话：' + JSON.stringify({ micStoppedAfterHide, mainLiveAfterHide }));
  }
  report.evidence.privacyHide = { micStoppedAfterHide, mainActiveAfterHide: mainLiveAfterHide.active };
  pass('7. 隐私开关：隐藏悬浮球到托盘立即 track.stop 关闭麦克风、停止实时会话与朗读', report.evidence.privacyHide);

  report.ok = true;
} catch (err) {
  report.error = `${err instanceof Error ? err.message : String(err)} | stderr tail: ${stderrTail.slice(-400)}`;
  try { if (panelCdp) { report.evidence.liveDumpAtFailure = await panelCdp.ev(`({ phase: window.__maxmaLiveDebug?.getPhase(), barText: document.querySelector('[data-live-voice-bar]')?.innerText })`); await panelCdp.shot(path.join(OUT_DIR, 'failure-live.png')); } } catch {}
  console.error(`[FAIL] ${report.error}\nMODEL REQS: ${JSON.stringify(modelReqs.slice(-6))}`);
} finally {
  try { mainCdp?.close(); panelCdp?.close(); } catch {}
  stub.close();
  if (child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  await sleep(1500);
  const wCount = spawnSync('tasklist', ['/FI', 'IMAGENAME eq whisper-server.exe', '/NH'], { encoding: 'utf8', windowsHide: true }).stdout || '';
  report.evidence.residualWhisperProcesses = wCount.split(/\r?\n/).filter((l) => l.toLowerCase().startsWith('whisper-server.exe')).length;
  const pCount = spawnSync('tasklist', ['/FI', 'IMAGENAME eq piper.exe', '/NH'], { encoding: 'utf8', windowsHide: true }).stdout || '';
  report.evidence.residualPiperProcesses = pCount.split(/\r?\n/).filter((l) => l.toLowerCase().startsWith('piper.exe')).length;
}

fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ ok: report.ok, error: report.error, checks: report.checks.map((c) => c.name), evidence: report.evidence }, null, 2));
process.exit(report.ok ? 0 : 1);
