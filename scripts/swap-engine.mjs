#!/usr/bin/env node
/**
 * scripts/swap-engine.mjs — 替换已部署产物中的 @earendil-works/* 引擎。
 *
 * 引擎在 server.js 之外，替换只涉及产物目录的 node_modules/@earendil-works。
 * 脚本校验源引擎全家桶版本一致、缺包即失败；复制后整批校验版本。便携目录
 * 在 Windows 上会自动运行 build/portable-smoke-test.ps1，冒烟通过才清理旧备份。
 *
 * 用法：
 *   node scripts/swap-engine.mjs <产物目录>
 *   node scripts/swap-engine.mjs <产物目录> --from bun-sidecar
 *   node scripts/swap-engine.mjs <产物目录> --dry-run
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENGINE_SCOPE = "@earendil-works";
const WORKSPACES = ["bun-backend", "bun-sidecar"];

const args = process.argv.slice(2);
const DRY = args.includes("--dry-run");
const fromIdx = args.indexOf("--from");
if (fromIdx >= 0 && (!args[fromIdx + 1] || args[fromIdx + 1].startsWith("--"))) {
  console.error("✗ --from 后缺少 workspace 名称");
  process.exit(1);
}
const sourceWs = fromIdx >= 0 ? args[fromIdx + 1] : "bun-backend";
const sourceArg = fromIdx >= 0 ? args[fromIdx + 1] : "";
const targetArg = args.find((arg) => !arg.startsWith("--") && arg !== sourceArg);

if (!targetArg) {
  console.error("用法：node scripts/swap-engine.mjs <产物目录> [--from bun-backend|bun-sidecar] [--dry-run]");
  process.exit(1);
}
if (!WORKSPACES.includes(sourceWs)) {
  console.error(`✗ --from 仅支持 ${WORKSPACES.join(" / ")}`);
  process.exit(1);
}

const target = path.resolve(targetArg);
const serverJs = path.join(target, "server.js");
if (!fs.existsSync(serverJs)) {
  console.error(`✗ ${target} 下没有 server.js`);
  process.exit(1);
}

const sourceModules = path.join(ROOT, sourceWs, "node_modules");
const sourceScope = path.join(sourceModules, ENGINE_SCOPE);
if (!fs.existsSync(sourceScope)) {
  console.error(`✗ ${sourceWs}/node_modules 里没有 ${ENGINE_SCOPE}，请先在该 workspace 运行 bun install`);
  process.exit(1);
}

function readScopeVersions(scopeDir) {
  if (!fs.existsSync(scopeDir)) return new Map();
  const versions = new Map();
  for (const entry of fs.readdirSync(scopeDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const pkgName = `${ENGINE_SCOPE}/${entry.name}`;
    const pkgFile = path.join(scopeDir, entry.name, "package.json");
    if (!fs.existsSync(pkgFile)) throw new Error(`${pkgName} 缺少 package.json`);
    const version = JSON.parse(fs.readFileSync(pkgFile, "utf8")).version;
    if (!version) throw new Error(`${pkgName} 的 package.json 没有 version`);
    versions.set(pkgName, String(version));
  }
  return versions;
}

let sourceVersions;
try {
  sourceVersions = readScopeVersions(sourceScope);
} catch (err) {
  console.error(`✗ 读取源引擎失败：${err.message}`);
  process.exit(1);
}
if (sourceVersions.size === 0) {
  console.error(`✗ ${sourceScope} 下没有任何引擎包`);
  process.exit(1);
}

const srcVersion = sourceVersions.get("@earendil-works/pi-coding-agent");
if (!srcVersion) {
  console.error("✗ 源引擎缺少 @earendil-works/pi-coding-agent");
  process.exit(1);
}
const sourceDrift = [...sourceVersions]
  .filter(([, version]) => version !== srcVersion)
  .map(([pkg, version]) => `${pkg}=${version}`);
if (sourceDrift.length > 0) {
  console.error(`✗ 源引擎家族版本不一致（基准 ${srcVersion}）：\n  ${sourceDrift.join("\n  ")}`);
  process.exit(1);
}

const manifestPath = path.join(target, "externals.json");
let manifestEnginePackages = [];
if (fs.existsSync(manifestPath)) {
  const packages = JSON.parse(fs.readFileSync(manifestPath, "utf8")).packages ?? [];
  manifestEnginePackages = packages.filter((pkg) => typeof pkg === "string" && pkg.startsWith(`${ENGINE_SCOPE}/`));
}
const missingSource = manifestEnginePackages.filter((pkg) => !sourceVersions.has(pkg));
if (missingSource.length > 0) {
  console.error(`✗ 源引擎缺少产物声明包，拒绝混合版本：\n  ${missingSource.join("\n  ")}`);
  process.exit(1);
}

const enginePackages = [...sourceVersions.keys()].sort();
console.log(`源：${sourceWs}/node_modules（pi-coding-agent ${srcVersion}，${enginePackages.length} 个引擎包）`);
console.log(`目标：${target}`);
console.log(`将替换 ${enginePackages.length} 个引擎包`);

if (DRY) {
  for (const pkg of enginePackages) console.log(`  · ${pkg}@${sourceVersions.get(pkg)}`);
  console.log("\n（--dry-run：未改动任何文件）");
  process.exit(0);
}

const destScope = path.join(target, "node_modules", ENGINE_SCOPE);
const backupScope = `${destScope}.old-${Date.now()}`;
const hadOld = fs.existsSync(destScope);
if (hadOld) fs.renameSync(destScope, backupScope);

function restore() {
  try {
    fs.rmSync(destScope, { recursive: true, force: true });
  } catch { /* 目标已不存在 */ }
  if (hadOld && fs.existsSync(backupScope)) fs.renameSync(backupScope, destScope);
}

