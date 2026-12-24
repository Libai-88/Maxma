import assert from 'node:assert/strict';
import test from 'node:test';
import { createLiveController } from '../electron/voice-live-controller.cjs';

function setup() {
  const s = { sessionKey: 'live-fi', sampleRate: 48000, sender: null, closed: false, vad: { pushes: [], push() {}, resetSegment() {} } };
  const ttsCalls = { speak: [], stop: 0 };
  const events = [];
  const tts = { queue: [], inHelper: 0, pumping: false, async speak(t) { ttsCalls.speak.push(t); return { ok: true }; }, async stopSpeaking() { ttsCalls.stop++; return { ok: true }; } };
  const live = createLiveController({ tts, emitSession: (_s, p) => events.push(p), closeSession: () => {}, getSession: () => s });
  return { live, s, events, ttsCalls };
}

test('本地快速打开应用：「打开记事本」直接走原生 open_app 并朗读确认，0 模型回合（sentCount=0、不走 send）', async () => {
  const { live, s, events, ttsCalls } = setup();
  await live.start({}, { sessionKey: 'live-fi' }, (_e, o) => ({ ok: true, sessionKey: o.sessionKey }));
  const opened = [];
  live.setDesktopOpener(async (key) => { opened.push(key); return { opened: 'notepad.exe' }; });
  const r = await live.handleTranscript(s, '帮我打开一下记事本。', true, '');
  assert.equal(r.action, 'local-handled');
  assert.deepEqual(opened, ['notepad']);
  assert.equal(live.getState('live-fi').stats.sentCount, 0, '本地快速命令不得触发 LLM chat.send');
  assert.equal(live.getState('live-fi').stats.localFastPathCount, 1);
  assert.ok(live.getState('live-fi').stats.lastLocalExecMs >= 0);
  assert.deepEqual(ttsCalls.speak, ['已为你打开记事本']);
  assert.ok(!events.some((e) => e.liveAction === 'send'));
  assert.ok(events.some((e) => e.liveAction === 'local-handled' && e.confirmText === '已为你打开记事本'));

  // 复合指令不命中本地快速通道 → 走常规 Agent send
  live.setDesktopOpener(async (key) => { opened.push(key); return { opened: 'notepad.exe' }; });
  const complex = await live.handleTranscript(s, '打开记事本然后输入一句话', true, '');
  assert.equal(complex.action, 'send');
  assert.equal(opened.length, 1, '复合指令不应触发本地直接 open_app');
  await live.stopAll();
});

test('MAXMA_VOICE_FAST_INTENT=off 关闭本地快速通道并回退 LLM；无桌面控制开关时自动回退 LLM', async () => {
  const { live, s } = setup();
  await live.start({}, { sessionKey: 'live-fi' }, (_e, o) => ({ ok: true, sessionKey: o.sessionKey }));
  // 未设置 desktopOpener → 直接回退 send
  const noOpener = await live.handleTranscript(s, '打开记事本', true, '');
  assert.equal(noOpener.action, 'send');

  const prev = process.env.MAXMA_VOICE_FAST_INTENT;
  process.env.MAXMA_VOICE_FAST_INTENT = 'off';
  try {
    const opened = [];
    live.setDesktopOpener(async (key) => { opened.push(key); return { opened: 'notepad.exe' }; });
    const r = await live.handleTranscript(s, '打开记事本', true, '');
    assert.equal(r.action, 'send');
    assert.equal(opened.length, 0);
  } finally {
    if (prev === undefined) delete process.env.MAXMA_VOICE_FAST_INTENT; else process.env.MAXMA_VOICE_FAST_INTENT = prev;
  }
  await live.stopAll();
});
