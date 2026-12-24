import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import {
  downloadModel, verifyModelIntegrity, getModelsStatus, assertSafeRelativePath,
} from '../electron/voice-model-downloader.cjs';
import { extractWhitelistedFromTar, assertSafeTarEntryName } from '../../scripts/prepare-sherpa-runtime.mjs';
import { resolveActiveEngine } from '../electron/voice-asr-sherpa.cjs';

function tmpDir(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'maxma-dl-test-'));
  t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }); } catch { } });
  return d;
}

function makeModelDef(filesSpec, urlsBase) {
  const files = filesSpec.map((f) => ({
    name: f.name,
    bytes: f.bytes,
    sha256: f.sha256,
    urls: f.urls || urlsBase.map((b, i) => `${b}/${encodeURIComponent(f.name)}`),
    _idx: 0,
  }));
  return { id: 'm-one', kind: 'online-paraformer', title: '测试模型', files };
}

test('RT-03 模型下载器路径安全：拒绝 ../、盘符、绝对路径，目录逃逸前 0 次网络请求', async (t) => {
  for (const bad of ['../evil.onnx', 'a/../../b.onnx', 'C:\\evil.onnx', '/abs.onnx', 'a/./b.onnx', '']) {
    assert.throws(() => assertSafeRelativePath(bad), undefined, `应拒绝 ${bad}`);
  }
  assert.equal(assertSafeRelativePath('encoder.int8.onnx'), 'encoder.int8.onnx');
  assert.equal(assertSafeRelativePath('v1/encoder.int8.onnx'), 'v1/encoder.int8.onnx');
  assert.throws(() => assertSafeTarEntryName('pkg/../../evil.dll'), /逃逸/);
  assert.throws(() => assertSafeTarEntryName('C:/evil.dll'));

  // 构造含 ../evil.dll 的 tar header，extractWhitelistedFromTar 必须立即拒绝
  const tar = Buffer.alloc(1024);
  tar.write('../evil.dll', 0, 'utf8');
  tar.write('0000644\0', 100, 'ascii');
  tar.write('0000000\0', 124, 'ascii');
  assert.throws(() => extractWhitelistedFromTar(tar, ['lib/a.dll']), /逃逸/);

  const root = tmpDir(t);
  let fetchCalls = 0;
  const evilModel = {
    id: 'm-one', kind: 'online-paraformer', title: 'evil',
    files: [{ name: '../outside.bin', bytes: 3, sha256: '0'.repeat(64), urls: ['http://127.0.0.1:1/x'] }],
  };
  await assert.rejects(
    () => downloadModel({ model: evilModel, modelsRoot: root, fetchImpl: async () => { fetchCalls++; return new Response('x'); } }),
    (err) => err && err.code === 'unsafe_path',
  );
  assert.equal(fetchCalls, 0, '非法路径必须在发起任何网络请求前被拦截');
  assert.equal(fs.existsSync(path.join(root, 'outside.bin')), false);
});

