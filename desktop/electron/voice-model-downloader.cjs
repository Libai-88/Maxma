/**
 * voice-model-downloader.cjs — 流式/离线 ASR 模型按需下载与完整性校验。
 *  - 源顺序由 catalog 内 files[].urls 决定（ModelScope 国内 CDN 优先，hf-mirror 与官方 HF 兜底）；
 *  - 每个文件先下到 .part，字节数 + SHA-256 双校验通过后才原子 rename 替换目标文件，失败绝不破坏已装旧模型；
 *  - 路径严格限制在 modelsRoot 内，拒绝绝对路径 / 盘符 / .. 段（防目录逃逸与 tar/zip 类遍历）；
 *  - 下载完成写 model.json 与 LICENSE；只有全部文件通过 SHA-256 且 model.json 存在才认定 installed=true。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const shaCache = new Map(); // `${filePath}|${size}|${mtimeMs}` -> sha256

function safeId(id) {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,64}$/.test(id)) throw Object.assign(new Error(`非法模型 ID：${id}`), { code: 'invalid_args' });
  return id;
}

function assertSafeRelativePath(rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\0') || /^[a-zA-Z]:/.test(rel) || rel.startsWith('/') || rel.startsWith('\\')) {
    throw Object.assign(new Error(`非法模型文件路径：${rel}`), { code: 'unsafe_path' });
  }
  const parts = rel.split(/[\\/]+/);
  if (parts.some((p) => p === '..' || p === '.' || p === '')) {
    throw Object.assign(new Error(`模型文件路径不允许包含 . 或 .. 段：${rel}`), { code: 'unsafe_path' });
  }
  return parts.join('/');
}

function resolveInside(rootDir, rel) {
  const safeRel = assertSafeRelativePath(rel);
  const rootAbs = path.resolve(rootDir);
  const full = path.resolve(rootAbs, safeRel);
  if (full !== rootAbs && !full.startsWith(rootAbs + path.sep)) {
    throw Object.assign(new Error(`模型路径越出数据目录：${rel}`), { code: 'unsafe_path' });
  }
  return full;
}

function loadCatalog(bundleDir) {
  const candidates = [
    path.join(bundleDir || '', 'voice-sherpa', 'models-catalog.json'),
    path.join(bundleDir || '', 'models-catalog.json'),
    path.join(__dirname, '..', '..', 'resources', 'voice-sherpa', 'models-catalog.json'),
  ];
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { /* 下一个 */ }
  }
  throw Object.assign(new Error('模型目录清单 models-catalog.json 缺失'), { code: 'catalog_missing' });
}

async function sha256OfFile(filePath) {
  const st = fs.statSync(filePath);
  const key = `${filePath}|${st.size}|${st.mtimeMs}`;
  if (shaCache.has(key)) return shaCache.get(key);
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let pos = 0;
    while (pos < st.size) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, st.size - pos), pos);
      if (n <= 0) break;
      h.update(buf.subarray(0, n));
      pos += n;
    }
  } finally { fs.closeSync(fd); }
  const sha = h.digest('hex');
  if (shaCache.size > 500) shaCache.clear();
  shaCache.set(key, sha);
  return sha;
}

async function verifyModelIntegrity(modelsRoot, model) {
  const modelDir = resolveInside(modelsRoot, safeId(model.id));
  const badFiles = [];
  let verifiedBytes = 0;
  for (const f of model.files) {
    let fp;
    try { fp = resolveInside(modelDir, f.name); } catch { badFiles.push({ name: f.name, reason: 'unsafe_path' }); continue; }
    if (!fs.existsSync(fp)) { badFiles.push({ name: f.name, reason: 'missing' }); continue; }
    const size = fs.statSync(fp).size;
    if (size !== f.bytes) { badFiles.push({ name: f.name, reason: 'size_mismatch', size }); continue; }
    const sha = await sha256OfFile(fp);
    if (sha.toLowerCase() !== String(f.sha256).toLowerCase()) { badFiles.push({ name: f.name, reason: 'sha256_mismatch' }); continue; }
    verifiedBytes += size;
  }
  const metaPath = path.join(modelDir, 'model.json');
  let hasMeta = false;
  try { hasMeta = fs.existsSync(metaPath) && JSON.parse(fs.readFileSync(metaPath, 'utf8'))?.sha256Verified === true; } catch { hasMeta = false; }
  return { ok: badFiles.length === 0 && hasMeta, filesVerified: badFiles.length === 0, verifiedBytes, badFiles, dir: modelDir };
}

