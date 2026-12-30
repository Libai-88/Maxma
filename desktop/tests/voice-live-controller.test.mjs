import assert from 'node:assert/strict';
import test from 'node:test';
import { createLiveController } from '../electron/voice-live-controller.cjs';

function makeFakeSession(sessionKey) {
  const pushed = [];
  return {
    sessionKey,
    sampleRate: 48000,
    sender: null,
    closed: false,
    pausedByLive: false,
    liveRing: [],
    vad: {
      pushes: [],
      room: { limit: 380 * 380 },
      push(b) { this.pushes.push(b.length); this.active = true; },
      resetSegment() { this.resetCount = (this.resetCount || 0) + 1; this.active = false; },
      cancel() {},
    },
    pushed,
  };
}

function setup() {
  const events = [];
  const s = makeFakeSession('live-t1');
  const ttsCalls = { stop: 0 };
  const tts = {
    queue: [],
    inHelper: 1,
    pumping: false,
    async stopSpeaking() { ttsCalls.stop++; this.queue = []; this.inHelper = 0; return { ok: true }; },
  };
  const live = createLiveController({
    tts,
    emitSession: (_s, payload) => events.push(payload),
    closeSession: () => { s.closed = true; },
    getSession: () => s,
  });
  return { live, s, events, tts, ttsCalls };
}

const loudBlock = () => { const b = Buffer.alloc(960 * 2); for (let i = 0; i < 960; i++) b.writeInt16LE(8000, i * 2); return b; };
const quietBlock = () => Buffer.alloc(960 * 2);

test('实时插话：持续有声只启动识别，回声保留播报，真人句子使主进程停 TTS', async () => {
  const { live, s, events, ttsCalls } = setup();
  const r = await live.start({}, { sessionKey: 'live-t1', sampleRate: 48000 }, (_evt, o) => { s.sessionKey = o.sessionKey; return { ok: true }; });
  assert.equal(r.ok, true);
  ttsCalls.stop = 0; // 清零启动清理时的旧朗读停声调用，只统计本次播报期打断
  live.onSpeakText('live-t1', '这是一句正在朗读的长回复。');

  for (let i = 0; i < 5; i++) live.pushPcm(s, loudBlock());
  assert.equal(ttsCalls.stop, 0, '短促噪声不得打断');
  assert.equal(s.vad.pushes.length, 0, '播报期未确认插话前不向主 VAD 灌入回声');
  for (let i = 0; i < 5; i++) live.pushPcm(s, quietBlock());
  for (let i = 0; i < 5; i++) live.pushPcm(s, loudBlock());
  assert.equal(ttsCalls.stop, 0);
  live.pushPcm(s, loudBlock()); // 120ms 持续有声仅开启识别

  assert.equal(ttsCalls.stop, 0, '连续有声仍可能来自扬声器');
  assert.equal(live.getState('live-t1').state, 'speaking');
  assert.ok(s.vad.pushes.length >= 6, '候选音频保留开头');
  const candidate = s.bargeCandidate;
  for (const [sample, usable, reason] of [['正在朗读', true, 'echo'], ['嗯', true, 'probe'], ['', false, 'probe']]) {
    const result = await live.handleTranscript(s, sample, usable, '', { bargeCandidate: candidate });
    assert.equal(result.reason, reason);
    assert.equal(ttsCalls.stop, 0);
    assert.equal(live.getState('live-t1').state, 'speaking');
  }
  const actual = await live.handleTranscript(s, '换一个例子吧', true, '', { bargeCandidate: candidate });
  assert.equal(actual.action, 'send');
  assert.equal(ttsCalls.stop, 1, '确认真人插话后主进程立即停 TTS');
  assert.equal(live.getState('live-t1').state, 'thinking');
  assert.equal(live.getState('live-t1').stats.bargeInCount, 1);
  assert.ok(events.some((e) => e.liveInterrupt === true && e.state === 'listening'), '广播打断事件供渲染层 cancel 旧回合');
  await live.stopAll();
});

test('插话在流式识别期间停播一次，句中停顿保持拾音，只有完整句才发送', async () => {
  const { live, s, events, ttsCalls } = setup();
  await live.start({}, { sessionKey: 'live-t1' }, () => ({ ok: true }));
  ttsCalls.stop = 0;
  live.onSpeakText('live-t1', '接下来把这份材料分成三个部分，先回顾背景。');
  for (let i = 0; i < 6; i++) live.pushPcm(s, loudBlock());
  for (const partial of ['嗯啊', '这份才料', '分成三个部分', '请帮']) live.handleBargePartial(s, partial);
  assert.equal(ttsCalls.stop, 0);
  live.handleBargePartial(s, '请帮我换');
  assert.equal(ttsCalls.stop, 1);
  assert.equal(live.getState('live-t1').state, 'listening');
  assert.equal(s.bargeCandidate.confirmed, true);
  for (let i = 0; i < 27; i++) live.pushPcm(s, quietBlock());
  live.handleBargePartial(s, '请帮我换一个例子');
  assert.equal(events.filter(e => e.liveAction === 'send').length, 0);
  assert.equal(ttsCalls.stop, 1);
  const final = await live.handleTranscript(s, '请帮我换一个例子。', true, '', { bargeCandidate: s.bargeCandidate });
  assert.equal(final.action, 'send');
  assert.equal(events.filter(e => e.liveAction === 'send').length, 1);
  assert.equal(ttsCalls.stop, 1);
});

