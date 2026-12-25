/**
 * dev-install-voice-models.mjs — 开发阶段把可选 ASR 模型装到指定目录（复用生产下载器，不另写一套）。
 *
 * 用法：
 *   node scripts/dev-install-voice-models.mjs --out D:\Maxma\voice-models [--only paraformer-zh-en-stream,zipformer-zh-14m]
 *
 * 走的是出厂代码同一条路径（voice-model-downloader.cjs → .part → 字节+SHA256 → 原子 rename），
 * 因此跑通它等于验证了应用内「一键下载」的真实可用性。
 */
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');

const dl = require(path.join(repoRoot, 'desktop', 'electron', 'voice-model-downloader.cjs'));

function argOf(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const outDir = path.resolve(argOf('out', path.join(repoRoot, 'dist', 'voice-models-dev')));
const only = argOf('only', '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const bundleDir = path.join(repoRoot, 'resources');
const catalog = dl.loadCatalog(bundleDir);
const models = (catalog.models || catalog).filter((m) => (only.length ? only.includes(m.id) : true));

fs.mkdirSync(outDir, { recursive: true });
console.log(`[models] 目标目录：${outDir}`);
console.log(`[models] 待安装：${models.map((m) => m.id).join(', ')}`);

const fmtMb = (n) => `${(n / 1048576).toFixed(1)}MB`;

for (const model of models) {
  const total = model.files.reduce((s, f) => s + f.bytes, 0);
  const t0 = Date.now();
  let lastLog = 0;
  let lastBytes = 0;
  let lastT = t0;
  console.log(`\n[models] === ${model.id}（${model.title || ''}，${fmtMb(total)}）===`);
  try {
    const res = await dl.downloadModel({
      model,
      modelsRoot: outDir,
      onProgress: (p) => {
        const now = Date.now();
        if (now - lastLog < 900) return;
        lastLog = now;
        const done = p.bytesDone || 0;
        const pct = total ? Math.min(100, Math.round((done / total) * 100)) : 0;
        const speed = now > lastT ? (done - lastBytes) / ((now - lastT) / 1000) : 0;
        lastBytes = done;
        lastT = now;
        const eta = speed > 1024 ? Math.round((total - done) / speed) : -1;
        console.log(
          `[models]   ${String(pct).padStart(3)}% ${fmtMb(done)}/${fmtMb(total)} ` +
            `${(speed / 1048576).toFixed(2)}MB/s` +
            (eta >= 0 ? ` 剩余 ${eta}s` : '') +
            (p.fileName ? ` · ${p.fileName}(${p.fileIndex + 1}/${p.totalFiles})` : '') +
            (p.mirrorUrl ? ` · ${new URL(p.mirrorUrl).host}` : ''),
        );
      },
    });
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`[models] ✅ ${model.id} 完成，耗时 ${secs}s，校验：${res.ok ? 'SHA-256 通过' : JSON.stringify(res)}`);
  } catch (err) {
    console.error(`[models] ❌ ${model.id} 失败：${err.code || ''} ${err.message}`);
    process.exitCode = 1;
  }
}

const status = await dl.getModelsStatus(outDir, catalog);
const rows = (status.models || []).map((m) => ({ id: m.id, installed: m.installed }));
console.log('\n[models] 状态汇总：');
for (const r of rows) console.log(`  ${r.installed ? '✅' : '❌'} ${r.id}`);
