import assert from 'node:assert/strict';
import test from 'node:test';
import { PlaybackEchoReference } from '../electron/voice-playback-echo.cjs';

function waveform(samples, seed) {
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    pcm.writeInt16LE((seed >>> 19) - 4096, i * 2);
  }
  return pcm;
}

test('known playback is detected with device delay and gain, unrelated and mixed speech survive', () => {
  const sampleRate = 24000;
  let now = 1000;
  const reference = new PlaybackEchoReference(() => now);
  const speaker = waveform(sampleRate, 23);
  const input = waveform(sampleRate / 50, 74);
  const echo = Buffer.alloc(input.length);
  const mixed = Buffer.alloc(input.length);
  for (let i = 0; i < input.length; i += 2) {
    const sample = Math.round(speaker.readInt16LE(i + sampleRate / 5 * 2) * 0.6);
    echo.writeInt16LE(sample, i);
    mixed.writeInt16LE(sample + input.readInt16LE(i), i);
  }
  reference.append('test', speaker, sampleRate);
  reference.start('test');
  now += 310;
  assert.equal(reference.isEcho(echo, sampleRate), false, 'one matching frame is ambiguous');
  now += 20;
  assert.equal(reference.isEcho(echo, sampleRate), false, 'a repeated match at the same offset does not advance');
  const frameOffset = sampleRate / 5 * 2 + echo.length;
  for (let i = 0; i < echo.length; i += 2) {
    echo.writeInt16LE(Math.round(speaker.readInt16LE(frameOffset + i) * 0.6), i);
  }
  now += 20;
  assert.equal(reference.isEcho(echo, sampleRate), true);
  assert.equal(reference.isEcho(input, sampleRate), false);
  assert.equal(reference.isEcho(mixed, sampleRate), false);
  reference.done('test');
  now += 1000;
  assert.equal(reference.isEcho(echo, sampleRate), false);
  assert.equal(reference.playing, null);
});
