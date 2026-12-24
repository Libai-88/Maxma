#!/usr/bin/env node
/**
 * 一次性/维护用：从 ModelScope 国内源下载三档模型到开发缓存，计算精确 SHA-256 并生成锁定清单。
 * 用法：node scripts/fetch-sherpa-models-pin.mjs --out-dir <缓存目录> [--only <modelId>]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const outIdx = process.argv.indexOf('--out-dir');
const outDir = path.resolve(outIdx >= 0 ? process.argv[outIdx + 1] : 'dist/rt03-models-cache');
fs.mkdirSync(outDir, { recursive: true });

const DEFS = [
  {
    id: 'zipformer-zh-14m', kind: 'online-transducer', title: '轻量流式 Zipformer 14M（约25MB）',
    license: 'Apache-2.0',
    hfRepo: 'csukuangfj/sherpa-onnx-streaming-zipformer-zh-14M-2023-02-23',
    msRepo: 'HZZSCIENCE/sherpa-onnx-streaming-zipformer-zh-14M-2023-02-23',
    files: [
      { name: 'encoder-epoch-99-avg-1.int8.onnx', bytes: 21621684 },
      { name: 'decoder-epoch-99-avg-1.int8.onnx', bytes: 1888682 },
      { name: 'joiner-epoch-99-avg-1.int8.onnx', bytes: 1795562 },
      { name: 'tokens.txt', bytes: 48697 },
    ],
  },
  {
    id: 'paraformer-zh-en-stream', kind: 'online-paraformer', title: '高精度双语流式 Paraformer（约237MB）',
    license: 'Apache-2.0',
    hfRepo: 'csukuangfj/sherpa-onnx-streaming-paraformer-bilingual-zh-en',
    msRepo: 'pengzhendong/sherpa-onnx-streaming-paraformer-bilingual-zh-en',
    files: [
      { name: 'encoder.int8.onnx', bytes: 165462184 },
      { name: 'decoder.int8.onnx', bytes: 71664561 },
      { name: 'tokens.txt', bytes: 75756 },
    ],
  },
  {
    id: 'sensevoice-small-int8', kind: 'offline-sensevoice', title: '高精度 SenseVoice-Small（句末精修，约239MB）',
    license: 'MIT（模型卡 SenseVoice，代码 MIT；详见包内 LICENSE）',
    hfRepo: 'csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17',
    msRepo: 'pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue',
    files: [
      { name: 'model.int8.onnx', bytes: 239233841 },
      { name: 'tokens.txt', bytes: 315894 },
    ],
  },
];

async function download(url, dest, expectedBytes) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(180_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const part = dest + '.part';
  const h = crypto.createHash('sha256');
  let bytes = 0;
  const out = fs.createWriteStream(part);
  try {
    for await (const chunk of res.body) {
      const b = Buffer.from(chunk);
      h.update(b);
      bytes += b.length;
      if (!out.write(b)) await new Promise((r) => out.once('drain', r));
    }
    await new Promise((r, j) => { out.end((e) => (e ? j(e) : r())); });
  } catch (e) {
    await new Promise((r) => out.destroy(r)).catch(() => {});
    fs.rmSync(part, { force: true });
    throw e;
  }
  const sha = h.digest('hex');
  if (expectedBytes && bytes !== expectedBytes) { fs.rmSync(part, { force: true }); throw new Error(`大小不符 ${bytes} != ${expectedBytes}`); }
  fs.renameSync(part, dest);
  return { sha256: sha, bytes };
}

const onlyIdx = process.argv.indexOf('--only');
const only = onlyIdx >= 0 ? process.argv[onlyIdx + 1] : null;
const catalogOut = [];

for (const def of DEFS) {
  if (only && def.id !== only) continue;
  const dir = path.join(outDir, def.id);
  fs.mkdirSync(dir, { recursive: true });
  console.log(`\n[${def.id}] -> ${dir}`);
  const files = [];
  for (const f of def.files) {
    const dest = path.join(dir, f.name);
    const t0 = Date.now();
    const msUrl = `https://modelscope.cn/models/${def.msRepo}/resolve/master/${f.name}`;
    const hfMirrorUrl = `https://hf-mirror.com/${def.hfRepo}/resolve/main/${f.name}`;
    const hfUrl = `https://huggingface.co/${def.hfRepo}/resolve/main/${f.name}`;
    let r, usedUrl = msUrl;
    if (fs.existsSync(dest) && fs.statSync(dest).size === f.bytes) {
      const b = fs.readFileSync(dest);
      r = { sha256: crypto.createHash('sha256').update(b).digest('hex'), bytes: b.length };
      console.log(`  [缓存命中] ${f.name} (${(r.bytes / 1048576).toFixed(1)} MiB) sha256=${r.sha256.slice(0, 12)}...`);
    } else {
      try {
        r = await download(msUrl, dest, f.bytes);
      } catch (e) {
        console.log(`  ModelScope 失败 ${e.message}，切 hf-mirror`);
        r = await download(hfMirrorUrl, dest, f.bytes);
        usedUrl = hfMirrorUrl;
      }
      console.log(`  [下载完成] ${f.name} ${(r.bytes / 1048576).toFixed(1)} MiB in ${((Date.now() - t0) / 1000).toFixed(1)}s sha256=${r.sha256}`);
    }
    files.push({ name: f.name, bytes: r.bytes, sha256: r.sha256, urls: [msUrl, hfMirrorUrl, hfUrl], usedAtPin: usedUrl });
  }
  // 拉取许可证文件（可选辅助）
  let licenseText = '';
  for (const u of [`https://modelscope.cn/models/${def.msRepo}/resolve/master/LICENSE`, `https://hf-mirror.com/${def.hfRepo}/resolve/main/LICENSE`, `https://hf-mirror.com/${def.hfRepo}/raw/main/README.md`]) {
    try {
      const r = await fetch(u, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
      if (r.ok) { licenseText = (await r.text()).slice(0, 8000); break; }
    } catch { /* 下一条 */ }
  }
  if (!licenseText) licenseText = `License: ${def.license}\nSource: https://huggingface.co/${def.hfRepo}\nModelScope mirror: https://modelscope.cn/models/${def.msRepo}\n`;
  fs.writeFileSync(path.join(dir, 'LICENSE'), licenseText, 'utf8');
  catalogOut.push({
    id: def.id, kind: def.kind, title: def.title, license: def.license,
    sourceUrl: `https://huggingface.co/${def.hfRepo}`,
    domesticSourceUrl: `https://modelscope.cn/models/${def.msRepo}`,
    files: files.map(({ name, bytes, sha256, urls }) => ({ name, bytes, sha256, urls })),
  });
}

fs.writeFileSync(path.join(outDir, 'downloaded-lock.json'), JSON.stringify({ models: catalogOut }, null, 2) + '\n');
console.log(`\nLock 文件已写入 ${path.join(outDir, 'downloaded-lock.json')}`);
