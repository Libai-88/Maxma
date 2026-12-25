import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { WhisperService } from '../electron/voice-whisper.cjs';

/** 假 whisper-server 子进程：只需要 exit/error 事件、pid 与 stdin/stderr 存根。 */
function fakeChild() {
  const child = new EventEmitter();
  child.pid = 4242;
  child.stdin = { end() {} };
  child.stderr = new EventEmitter();
  child.kill = () => {};
  return child;
}

/** 建一个「二进制与模型都在」的临时目录，并用注入的 fetch 记录表单，避免真起进程。 */
function makeService() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maxma-whisper-'));
  fs.writeFileSync(path.join(dir, 'whisper-server.exe'), '');
  const modelsDir = path.join(dir, 'models');
  fs.mkdirSync(modelsDir);
  const modelPath = path.join(modelsDir, 'ggml-base-q5_1.bin');
  fs.writeFileSync(modelPath, '');

  const forms = [];
  const fetchImpl = async (url, init) => {
    const body = init?.body;
    if (body && typeof body.get === 'function' && String(url).endsWith('/inference')) {
      forms.push({
        warmup: init.headers && init.headers['x-maxma-warmup'] === '1',
        get: (k) => body.get(k),
      });
    }
    return new Response(JSON.stringify({ text: '好的' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const service = new WhisperService({
    whisperDir: dir,
    modelPath,
    fetchImpl,
    spawnImpl: () => fakeChild(),
    killTree: () => {},
    idleMs: 0,
    startTimeoutMs: 2000,
  });
  return { service, forms, dir };
}

function wav(seconds) {
  const pcm = Buffer.alloc(Math.round(seconds * 16000) * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF'); h.writeUInt32LE(pcm.length + 36, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24); h.writeUInt32LE(16000 * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

test('整句（≥1s）识别带上中文领域 prompt 与 beam_size=2', async () => {
  const { service, forms } = makeService();
  const r = await service.transcribe(wav(2.0), { language: 'zh' });
  assert.equal(r.ok, true);
  const form = forms.filter((f) => !f.warmup).at(-1);
  assert.equal(form.get('beam_size'), '2', '贪心解码对同音词容易走偏，需 2 束');
  assert.match(String(form.get('prompt')), /普通话简体中文/, '整句应有领域偏置 prompt');
  assert.equal(form.get('language'), 'zh');
  assert.equal(form.get('temperature'), '0');
  service.close?.();
});

test('短音频（<1s）不挂 prompt，避免提示词诱发幻觉文本', async () => {
  const { service, forms } = makeService();
  await service.transcribe(wav(0.4), { language: 'zh' });
  const form = forms.filter((f) => !f.warmup).at(-1);
  assert.equal(form.get('prompt'), null);
  assert.equal(form.get('beam_size'), '2');
  service.close?.();
});
