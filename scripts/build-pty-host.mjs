#!/usr/bin/env node
/**
 * build-pty-host.mjs — 编译独立 pty-host.exe（C#5、/platform:x64、零警告）。
 * 放在独立目录 desktop/pty-host/，与 desktop-helper.exe 源码目录隔离避免 glob 混编。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { resolveCscPath } from './build-desktop-helper.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function resolvePtyHostSources() {
  const dir = path.join(root, 'desktop', 'pty-host');
  return fs.readdirSync(dir).filter((n) => n.endsWith('.cs')).sort().map((n) => path.join(dir, n));
}

export function buildPtyHost(outDir) {
  const sources = resolvePtyHostSources();
  if (!sources.length) throw new Error('desktop/pty-host 下没有 .cs 源文件');
  const csc = resolveCscPath();
  const fw = path.dirname(csc);
  const refs = ['System.dll', 'System.Core.dll', 'System.Web.Extensions.dll']
    .map((r) => path.join(fw, r)).filter((r) => fs.existsSync(r));
  fs.mkdirSync(outDir, { recursive: true });
  const exePath = path.join(outDir, 'pty-host.exe');
  const args = [
    '/nologo', '/target:exe', '/platform:x64', '/optimize+', '/codepage:65001', '/utf8output', '/langversion:5',
    ...refs.map((r) => `/reference:${r}`), `/out:${exePath}`, ...sources,
  ];
  const res = spawnSync(csc, args, { encoding: 'utf8', cwd: outDir });
  const output = `${res.stdout || ''}${res.stderr || ''}`;
  const lines = output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const warnings = lines.filter((l) => /warning CS/i.test(l));
  const errors = lines.filter((l) => /error CS/i.test(l));
  if (res.status !== 0 || errors.length || !fs.existsSync(exePath)) {
    throw new Error(`pty-host 编译失败 (status=${res.status}):\n${output}`);
  }
  if (warnings.length) throw new Error(`pty-host 存在编译警告（要求零警告）:\n${warnings.join('\n')}`);
  const selfTest = spawnSync(exePath, ['--self-test'], { encoding: 'utf8', timeout: 10_000, windowsHide: true });
  if (selfTest.status !== 0 || !String(selfTest.stdout || '').includes('"ok":true')) {
    throw new Error(`pty-host --self-test 失败: ${selfTest.stdout} ${selfTest.stderr}`);
  }
  return {
    ok: true, exePath,
    sha256: crypto.createHash('sha256').update(fs.readFileSync(exePath)).digest('hex'),
    exeBytes: fs.statSync(exePath).size, warnings: 0,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--out-dir');
  const outDir = path.resolve(i >= 0 ? process.argv[i + 1] : path.join(root, 'dist', 'electron-runtime', 'helper'));
  try {
    console.log(JSON.stringify(buildPtyHost(outDir)));
  } catch (e) {
    console.error(String(e instanceof Error ? e.message : e));
    process.exit(1);
  }
}
