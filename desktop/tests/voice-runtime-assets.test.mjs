import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

import { readZipEntries, verifyFile } from '../../scripts/prepare-voice-runtime.mjs';
import { WhisperService } from '../electron/voice-whisper.cjs';

function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const data = Buffer.from(e.data);
    const crc = 0x12345678;
    const comp = zlib.deflateRawSync(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(8, 8); lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10); cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(((e.mode || 0o100644) << 16) >>> 0, 38); cd.writeUInt32LE(offset, 42);
    locals.push(lh, name, comp);
    centrals.push(cd, name);
    offset += 30 + name.length + comp.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

test('安全 ZIP 读取拒绝 ../ 越界条目与符号链接', () => {
  assert.throws(() => readZipEntries(makeZip([{ name: '../escape.dll', data: 'x' }])), /越界/);
  assert.throws(() => readZipEntries(makeZip([{ name: 'C:/evil.dll', data: 'x' }])), /越界/);
  assert.throws(() => readZipEntries(makeZip([{ name: 'link.dll', data: 'x', mode: 0o120777 }])), /符号链接/);
  const ok = readZipEntries(makeZip([{ name: 'Release/ok.dll', data: 'hello' }]));
  assert.equal(ok[0].data.toString(), 'hello');
});

test('verifyFile 拒绝被改动一个字节的资产', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-asset-test-'));
  try {
    const f = path.join(dir, 'model.bin');
    const content = Buffer.from('voice-model-payload-1234567890');
    fs.writeFileSync(f, content);
    const sha = crypto.createHash('sha256').update(content).digest('hex');
    assert.equal(verifyFile(f, { size: content.length, sha256: sha }).ok, true);
    const bad = Buffer.from(content); bad[5] ^= 1;
    fs.writeFileSync(f, bad);
    const check = verifyFile(f, { size: content.length, sha256: sha });
    assert.equal(check.ok, false);
    assert.equal(check.reason, 'sha256');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WhisperService 串行单飞、预览忙时跳过、超时不泄漏', async () => {
  const events = [];
  let resolvers = [];
  const fakeFetch = async (url, init = {}) => {
    if (url.endsWith('/health')) return { ok: true, json: async () => ({ status: 'ok' }) };
    if (init.headers && init.headers['x-maxma-warmup'] === '1') {
      return { ok: true, json: async () => ({ text: '' }) };
    }
    events.push({ url, body: init.body });
    return new Promise((resolve, reject) => {
      resolvers.push(() => resolve({ ok: true, json: async () => ({ text: `结果${resolvers.length}` }) }));
      if (init.signal) init.signal.addEventListener('abort', () => reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })));
    });
  };
  const fakeChild = { pid: 4242, exitCode: null, stdin: { end() {}, on() {} }, kill() { this.exitCode = 0; if (this._exit) { const cb = this._exit; this._exit = null; cb(0); } }, once(ev, cb) { if (ev === 'exit') this._exit = cb; }, on() {} };
  const service = new WhisperService({
    whisperDir: path.join(REPO_ROOT, 'dist/electron-runtime/whisper'),
    modelPath: path.join(REPO_ROOT, 'scripts/fixtures/voice-zh-short.wav'),
    fetchImpl: fakeFetch,
    spawnImpl: () => fakeChild,
    idleMs: 0,
    startTimeoutMs: 2000,
  });
  const waitFor = async (pred, ms = 2000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (pred()) return;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error('waitFor 超时');
  };

  const p1 = service.transcribe(Buffer.alloc(4000, 1), { language: 'zh' });
  const p2 = service.transcribe(Buffer.alloc(4000, 2), { language: 'zh' });
  await waitFor(() => service.inflight === 1 && resolvers.length === 1);
  const prev = await service.transcribePreview(Buffer.alloc(4000, 3));
  assert.equal(prev.skipped, true);
  resolvers.shift()();
  await waitFor(() => resolvers.length >= 1);
  resolvers.shift()();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  await service.stop();
  assert.equal(service.child, null);

  // 超时映射 asr_timeout
  const slowService = new WhisperService({
    whisperDir: service.whisperDir,
    modelPath: service.modelPath,
    fetchImpl: async (url, init = {}) => {
      if (url.endsWith('/health')) return { ok: true };
      if (init.headers?.['x-maxma-warmup']) return { ok: true, json: async () => ({}) };
      return new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('t'), { name: 'TimeoutError' }))));
    },
    spawnImpl: () => ({ ...fakeChild, pid: 4243, kill() {} }),
    idleMs: 0,
    inferenceTimeoutMs: 40,
  });
  const timeoutRes = await slowService.transcribe(Buffer.alloc(4000, 9));
  assert.equal(timeoutRes.ok, false);
  assert.equal(timeoutRes.code, 'asr_timeout');
  await slowService.stop();
});