test('匹配到扬声器且没有前景人声时，不把带错字的回声当作插话', async () => {
  const { live, s, events, ttsCalls } = setup();
  await live.start({}, { sessionKey: 'live-t1' }, () => ({ ok: true }));
  ttsCalls.stop = 0;
  live.onSpeakText('live-t1', '等一下会有字幕。接下来先看左边。');
  s.bargeCandidate = { spoken: ['等一下会有字幕。接下来先看左边。'], heardPlayback: true };
  for (const text of ['等一下', '重心', '重心那个脑袋', '重心那个脑袋不停']) live.handleBargePartial(s, text);
  assert.equal((await live.handleTranscript(s, '重心那个脑袋不停', true, '', { bargeCandidate: s.bargeCandidate })).reason, 'probe');
  assert.equal(ttsCalls.stop, 0);
  assert.ok(!events.some(event => event.liveAction === 'send'));
});

test('防自循环：播报中返回与朗读句高相似文本判回声忽略且不发送；普通新指令正常 send', async () => {
  const { live, s, events } = setup();
  await live.start({}, { sessionKey: 'live-t1' }, (_evt, o) => { s.sessionKey = o.sessionKey; return { ok: true }; });
  live.onSpeakText('live-t1', '今天天气晴朗，适合出去散步。');
  const echo = await live.handleTranscript(s, '今天天气晴朗适合出去散步', true, '');
  assert.equal(echo.action, 'ignore');
  assert.equal(echo.reason, 'echo');
  assert.equal(live.getState('live-t1').state, 'speaking', '回声丢弃后原朗读状态不被打断');

  const fresh = await live.handleTranscript(s, '帮我查一下明天的会议安排', true, '');
  assert.equal(fresh.action, 'send');
  assert.equal(live.getState('live-t1').state, 'thinking');
  assert.ok(events.some((e) => e.kind === 'final' && e.liveAction === 'ignore' && e.reason === 'echo'));
  await live.stopAll();
});

test('播报里读到「停止」以及跨句回声时保持播报；真实停止指令才关麦', async () => {
  const { live, s, ttsCalls } = setup();
  await live.start({}, { sessionKey: 'live-t1' }, () => ({ ok: true }));
  ttsCalls.stop = 0;
  live.onSpeakText('live-t1', '先按暂停再检查设置。');
  live.onSpeakText('live-t1', '最后按保存确认。');
  for (const echo of ['暂停', '检查设置最后按保存']) {
    assert.equal((await live.handleTranscript(s, echo, true, '')).reason, 'echo');
    assert.equal(ttsCalls.stop, 0);
  }
  assert.equal((await live.handleTranscript(s, '请立即停止', true, '')).action, 'stop');
  assert.equal(live.getState('live-t1').state, 'paused');
  assert.equal(ttsCalls.stop, 1);
  await live.stopAll();
});

test('积压的朗读队列不会覆盖正在播放的回声参照', async () => {
  const { live, s, ttsCalls } = setup();
  await live.start({}, { sessionKey: 'live-t1' }, () => ({ ok: true }));
  ttsCalls.stop = 0;
  live.onSpeakText('live-t1', '本句正在从扬声器播放', 'audible');
  for (let i = 0; i < 10; i++) live.onSpeakText('live-t1', `后续句子 ${i}`, `pending-${i}`);
  live.onTtsEvent({ type: 'first_chunk', tag: 'audible' });
  assert.equal((await live.handleTranscript(s, '正在从扬声器播放', true, '')).reason, 'echo');
  assert.equal(ttsCalls.stop, 0);
  await live.stopAll();
});

test('MAXMA_LIVE_VOICE=off 时拒绝启动实时聆听并返回明确原因', async () => {
  const prev = process.env.MAXMA_LIVE_VOICE;
  process.env.MAXMA_LIVE_VOICE = 'off';
  try {
    const { live } = setup();
    const r = await live.start({}, { sessionKey: 'live-off' }, () => ({ ok: true }));
    assert.equal(r.ok, false);
    assert.match(r.message, /MAXMA_LIVE_VOICE=off/);
  } finally {
    if (prev === undefined) delete process.env.MAXMA_LIVE_VOICE; else process.env.MAXMA_LIVE_VOICE = prev;
  }
});

test('停止词同音容错：「请立集停止播放」判停止，人名「彭智」与含“停止”的长句不误停', async () => {
  const { LiveVoiceSession } = await import('../electron/voice-live-session.cjs');
  const ls = new LiveVoiceSession();
  assert.equal(ls.isStopPhrase('请立集停止播放。'), true);
  assert.equal(ls.isStopPhrase('彭智。'), false);
  assert.equal(ls.isStopPhrase('今天我们讨论停止按钮的设计规范'), false);
});

test('「停止」词进入 paused 并停止 VAD 输入，resumePaused 后恢复聆听', async () => {
  const { live, s, ttsCalls } = setup();
  await live.start({}, { sessionKey: 'live-t1' }, (_evt, o) => { s.sessionKey = o.sessionKey; return { ok: true }; });
  await live.handleTranscript(s, '停止。', true, '');
  assert.equal(live.getState('live-t1').state, 'paused');
  assert.equal(live.getState('live-t1').paused, true);
  live.pushPcm(s, loudBlock());
  assert.equal(s.vad.pushes.length, 0, 'paused 后不再向 VAD 送音频');

  const r = live.resumePaused('live-t1');
  assert.equal(r.ok, true);
  assert.equal(live.getState('live-t1').state, 'listening');
  assert.ok(ttsCalls.stop >= 1);
  await live.stopAll();
});
