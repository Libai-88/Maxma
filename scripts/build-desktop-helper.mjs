/**
 * build-desktop-helper.mjs — 用 Windows 自带 .NET Framework csc.exe 编译 DesktopHelper。
 *
 * 用法：node scripts/build-desktop-helper.mjs [--out-dir <dir>] [--no-cache]
 * 输出：最后一行 JSON { ok, exePath, sha256, sourceHash, cached, warnings }
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argValue = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : null;
};

export function resolveHelperSources() {
  const helperDir = path.join(root, 'desktop', 'helper');
  return fs.readdirSync(helperDir)
    .filter((name) => name.endsWith('.cs'))
    .sort()
    .map((name) => path.join(helperDir, name));
}

export function resolveCscPath() {
  const windir = process.env.SystemRoot || 'C:\\Windows';
  const candidate = path.join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (!fs.existsSync(candidate)) throw new Error(`未找到 Windows 自带 C# 编译器：${candidate}`);
  return candidate;
}

function findReference(frameworkDir, relativeName, gacSubpath) {
  for (const candidate of [path.join(frameworkDir, relativeName), path.join(frameworkDir, 'WPF', relativeName)]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  if (gacSubpath) {
    const gac = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'assembly', 'GAC_MSIL', ...gacSubpath);
    if (fs.existsSync(gac)) return gac;
  }
  throw new Error(`未找到编译引用程序集：${relativeName}`);
}

export function buildDesktopHelper(outDir, { noCache = false } = {}) {
  const sources = resolveHelperSources();
  if (sources.length === 0) throw new Error('desktop/helper 下没有 DesktopHelper*.cs 源文件');
  const csc = resolveCscPath();
  const frameworkDir = path.dirname(csc);
  const references = [
    findReference(frameworkDir, 'System.dll'),
    findReference(frameworkDir, 'System.Core.dll'),
    findReference(frameworkDir, 'System.Xml.dll'),
    findReference(frameworkDir, 'System.Drawing.dll'),
    findReference(frameworkDir, 'System.Windows.Forms.dll'),
    findReference(frameworkDir, 'System.Web.Extensions.dll'),
    findReference(frameworkDir, 'WindowsBase.dll'),
    findReference(frameworkDir, 'UIAutomationTypes.dll'),
    findReference(frameworkDir, 'UIAutomationClient.dll'),
  ];

  const sourceHash = crypto.createHash('sha256');
  for (const src of sources) {
    sourceHash.update(path.basename(src) + '\0');
    sourceHash.update(fs.readFileSync(src));
  }
  sourceHash.update(references.map((r) => path.basename(r)).join(','));
  const sourceSha = sourceHash.digest('hex');

  fs.mkdirSync(outDir, { recursive: true });
  const exePath = path.join(outDir, 'desktop-helper.exe');
  const stampPath = path.join(outDir, 'manifest.json');
  if (!noCache && fs.existsSync(exePath) && fs.existsSync(stampPath)) {
    try {
      const stamp = JSON.parse(fs.readFileSync(stampPath, 'utf8'));
      if (stamp.sourceSha256 === sourceSha && stamp.exeSha256) {
        const actual = crypto.createHash('sha256').update(fs.readFileSync(exePath)).digest('hex');
        if (actual === stamp.exeSha256) {
          return { ok: true, exePath, sha256: actual, sourceSha256: sourceSha, cached: true, warnings: 0 };
        }
      }
    } catch { /* 缓存损坏则重编译 */ }
  }

  const compileArgs = [
    '/nologo',
    '/target:exe',
    '/platform:anycpu',
    '/optimize+',
    '/codepage:65001',
    '/utf8output',
    '/langversion:5',
    ...references.map((ref) => `/reference:${ref}`),
    `/out:${exePath}`,
    ...sources,
  ];
  const res = spawnSync(csc, compileArgs, { encoding: 'utf8', cwd: outDir });
  const output = `${res.stdout || ''}${res.stderr || ''}`;
  const lines = output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const warnings = lines.filter((l) => /warning CS/i.test(l));
  const errors = lines.filter((l) => /error CS/i.test(l));
  if (res.status !== 0 || errors.length > 0 || !fs.existsSync(exePath)) {
    throw new Error(`desktop-helper 编译失败 (status=${res.status}):\n${output}`);
  }
  if (warnings.length > 0) {
    throw new Error(`desktop-helper 编译存在警告（要求零警告）:\n${warnings.join('\n')}`);
  }
  const exeSha = crypto.createHash('sha256').update(fs.readFileSync(exePath)).digest('hex');
  const manifest = {
    version: 1,
    compiler: csc,
    languageVersion: '5',
    builtAt: new Date().toISOString(),
    sources: sources.map((s) => path.relative(root, s).replace(/\\/g, '/')),
    sourceSha256: sourceSha,
    exeSha256: exeSha,
    exeBytes: fs.statSync(exePath).size,
  };
  fs.writeFileSync(stampPath, JSON.stringify(manifest, null, 2));
  return { ok: true, exePath, sha256: exeSha, sourceSha256: sourceSha, cached: false, warnings: 0 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const outDir = argValue('--out-dir') || path.join(root, 'dist', 'electron-runtime', 'helper');
    const result = buildDesktopHelper(path.resolve(outDir), { noCache: args.includes('--no-cache') });
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(`[build-desktop-helper] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
