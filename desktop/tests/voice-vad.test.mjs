import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULTS, Room, SpeechVad, power, resamplePcmTo16k, wave } from '../electron/voice-vad.cjs';

const RATE = 16000;
const BLOCK = RATE / 50 * 2; // 20ms mono 16bit = 640 bytes

function toneBlock(amp, n = Math.sin) {
  const buf = Buffer.alloc(BLOCK);
  for (let i = 0; i < BLOCK / 2; i++) {
    buf.writeInt16LE(Math.round(amp * n(i * 0.05)), i * 2);
  }
  return buf;
}

test('VAD 默认参数对应 100ms 起音、0.8s 停顿与 30s 上限', () => {
  // 起音从 80ms 抬到 100ms：80ms 时一声咳嗽/一次键盘都能单独起一段，空段占了很大比例的误识别。
  assert.equal(DEFAULTS.onsetBlocks * 20, 100);
  assert.equal(DEFAULTS.pauseBlocks * 20, 800);
  assert.equal(DEFAULTS.maxBlocks * 20, 30000);
});

test('连续 4 块尖峰不触发说话，第 5 块才起音且保留预滚缓冲', () => {
  let starts = 0;
  const vad = new SpeechVad({ sampleRate: RATE, onSpeechStart: () => { starts++; } });
  for (let i = 0; i < 20; i++) vad.push(toneBlock(20));
  for (let i = 0; i < 4; i++) vad.push(toneBlock(6000));
  assert.equal(starts, 0);
  vad.push(toneBlock(6000));
  assert.equal(starts, 1);
  assert.ok(vad.parts.length >= 14, '起音后应包含预滚音频');
});

test('风扇底噪抬升 Room 阈值，稳态风扇音不会一直挂着不结束', () => {
  const room = new Room();
  for (let i = 0; i < 200; i++) room.loud(toneBlock(1200));
  assert.ok(room.floor > 500_000, `底噪功率应被抬升，实际 floor=${room.floor}`);
  assert.ok(room.limit > 380 ** 2, '门限随底噪抬升');
});

test('0.8s 句尾停顿吐出有效片段，且句中 0.3s 短暂停顿不断句', () => {
  const utts = [];
  const vad = new SpeechVad({ sampleRate: RATE, pauseBlocks: 40, onUtterance: (u) => utts.push(u) });
  for (let i = 0; i < 40; i++) vad.push(toneBlock(15));
  for (let i = 0; i < 20; i++) vad.push(toneBlock(5000)); // 说话 0.4s
  for (let i = 0; i < 15; i++) vad.push(toneBlock(20));   // 停顿 0.3s
  assert.equal(utts.length, 0);
  for (let i = 0; i < 20; i++) vad.push(toneBlock(5000)); // 继续说
  for (let i = 0; i < 41; i++) vad.push(toneBlock(20));   // 停顿 >0.8s
  assert.equal(utts.length, 1);
  assert.ok(utts[0].meaningful);
  assert.equal(utts[0].wav.readUInt32LE(24), 16000);
});

test('达到 maxBlocks 强制切段；cancel 后不再回调', () => {
  const utts = [];
  const vad = new SpeechVad({ sampleRate: RATE, maxBlocks: 50, pauseBlocks: 40, onUtterance: (u) => utts.push(u) });
  for (let i = 0; i < 60; i++) vad.push(toneBlock(6000));
  assert.equal(utts.length, 1);
  assert.equal(utts[0].reason, 'vad');
  vad.cancel();
  for (let i = 0; i < 200; i++) vad.push(toneBlock(8000));
  assert.equal(utts.length, 1);
});

test('wave 头与 16kHz 重采样字节数正确', () => {
  const pcm = Buffer.alloc(RATE * 6);
  for (let i = 0; i < RATE * 3; i++) pcm.writeInt16LE(i % 100, i * 2);
  const w = wave(pcm, 16000);
  assert.equal(w.toString('ascii', 0, 4), 'RIFF');
  assert.equal(w.length, pcm.length + 44);
  const down = resamplePcmTo16k(pcm, 48000);
  assert.ok(Math.abs(down.length / 2 - RATE) <= 2);
});

test('pauseBlocksFn 动态判停：短句窗 12 块时句尾 240ms 即收尾', () => {
  const utts = [];
  let pause = 40;
  const vad = new SpeechVad({ sampleRate: RATE, pauseBlocks: 40, pauseBlocksFn: () => pause, onUtterance: (u) => utts.push(u) });
  for (let i = 0; i < 40; i++) vad.push(toneBlock(15));
  pause = 12;
  for (let i = 0; i < 20; i++) vad.push(toneBlock(5000));
  for (let i = 0; i < 11; i++) vad.push(toneBlock(15));
  assert.equal(utts.length, 0, '11 块静音（220ms）还不够 12 块窗');
  vad.push(toneBlock(15));
  assert.equal(utts.length, 1, '第 12 块静音（240ms）应判停');
  assert.equal(utts[0].reason, 'vad');
});

test('pauseBlocksFn 返回非法值时回退固定 pauseBlocks，不改变旧行为', () => {
  const utts = [];
  let ret = NaN;
  const vad = new SpeechVad({ sampleRate: RATE, pauseBlocks: 40, pauseBlocksFn: () => ret, onUtterance: (u) => utts.push(u) });
  for (let i = 0; i < 40; i++) vad.push(toneBlock(15));
  for (let i = 0; i < 20; i++) vad.push(toneBlock(5000));
  for (let i = 0; i < 39; i++) vad.push(toneBlock(15));
  assert.equal(utts.length, 0, '非法返回值必须回退 40 块');
  ret = 0;
  vad.push(toneBlock(15));
  assert.equal(utts.length, 1);
});
