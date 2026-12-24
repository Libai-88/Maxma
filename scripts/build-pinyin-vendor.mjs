#!/usr/bin/env node
/**
 * build-pinyin-vendor.mjs — 将 pinyin-pro（MIT）用 bun build 预打包为单个 CJS 文件。
 * 目的：electron-builder 的 files 为 ["electron/**","package.json"]，vendor 文件放 electron/vendor/
 * 可保证 100% 进 app.asar，主进程用相对路径 require，无打包态 node_modules 解析风险。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgDir = path.join(REPO, 'desktop', 'node_modules', 'pinyin-pro');
const outDir = path.join(REPO, 'desktop', 'electron', 'vendor');
fs.mkdirSync(outDir, { recursive: true });

const version = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).version;
const bun = path.join(REPO, 'bun-sidecar', process.platform === 'win32' ? 'bun.exe' : 'bun');
const outFile = path.join(outDir, 'pinyin-pro.cjs');
const banner = `/* pinyin-pro v${version} | MIT License | https://github.com/zh-lx/pinyin-pro | bundled from desktop/node_modules */\n`;

const res = spawnSync(bun, [
  'build', path.join(pkgDir, 'dist', 'index.js'),
  '--outfile', outFile, '--target=node', '--format=cjs', '--minify', '--banner', banner.trim(),
], { encoding: 'utf8' });
if (res.status !== 0) {
  console.error(res.stdout, res.stderr);
  process.exit(res.status ?? 1);
}
fs.copyFileSync(path.join(pkgDir, 'LICENSE'), path.join(outDir, 'LICENSE.pinyin-pro.txt'));

const { pinyin } = require(outFile);
const probe = pinyin('机式本', { toneType: 'none', type: 'array' });
if (probe.join(' ') !== 'ji shi ben') throw new Error(`vendor 自检失败：${probe}`);
console.log(`pinyin-pro v${version} vendor 打包完成：${outFile}（${fs.statSync(outFile).size} B）`);