test('RT-03 下载器：首选源失败自动切备用源并 SHA-256 落盘；损坏源不覆盖已有好模型；断网后原模型仍完整', async (t) => {
  const contentA = Buffer.from('GOOD_MODEL_BYTES_FOR_UNIT_TEST_123456');
  const contentB = Buffer.from('TOKENS_CONTENT_FOR_UNIT_TEST');
  const shaA = crypto.createHash('sha256').update(contentA).digest('hex');
  const shaB = crypto.createHash('sha256').update(contentB).digest('hex');

  const server = http.createServer((req, res) => {
    const u = req.url || '';
    if (u.startsWith('/bad/')) { res.writeHead(500); res.end('primary broken'); return; }
    if (u.endsWith('a.onnx')) { res.writeHead(200); res.end(contentA); return; }
    if (u.endsWith('tokens.txt')) { res.writeHead(200); res.end(contentB); return; }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const urls = (name) => [`${base}/bad/${name}`, `${base}/good/${name}`, `${base}/third/${name}`];

  const root = tmpDir(t);
  const model = makeModelDef([
    { name: 'a.onnx', bytes: contentA.length, sha256: shaA, urls: urls('a.onnx') },
    { name: 'tokens.txt', bytes: contentB.length, sha256: shaB, urls: urls('tokens.txt') },
  ], [base]);

  const progresses = [];
  await downloadModel({ model, modelsRoot: root, onProgress: (p) => progresses.push(p) });
  const v1 = await verifyModelIntegrity(root, model);
  assert.equal(v1.ok, true, JSON.stringify(v1));
  assert.ok(progresses.some((p) => p.mirrorUrl.includes('/good/')), '应记录使用了第二个可用镜像');
  const status = await getModelsStatus(root, { models: [model] });
  assert.equal(status[0].installed, true);

  // 旧模型已可用时，再发起一次「内容错误/SHA 不符」的下载：旧文件绝不能被替换
  const oldA = fs.readFileSync(path.join(root, 'm-one', 'a.onnx'));
  const corruptedServer = http.createServer((_req, res) => { res.writeHead(200); res.end(Buffer.from('EVIL_TAMPERED_BYTES_CORRUPT')); });
  await new Promise((r) => corruptedServer.listen(0, '127.0.0.1', r));
  t.after(() => corruptedServer.close());
  const badBase = `http://127.0.0.1:${corruptedServer.address().port}`;
  const badModel = { ...model, files: model.files.map((f) => ({ ...f, urls: [`${badBase}/${f.name}`] })) };
  await assert.rejects(() => downloadModel({ model: badModel, modelsRoot: root }), /镜像|SHA|校验|字节/);
  const afterBad = fs.readFileSync(path.join(root, 'm-one', 'a.onnx'));
  assert.deepEqual(afterBad, oldA, 'SHA 校验失败绝不能替换已有好模型');
  assert.equal((await verifyModelIntegrity(root, model)).ok, true);

  // 模拟断网/代理黑洞：所有源连接拒绝 → 中文错误，且已下载模型校验仍通过（可离线运行）
  const deadModel = { ...model, files: model.files.map((f) => ({ ...f, urls: ['http://127.0.0.1:1/unreachable'] })) };
  await assert.rejects(() => downloadModel({ model: deadModel, modelsRoot: root }), /所有下载镜像均失败/);
  assert.equal((await verifyModelIntegrity(root, model)).ok, true);
});

test('RT-03 引擎选择回退：默认 whisper；模型未安装或文件缺失时自动回退 whisper 并写明原因', (t) => {
  const root = tmpDir(t);
  const modelsRoot = path.join(root, 'models');
  const settingsFile = path.join(root, 'voice-settings.json');
  const catalog = { models: [{ id: 'para', kind: 'online-paraformer', recommended: true, files: [{ name: 'a.onnx', bytes: 4 }] }] };

  const s0 = resolveActiveEngine({ settingsFile, modelsRoot, catalog });
  assert.equal(s0.engine, 'whisper');

  fs.writeFileSync(settingsFile, JSON.stringify({ asrEngine: 'sherpa-stream', sherpaModelId: 'para' }));
  const s1 = resolveActiveEngine({ settingsFile, modelsRoot, catalog });
  assert.equal(s1.engine, 'whisper');
  assert.equal(s1.fallbackReason, 'model_not_installed');

  fs.mkdirSync(path.join(modelsRoot, 'para'), { recursive: true });
  fs.writeFileSync(path.join(modelsRoot, 'para', 'a.onnx'), Buffer.alloc(4, 7));
  fs.writeFileSync(path.join(modelsRoot, 'para', 'model.json'), JSON.stringify({ sha256Verified: true }));
  const s2 = resolveActiveEngine({ settingsFile, modelsRoot, catalog });
  assert.equal(s2.engine, 'sherpa-stream');
  assert.equal(s2.model.id, 'para');

  // 开关 MAXMA_VOICE_ASR_ENGINE=off 或 whisper 优先
  process.env.MAXMA_VOICE_ASR_ENGINE = 'whisper';
  t.after(() => { delete process.env.MAXMA_VOICE_ASR_ENGINE; });
  assert.equal(resolveActiveEngine({ settingsFile, modelsRoot, catalog }).engine, 'whisper');
});