async function getModelsStatus(modelsRoot, catalog) {
  const items = [];
  for (const m of catalog.models || []) {
    const dir = path.join(path.resolve(modelsRoot), m.id);
    let presentBytes = 0;
    let allPresent = true;
    for (const f of m.files) {
      const fp = path.join(dir, f.name);
      try {
        const sz = fs.statSync(fp).size;
        if (sz === f.bytes) presentBytes += sz; else allPresent = false;
      } catch { allPresent = false; }
    }
    const metaOk = fs.existsSync(path.join(dir, 'model.json'));
    items.push({
      id: m.id, kind: m.kind, title: m.title, note: m.note, license: m.license,
      sourceUrl: m.sourceUrl, domesticSourceUrl: m.domesticSourceUrl,
      recommended: Boolean(m.recommended), totalBytes: m.totalBytes,
      installed: allPresent && metaOk, verifiedBytes: presentBytes,
      progressBytes: presentBytes,
    });
  }
  return items;
}

async function fetchLicense(model, dir, fetchImpl) {
  const urls = [
    ...(model.files[0]?.urls || []).map((u) => u.replace(/\/[^/]+$/, '/LICENSE')),
  ];
  let text = '';
  for (const u of urls) {
    try {
      const r = await fetchImpl(u, { redirect: 'follow', signal: AbortSignal.timeout(12000) });
      if (r.ok) { text = (await r.text()).slice(0, 12000); break; }
    } catch { /* 下一源 */ }
  }
  if (!text) text = `License: ${model.license}\nSource: ${model.sourceUrl}\nDomestic mirror: ${model.domesticSourceUrl}\n`;
  try { fs.writeFileSync(path.join(dir, 'LICENSE'), text, 'utf8'); } catch { }
}

async function downloadOneFile({ file, destPath, fetchImpl, signal, onProgress }) {
  const partPath = `${destPath}.part`;
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const errors = [];
  for (let mi = 0; mi < (file.urls || []).length; mi++) {
    const url = file.urls[mi];
    fs.rmSync(partPath, { force: true });
    try {
      const res = await fetchImpl(url, { redirect: 'follow', signal });
      if (!res.ok || !res.body) throw new Error(`镜像返回 HTTP ${res.status}`);
      const h = crypto.createHash('sha256');
      let received = 0, lastReport = 0;
      const out = fs.createWriteStream(partPath);
      try {
        for await (const chunk of res.body) {
          if (signal?.aborted) throw Object.assign(new Error('下载已取消'), { code: 'cancelled' });
          const b = Buffer.from(chunk);
          h.update(b);
          received += b.length;
          if (received > file.bytes) throw new Error(`下载字节超过预期（${received} > ${file.bytes}）`);
          if (!out.write(b)) await new Promise((r) => out.once('drain', r));
          if (Date.now() - lastReport > 150) { lastReport = Date.now(); onProgress?.({ receivedBytes: received, mirrorUrl: url, mirrorIndex: mi }); }
        }
        await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
      } catch (err) {
        await new Promise((r) => out.destroy(r)).catch(() => {});
        throw err;
      }
      const sha = h.digest('hex').toLowerCase();
      if (received !== file.bytes) throw new Error(`文件字节数不符（${received} ≠ ${file.bytes}）`);
      if (sha !== String(file.sha256).toLowerCase()) throw new Error('SHA-256 完整性校验失败');
      // 校验全部通过后才替换正式文件
      fs.renameSync(partPath, destPath);
      onProgress?.({ receivedBytes: file.bytes, mirrorUrl: url, mirrorIndex: mi });
      return { mirrorUrl: url, mirrorIndex: mi };
    } catch (err) {
      fs.rmSync(partPath, { force: true });
      if (err?.code === 'cancelled' || signal?.aborted) throw Object.assign(new Error('下载已取消'), { code: 'cancelled' });
      errors.push(`${url} → ${err?.message || err}`);
    }
  }
  throw Object.assign(new Error(`所有下载镜像均失败：${errors[errors.length - 1] || '网络不可达'}`), { code: 'download_failed', errors });
}

