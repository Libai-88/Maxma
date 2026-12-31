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

test('本地动作等待期间仍接收下一句，晚到的旧动作结果不触发播报或模型重发', async () => {
  const { live, s, events, ttsCalls } = setup();
  await live.start({}, { sessionKey: s.sessionKey }, (_e, o) => ({ ok: true, sessionKey: o.sessionKey }));
  let resolveAction;
  live.setDesktopOpener(() => new Promise((resolve) => { resolveAction = resolve; }));
  const privateAction = live.handleTranscript(s, '打开记事本', true, '');
  assert.ok(events.some((event) => event.liveAction === 'local-start'));
  const next = await live.handleTranscript(s, '现在帮我整理一下会议纪要', true, '');
  assert.equal(next.action, 'send');
  resolveAction({ opened: 'notepad.exe' });
  assert.equal((await privateAction).action, 'ignore');
  assert.deepEqual(ttsCalls.speak, []);
  assert.equal(events.filter((event) => event.liveAction === 'send').length, 1);
  await live.stopAll();
});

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

test('本地按键直通：「往下翻页」「复制」直接走原生 press 并朗读确认，0 模型回合；缺执行器回退 Agent', async () => {
  const { live, s, events, ttsCalls } = setup();
  await live.start({}, { sessionKey: 'live-fi' }, (_e, o) => ({ ok: true, sessionKey: o.sessionKey }));
  // 没接 keyRunner：按键类意图必须回退 Agent，不能静默丢弃
  const noRunner = await live.handleTranscript(s, '往下翻页', true, '');
  assert.equal(noRunner.action, 'send');

  const pressed = [];
  live.setDesktopKeyRunner(async (keys) => { pressed.push(keys); return { pressed: keys.join('+') }; });
  const r = await live.handleTranscript(s, '往下翻页。', true, '');
  assert.equal(r.action, 'local-handled');
  assert.deepEqual(pressed, [['pagedown']]);
  assert.equal(r.confirmText, '已往下翻页');
  assert.equal(live.getState('live-fi').stats.sentCount, 1, '只有无执行器那次走了 send');
  assert.ok(ttsCalls.speak.includes('已往下翻页'));
  assert.ok(events.some((e) => e.liveAction === 'local-handled' && e.confirmText === '已往下翻页'));

  // 执行器报失败 → 说失败话术，而不是谎报成功
  const { live: live2, s: s2, ttsCalls: tts2 } = setup();
  await live2.start({}, { sessionKey: 'live-fi' }, (_e, o) => ({ ok: true, sessionKey: o.sessionKey }));
  live2.setDesktopKeyRunner(async () => ({ ok: false }));
  const bad = await live2.handleTranscript(s2, '复制', true, '');
  assert.equal(bad.action, 'local-handled');
  assert.equal(bad.confirmText, '这个操作没成功，请再说一次');
  assert.ok(tts2.speak.includes('这个操作没成功，请再说一次'));
  await live.stopAll();
  await live2.stopAll();
});