let smokePassed = false;
let portableDetected = false;
try {
  fs.mkdirSync(destScope, { recursive: true });
  for (const pkg of enginePackages) {
    const name = pkg.slice(ENGINE_SCOPE.length + 1);
    fs.cpSync(path.join(sourceModules, pkg), path.join(destScope, name), { recursive: true });
  }

  const installed = readScopeVersions(destScope);
  const missing = manifestEnginePackages.filter((pkg) => !installed.has(pkg));
  if (missing.length > 0) throw new Error(`替换后缺少声明包：${missing.join(", ")}`);
  const drift = [...installed].filter(([, version]) => version !== srcVersion);
  if (drift.length > 0) {
    throw new Error(`替换后家族版本不一致：${drift.map(([pkg, version]) => `${pkg}=${version}`).join(", ")}`);
  }
  console.log(`✓ ${installed.size} 个引擎包已验证为 ${srcVersion}`);

  portableDetected =
    process.platform === "win32" &&
    fs.existsSync(path.join(target, "portable.flag")) &&
    fs.existsSync(path.join(target, "version.py"));
  if (portableDetected) {
    const smokeScript = path.join(ROOT, "build", "portable-smoke-test.ps1");
    console.log(`\n运行便携包冒烟：${path.relative(ROOT, smokeScript)}`);
    const smoke = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", smokeScript, "-PortableDir", target],
      { cwd: ROOT, stdio: "inherit" },
    );
    if (smoke.error) throw new Error(`无法启动便携包冒烟：${smoke.error.message}`);
    if (smoke.status !== 0) throw new Error(`便携包冒烟失败（exit ${smoke.status ?? "unknown"}）`);
    smokePassed = true;
  }
} catch (err) {
  console.error(`\n✗ 换引擎失败：${err.message}`);
  restore();
  process.exit(1);
}

if (hadOld) {
  if (smokePassed) {
    try {
      fs.rmSync(backupScope, { recursive: true, force: true });
      console.log("旧引擎备份已清理");
    } catch {
      console.warn(`⚠ 旧引擎备份暂时无法删除：${backupScope}`);
    }
  } else {
    const reason = !portableDetected
      ? "当前产物不含 portable.flag / version.py，未运行自动冒烟"
      : "非 Windows 环境，未运行便携包冒烟";
    console.log(`\n旧引擎备份已保留：${backupScope}`);
    console.log(`${reason}；完成产物验证后可删除该备份。`);
  }
}

console.log("引擎替换完成；重启后端后生效。");