async function downloadModel({ model, modelsRoot, fetchImpl = global.fetch, signal = null, onProgress = null }) {
  if (typeof fetchImpl !== 'function') throw Object.assign(new Error('当前环境不支持网络下载'), { code: 'download_failed' });
  safeId(model.id);
  const modelDir = resolveInside(modelsRoot, model.id);
  const otherDir = path.join(modelDir, `.download-${process.pid}-${Date.now()}`);
  // 下载到模型旁的独立暂存目录，校验通过的文件才覆盖正式模型目录；失败时旧正式目录原封不动
  fs.mkdirSync(otherDir, { recursive: true });
  try {
    const total = model.files.reduce((a, f) => a + f.bytes, 0);
    let doneBefore = 0;
    const usedMirrors = [];
    for (let i = 0; i < model.files.length; i++) {
      const f = model.files[i];
      const dest = resolveInside(otherDir, f.name);
      const r = await downloadOneFile({
        file: f, destPath: dest, fetchImpl, signal,
        onProgress: ({ receivedBytes, mirrorUrl }) => {
          onProgress?.({
            modelId: model.id, fileName: f.name, fileIndex: i, totalFiles: model.files.length,
            fileBytesDone: receivedBytes, fileBytesTotal: f.bytes,
            bytesDone: Math.min(total, doneBefore + receivedBytes), totalBytes: total,
            percent: Math.min(100, Math.round(((doneBefore + receivedBytes) / Math.max(1, total)) * 1000) / 10),
            mirrorUrl,
          });
        },
      });
      usedMirrors.push(r.mirrorUrl);
      doneBefore += f.bytes;
    }
    // 写入许可与标记文件
    await fetchLicense(model, otherDir, fetchImpl);
    fs.writeFileSync(path.join(otherDir, 'model.json'), JSON.stringify({
      id: model.id, kind: model.kind, sha256Verified: true, downloadedAt: new Date().toISOString(),
      files: model.files.map((f) => ({ name: f.name, bytes: f.bytes, sha256: f.sha256 })),
      mirrorsUsed: [...new Set(usedMirrors)],
    }, null, 2) + '\n', 'utf8');

    fs.mkdirSync(modelDir, { recursive: true });
    // 逐文件用已校验的新文件替换正式目录（replace 前旧文件才退役；整个模型全部文件就绪前保留原 model.json）
    const oldMetaPath = path.join(modelDir, 'model.json');
    const oldMeta = fs.existsSync(oldMetaPath) ? fs.readFileSync(oldMetaPath) : null;
    try { fs.rmSync(oldMetaPath, { force: true }); } catch { }
    for (const f of model.files) {
      const from = resolveInside(otherDir, f.name);
      const to = resolveInside(modelDir, f.name);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, `${to}.newtmp`);
      if (fs.existsSync(to)) fs.rmSync(to, { force: true });
      fs.renameSync(`${to}.newtmp`, to);
    }
    fs.copyFileSync(path.join(otherDir, 'LICENSE'), path.join(modelDir, 'LICENSE'));
    fs.renameSync(path.join(otherDir, 'model.json'), path.join(modelDir, 'model.json'));
    fs.rmSync(otherDir, { recursive: true, force: true });

    const verify = await verifyModelIntegrity(modelsRoot, model);
    if (!verify.ok) {
      // 理论上刚校验过不会到这；若磁盘异常且原模型存在则恢复标记
      if (oldMeta && !fs.existsSync(oldMetaPath)) fs.writeFileSync(oldMetaPath, oldMeta);
      throw Object.assign(new Error('下载后完整复检未通过'), { code: 'verify_failed' });
    }
    return verify;
  } catch (err) {
    fs.rmSync(otherDir, { recursive: true, force: true });
    throw err;
  }
}

module.exports = {
  loadCatalog, getModelsStatus, verifyModelIntegrity, downloadModel, assertSafeRelativePath,
};

