#!/usr/bin/env node
/**
 * build-speech-asr.mjs — 编译独立 speech-asr.exe（C#5、/platform:x64、零 warning）。
 * 放在独立目录 desktop/helper-asr/，与 desktop-helper.exe 源码目录隔离，避免 glob 混编。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { resolveCscPath } from './build-desktop-helper.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function resolveSpeechAsrSources() {
  const dir = path.join(root, 'desktop', 'helper-asr');
  return fs.readdirSync(dir).filter((n) => n.endsWith('.cs')).sort().map((n) => path.join(dir, n));
}

export function buildSpeechAsr(outDir) {
  const sources = resolveSpeechAsrSources();
  if (!sources.length) throw new Error('desktop/helper-asr 下没有 .cs 源文件');
  const csc = resolveCscPath();
  const fw = path.dirname(csc);
  const refs = ['System.dll', 'System.Core.dll', 'System.Xml.dll', 'System.Web.Extensions.dll']
    .map((r) => path.join(fw, r)).filter((r) => fs.existsSync(r));
  fs.mkdirSync(outDir, { recursive: true });
  const exePath = path.join(outDir, 'speech-asr.exe');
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
    throw new Error(`speech-asr 编译失败 (status=${res.status}):\n${output}`);
  }
  if (warnings.length) throw new Error(`speech-asr 存在编译警告（要求零警告）:\n${warnings.join('\n')}`);
  return {
    ok: true, exePath,
    sha256: crypto.createHash('sha256').update(fs.readFileSync(exePath)).digest('hex'),
    exeBytes: fs.statSync(exePath).size, warnings: 0,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--out-dir');
  const outDir = path.resolve(i >= 0 ? process.argv[i + 1] : path.join(root, 'dist', 'electron-runtime', 'voice-sherpa'));
  try {
    console.log(JSON.stringify(buildSpeechAsr(outDir)));
  } catch (e) {
    console.error(String(e instanceof Error ? e.message : e));
    process.exit(1);
  }
}
