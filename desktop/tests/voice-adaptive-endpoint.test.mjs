import assert from 'node:assert/strict';
import test from 'node:test';
import { pickPauseBlocks } from '../electron/voice-service.cjs';
import { SpeechVad } from '../electron/voice-vad.cjs';

test('实时语音给换气留足 1 秒，即使当前字幕已经像一句完整的话', () => {
  const clauses = ['打开记事本', '往下翻页。', '我想把', '没问题。', ''];
  for (const partialText of clauses) {
    assert.equal(pickPauseBlocks({ streamLive: true, partialText }), 50);
  }
});

test('完整的停止指令可以提前确认，播报试听和输入框听写保持基准窗', () => {
  assert.equal(pickPauseBlocks({ baseBlocks: 50, streamLive: true, partialText: '请立即停止。' }), 34);
  assert.equal(pickPauseBlocks({ baseBlocks: 50, streamLive: true, partialText: '请停止播放', probing: true }), 50);
  assert.equal(pickPauseBlocks({ baseBlocks: 20, streamLive: false, partialText: '请立即停止' }), 20);
});

test('实际 VAD 在插话让声后保留 1.2 秒的句中停顿，续说后只定稿一次', () => {
  const segments = [];
  const vad = new SpeechVad({
    sampleRate: 16000,
    pauseBlocksFn: () => pickPauseBlocks({ streamLive: true, yielded: true, partialText: '帮我整理一下' }),
    onUtterance: (utterance) => segments.push(utterance),
  });
  const loud = Buffer.alloc(vad.blockBytes);
  for (let offset = 0; offset < loud.length; offset += 2) loud.writeInt16LE(5000, offset);
  const silence = Buffer.alloc(vad.blockBytes);
  for (let i = 0; i < 12; i++) vad.push(loud);
  for (let i = 0; i < 60; i++) vad.push(silence);
  assert.deepEqual(segments, []);
  for (let i = 0; i < 12; i++) vad.push(loud);
  for (let i = 0; i < 79; i++) vad.push(silence);
  assert.deepEqual(segments, []);
  vad.push(silence);
  assert.equal(segments.length, 1);
});
