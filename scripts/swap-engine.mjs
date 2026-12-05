#!/usr/bin/env node
/**
 * scripts/swap-engine.mjs — 只换引擎，不重打后端产物。
 *
 * ## 为什么可以这么做
 *
 * `server.js` 曾经把 `@earendil-works/*` 内联进去（34.7MB 里有 1210 处引擎符号），
 * 于是"升级 pi"= 重跑 build-server + 重打便携包，用户手里那一份只能整体替换。
 *
 * 2026-12 起 `bun-backend/build-server.mjs` 把引擎根包列进 `ENGINE_ROOTS`，
 * 走 external 路线（`import` 而非内联）。`server.js` 因此只剩 Maxma 自己的代码
 * （约 14.7MB），引擎在运行时从 `node_modules/@earendil-works/*` 解析。
 * 换引擎 = 换那个目录，`server.js` 一个字节都不用动。
 *
 * 本脚本对**已部署的产物目录**（`dist/bun-server` 或便携包根）做这件事：
 * 从源 workspace 的 node_modules 里把新版本引擎闭包拷过去，逐个校验，
 * 失败就整批回滚（旧目录先改名留底）。
 *
 * ## 用法
 *
 *   node scripts/swap-engine.mjs <产物目录>             从 bun-backend/node_modules 取
 *   node scripts/swap-engine.mjs <产物目录> --from bun-sidecar
 *   node scripts/swap-engine.mjs <产物目录> --dry-run   只打印要做什么
 *
 * 产物目录就是含 `server.js` 的那一层（便携包里 `MaxmaHere-Portable\` 的根，
 * 或 `dist\bun-server\`）。引擎装到它下面的 `node_modules\@earendil-works\`。
 *
 * 退出码 0 = 引擎已替换且新版本可解析；1 = 失败（已回滚）。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENGINE_SCOPE = "@earendil-works";

const args = process.argv.slice(2);
const DRY = args.includes("--dry-run");
const fromIdx = args.indexOf("--from");
const SOURCE_WS = fromIdx >= 0 ? args[fromIdx + 1] : "bun-backend";
const targetDir = args.find((a) => !a.startsWith("--") && a !== SOURCE_WS);

if (!targetDir) {
  console.error("用法：node scripts/swap-engine.mjs <产物目录> [--from bun-backend|bun-sidecar] [--dry-run]");
  process.exit(1);
}

const target = path.resolve(targetDir);
const serverJs = path.join(target, "server.js");
if (!fs.existsSync(serverJs)) {
  console.error(`✗ ${target} 下没有 server.js —— 这个目录不是后端产物（应含 server.js 与 node_modules）。`);
  process.exit(1);
}

const sourceModules = path.join(ROOT, SOURCE_WS, "node_modules");
if (!fs.existsSync(path.join(sourceModules, ENGINE_SCOPE))) {
  console.error(`✗ ${SOURCE_WS}/node_modules 里没有 ${ENGINE_SCOPE}，先在该 workspace 跑 bun install。`);
  process.exit(1);
}

// ── 1. 从 externals.json 取引擎闭包清单（与 build-server.mjs 同源）─────────
const manifestPath = path.join(target, "externals.json");
let enginePkgs;
if (fs.existsSync(manifestPath)) {
  const all = JSON.parse(fs.readFileSync(manifestPath, "utf8")).packages ?? [];
  enginePkgs = all.filter((p) => p.startsWith(`${ENGINE_SCOPE}/`));
} else {
  // 没有清单时退回目录扫描：产物里现有哪些引擎包，就换哪些。
  const scopeDir = path.join(target, "node_modules", ENGINE_SCOPE);
  enginePkgs = fs.existsSync(scopeDir)
    ? fs.readdirSync(scopeDir).map((n) => `${ENGINE_SCOPE}/${n}`)
    : [];
}
if (enginePkgs.length === 0) {
  console.error(`✗ ${target} 里找不到任何 ${ENGINE_SCOPE}/* 包，无法判断该换什么。`);
  process.exit(1);
}

const srcVersion = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(sourceModules, ENGINE_SCOPE, "pi-coding-agent", "package.json"), "utf8")).version;
  } catch {
    return "unknown";
  }
})();
console.log(`源：${SOURCE_WS}/node_modules（pi-coding-agent ${srcVersion}）`);
console.log(`目标：${target}`);
console.log(`将替换 ${enginePkgs.length} 个引擎包`);

if (DRY) {
  for (const p of enginePkgs) console.log(`  · ${p}`);
  console.log("\n（--dry-run：未改动任何文件）");
  process.exit(0);
}

// ── 2. 备份旧引擎目录（整批改名，失败时换回来）──────────────────────────
const destScope = path.join(target, "node_modules", ENGINE_SCOPE);
const backupScope = `${destScope}.old-${Date.now()}`;
const hadOld = fs.existsSync(destScope);
if (hadOld) {
  fs.renameSync(destScope, backupScope);
  console.log(`已把旧引擎移到 ${path.basename(backupScope)}（成功后删除，失败则还原）`);
}

function restore() {
  if (!hadOld) return;
  fs.rmSync(destScope, { recursive: true, force: true });
  fs.renameSync(backupScope, destScope);
  console.error("已还原旧引擎目录。");
}

let failed = false;
try {
  fs.mkdirSync(destScope, { recursive: true });
  for (const pkg of enginePkgs) {
    const src = path.join(sourceModules, pkg);
    if (!fs.existsSync(path.join(src, "package.json"))) {
      // 某些引擎包可能只存在于产物里（源 workspace 没装），跳过但不静默。
      console.warn(`  ⚠ 源里没有 ${pkg}，保留旧版本该包`);
      const oldPkg = path.join(backupScope, pkg.slice(ENGINE_SCOPE.length + 1));
      if (fs.existsSync(oldPkg)) {
        fs.cpSync(oldPkg, path.join(destScope, pkg.slice(ENGINE_SCOPE.length + 1)), { recursive: true });
      }
      continue;
    }
    fs.cpSync(src, path.join(destScope, pkg.slice(ENGINE_SCOPE.length + 1)), { recursive: true });
    if (!fs.existsSync(path.join(destScope, pkg.slice(ENGINE_SCOPE.length + 1), "package.json"))) {
      throw new Error(`${pkg} 拷贝后缺少 package.json`);
    }
    console.log(`  ✓ ${pkg}`);
  }

  // ── 3. 校验：产物里的引擎版本必须等于源版本 ─────────────────────────────
  const gotVersion = JSON.parse(
    fs.readFileSync(path.join(destScope, "pi-coding-agent", "package.json"), "utf8"),
  ).version;
  if (gotVersion !== srcVersion) {
    throw new Error(`版本校验失败：产物里是 ${gotVersion}，源是 ${srcVersion}`);
  }
  console.log(`\n✓ 引擎已换成 ${gotVersion}（server.js 未改动）`);
} catch (err) {
  failed = true;
  console.error(`\n✗ 换引擎失败：${err.message}`);
  restore();
}

if (failed) process.exit(1);

if (hadOld) {
  try {
    fs.rmSync(backupScope, { recursive: true, force: true });
  } catch {
    console.warn(`⚠ 旧引擎目录 ${path.basename(backupScope)} 删不掉（可能被占用），可稍后手动删除。`);
  }
}

console.log("重启后端即生效；建议跑一次便携冒烟：build\\portable-smoke-test.ps1");
