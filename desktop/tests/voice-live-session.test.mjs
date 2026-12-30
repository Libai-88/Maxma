import assert from 'node:assert/strict';
import test from 'node:test';

import { LiveVoiceSession, textSimilarity } from '../electron/voice-live-session.cjs';

test('音量只开启识别，确认插话以后才离开播报态', () => {
  const events = [];
  const s = new LiveVoiceSession({ onEvent: (e) => events.push(e) });
  s.start();
  s.onTtsStartedSentence('今天我们来聊一聊天气');
  for (let i = 0; i < 14; i++) assert.equal(s.pushBargeInFrame(true, 20), false); // 280ms
  assert.equal(s.state, 'speaking');
  s.pushBargeInFrame(false, 20); // 中断有声清零
  for (let i = 0; i < 14; i++) s.pushBargeInFrame(true, 20);
  assert.equal(s.state, 'speaking');
  assert.equal(s.pushBargeInFrame(true, 20), true); // 第 15 块 = 300ms
  assert.equal(s.state, 'speaking');
  assert.equal(events.some((e) => e.type === 'interrupt'), false);
  assert.equal(s.confirmBargeIn(), true);
  assert.equal(s.state, 'listening');
  assert.ok(events.some((e) => e.type === 'interrupt' && e.reason === 'barge-in'));
});

test('高相似度回声（同句/仅差标点/包含）被丢弃，不产生新回合', () => {
  const s = new LiveVoiceSession();
  s.start();
  const spoken = '你好，我是 Maxma，很高兴为你服务。';
  s.onTtsStartedSentence(spoken);
  assert.ok(textSimilarity('你好我是Maxma很高兴为你服务', spoken) > 0.75);
  const r1 = s.onTranscript('你好我是Maxma，很高兴为你服务');
  assert.equal(r1.action, 'ignore');
  assert.equal(r1.reason, 'echo');
  assert.equal(s.state, 'speaking');
  // 刚播完 1s 内仍判回声
  s.onTtsAllDone();
  const r2 = s.onTranscript('你好，我是 Maxma！');
  assert.equal(r2.action, 'ignore');
  assert.equal(r2.reason, 'echo');
  // 用户真正说新指令则照常发送
  const r3 = s.onTranscript('帮我把窗口最大化');
  assert.equal(r3.action, 'send');
  assert.equal(r3.text, '帮我把窗口最大化');
  assert.equal(s.state, 'thinking');
});

test('说「停止」进入 paused 后 5 秒内不自动触发识别，直到显式 resume', () => {
  let clock = 10_000;
  const s = new LiveVoiceSession({ now: () => clock });
  s.start();
  const r = s.onTranscript('请立即停止。');
  assert.equal(r.action, 'stop');
  assert.equal(s.state, 'paused');
  clock += 5000;
  assert.equal(s.pushBargeInFrame(true, 20), false);
  assert.equal(s.onTranscript('你好再说一句').action, 'ignore');
  assert.equal(s.state, 'paused');
  s.resume();
  assert.equal(s.state, 'listening');
});

test('空文本/纯噪音与连续启停 10 次状态干净无残留', () => {
  for (let i = 0; i < 10; i++) {
    const s = new LiveVoiceSession();
    s.start();
    s.onTtsStartedSentence('测试句子');
    assert.equal(s.onTranscript('   ').action, 'ignore');
    s.stop();
    assert.equal(s.state, 'idle');
    assert.equal(s.onTranscript('新话').action, 'ignore');
  }
});
