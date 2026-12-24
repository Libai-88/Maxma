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
      push(b) { this.pushes.push(b.length); },
      resetSegment() { this.resetCount = (this.resetCount || 0) + 1; },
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

test('实时 barge-in：播报期 <180ms 噪声不打断，≥180ms 人声打断且主进程直接停 TTS 并带打断事件', async () => {
  const { live, s, events, ttsCalls } = setup();
  const r = await live.start({}, { sessionKey: 'live-t1', sampleRate: 48000 }, (_evt, o) => { s.sessionKey = o.sessionKey; return { ok: true }; });
  assert.equal(r.ok, true);
  ttsCalls.stop = 0; // 清零启动清理时的旧朗读停声调用，只统计本次播报期打断
  live.onSpeakText('live-t1', '这是一句正在朗读的长回复。');

  for (let i = 0; i < 8; i++) live.pushPcm(s, loudBlock()); // 160ms
  assert.equal(ttsCalls.stop, 0, '160ms 噪声不得打断');
  assert.equal(s.vad.pushes.length, 0, '播报期未确认插话前不向主 VAD 灌入回声');
  live.pushPcm(s, quietBlock());
  for (let i = 0; i < 5; i++) live.pushPcm(s, loudBlock()); // 重置后再累计 100ms
  assert.equal(ttsCalls.stop, 0);
  for (let i = 0; i < 5; i++) live.pushPcm(s, loudBlock()); // 累计 200ms ≥180ms

  assert.equal(ttsCalls.stop, 1, '确认真人插话后主进程立即停 TTS');
  assert.equal(live.getState('live-t1').state, 'listening');
  assert.equal(live.getState('live-t1').stats.bargeInCount, 1);
  assert.ok(events.some((e) => e.liveInterrupt === true && e.state === 'listening'), '广播打断事件供渲染层 cancel 旧回合');
  assert.ok(s.vad.pushes.length >= 10, '插话环形缓冲回灌给主 VAD 防吞首字');
  await live.stopAll();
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
