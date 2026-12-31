import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { extractPcmFromWav, resolveTestWav, upsamplePcm } from '../electron/voice-service.cjs';
import { wave } from '../electron/voice-vad.cjs';
import { WhisperService } from '../electron/voice-whisper.cjs';
import { PiperTtsService } from '../electron/voice-tts.cjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURE = path.join(ROOT, 'scripts', 'fixtures', 'voice-zh-short.wav');

test('停止播放能唤醒占满播放槽的旧队列，下一句不等旧槽位超时', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maxma-tts-stop-'));
  let acknowledgeStop;
  const helperClient = {
    onEvent: () => () => {},
    request: () => new Promise(resolve => { acknowledgeStop = resolve; }),
  };
  const tts = new PiperTtsService({ ttsDir: tempDir, tempDir, helperClient, stream: false });
  t.after(() => { fs.rmSync(tempDir, { recursive: true, force: true }); });
  tts.available = () => true;
  const played = [];
  tts._pumpWavItem = async (item) => { played.push(item.text); };
  tts.inHelper = 2;
  await tts.speak('旧句');
  assert.equal(tts._slotWaiters.length, 1);
  const stopping = tts.stopSpeaking();
  await tts.speak('新句');
  assert.deepEqual(played, []);
  acknowledgeStop({ ok: true });
  await stopping;
  assert.deepEqual(played, ['新句']);
  assert.equal(tts._slotWaiters.length, 0);
});

test('resolveTestWav 在打包态强制忽略环境变量（安全红线）', () => {
  assert.equal(resolveTestWav({ isPackaged: true, envValue: FIXTURE }), null);
  assert.equal(resolveTestWav({ isPackaged: false, envValue: FIXTURE }), path.resolve(FIXTURE));
  assert.equal(resolveTestWav({ isPackaged: false, envValue: path.join(ROOT, 'not-exist.wav') }), null);
});

test('extractPcmFromWav 从 fmt 块读取真实采样率且提取正确长度 PCM', () => {
  for (const rate of [16000, 22050, 48000]) {
    const pcm = Buffer.alloc(rate * 2);
    for (let i = 0; i < rate; i++) pcm.writeInt16LE((i * 37) % 1000, i * 2);
    const wav = wave(pcm, rate);
    const out = extractPcmFromWav(wav);
    assert.equal(out.sampleRate, rate);
    assert.equal(out.pcm.length, pcm.length);
    assert.equal(out.pcm.readInt16LE(10), pcm.readInt16LE(10));
  }
});

test('upsamplePcm 16k→48k 长度约 3 倍且 16k 恒等', () => {
  const pcm = Buffer.alloc(3200);
  assert.equal(upsamplePcm(pcm, 16000, 16000).length, 3200);
  const up = upsamplePcm(pcm, 16000, 48000);
  assert.ok(Math.abs(up.length / 2 - 4800) <= 2);
});

test('模型文件缺失时 WhisperService 返回明确 model_missing 错误码', async () => {
  const s = new WhisperService({
    whisperDir: path.join(ROOT, 'dist', 'electron-runtime', 'whisper'),
    modelPath: path.join(ROOT, 'scripts', 'fixtures', 'definitely-missing-model.bin'),
    idleMs: 0,
  });
  const r = await s.transcribe(Buffer.alloc(8000, 1));
  assert.equal(r.ok, false);
  assert.equal(r.code, 'model_missing');
  await s.stop();
});
