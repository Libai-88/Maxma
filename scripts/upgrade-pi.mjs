#!/usr/bin/env node
/**
 * scripts/upgrade-pi.mjs — @earendil-works/pi 引擎受控升级。
 *
 * 升级范围覆盖两个 workspace 中全部 @earendil-works/* 依赖与 overrides，
 * 并在写入前检查声明一致、目标可安装；验证失败时恢复两个 package.json、
 * 两把 bun.lock 与 pi-contract.ts，再按原锁恢复 node_modules。
 *
 * 用法：
 *   node scripts/upgrade-pi.mjs --check            只读检查版本、锁与 Breaking 变更
 *   node scripts/upgrade-pi.mjs 1.4.0              升到指定版本（同 major 自动）
 *   node scripts/upgrade-pi.mjs latest             升到 npm latest
 *   ... --force                                    允许跨 major
 *   ... --dry-run                                  不写文件，当前依赖树仍跑测试
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENGINE_SCOPE = "@earendil-works/";
const DIRECT = [
  "@earendil-works/pi-coding-agent",
  "@earendil-works/pi-agent-core",
  "@earendil-works/pi-ai",
];
const WORKSPACES = ["bun-backend", "bun-sidecar"];
const CONTRACT_FILE = path.join(ROOT, "bun-sidecar", "src", "kernel", "pi-contract.ts");

const args = process.argv.slice(2);
const CHECK_ONLY = args.includes("--check");
const FORCE = args.includes("--force");
const DRY = args.includes("--dry-run");
const targetArg = args.find((arg) => !arg.startsWith("--"));

function sh(cmd, cmdArgs, opts = {}) {
  return execFileSync(cmd, cmdArgs, {
    encoding: "utf8",
    cwd: opts.cwd ?? ROOT,
    shell: true,
    ...opts,
  });
}

function why(err) {
  const msg = String(err?.stderr ?? err?.stdout ?? err?.message ?? err).trim();
  return msg.split("\n").slice(0, 3).join(" / ");
}

function isEnginePackage(name) {
  return typeof name === "string" && name.startsWith(ENGINE_SCOPE);
}

function manifestPath(ws) {
  return path.join(ROOT, ws, "package.json");
}

function readManifest(ws) {
  return JSON.parse(readFileSync(manifestPath(ws), "utf8"));
}

function npmView(pkg, ...fields) {
  return sh("npm", ["view", pkg, ...fields], { stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function engineKeys(obj) {
  return Object.keys(obj ?? {}).filter(isEnginePackage).sort();
}

function declaredEngineVersions(manifest) {
  const found = new Map();
  for (const section of ["dependencies", "overrides"]) {
    for (const name of engineKeys(manifest[section])) {
      found.set(name, manifest[section][name]);
    }
  }
  return found;
}

function currentState() {
  const manifests = Object.fromEntries(WORKSPACES.map((ws) => [ws, readManifest(ws)]));
  const first = manifests[WORKSPACES[0]];
  const pinned = first.dependencies?.[DIRECT[0]];
  const issues = [];

  if (!pinned) {
    return { pinned: "", manifests, engineNames: [], issues: [`${WORKSPACES[0]} 没有声明 ${DIRECT[0]}`] };
  }

  const names = new Set();
  for (const ws of WORKSPACES) {
    const manifest = manifests[ws];
    for (const dep of DIRECT) {
      const version = manifest.dependencies?.[dep];
      if (!version) issues.push(`${ws} 未声明直接依赖 ${dep}`);
      else if (version !== pinned) issues.push(`${ws}/${dep}=${version}，与基准 ${pinned} 不一致`);
      if (version && /[\^~]/.test(version)) issues.push(`${ws}/${dep} 不是精确版本：${version}`);
    }

    const declared = declaredEngineVersions(manifest);
    for (const [name, version] of declared) {
      names.add(name);
      if (version !== pinned) issues.push(`${ws}/${name}=${version}，与基准 ${pinned} 不一致`);
    }

    const depDeclared = new Map();
    for (const name of engineKeys(manifest.dependencies)) depDeclared.set(name, manifest.dependencies[name]);
    const overrideDeclared = new Map();
    for (const name of engineKeys(manifest.overrides)) overrideDeclared.set(name, manifest.overrides[name]);
    for (const [name, version] of depDeclared) {
      if (overrideDeclared.has(name) && overrideDeclared.get(name) !== version) {
        issues.push(`${ws}/${name} 的 dependencies(${version}) 与 overrides(${overrideDeclared.get(name)}) 不一致`);
      }
    }
  }

  const overrideSets = WORKSPACES.map((ws) => engineKeys(manifests[ws].overrides).join("\n"));
  if (overrideSets[0] !== overrideSets[1]) {
    issues.push("两个 workspace 的 @earendil-works/* overrides 集合不一致");
  }

  return {
    pinned,
    manifests,
    engineNames: [...names].sort(),
    issues: [...new Set(issues)],
  };
}

/** 从 bun.lock 的包条目读取解析版本；bun.lock 是 JSONC，不做整文件 JSON.parse。 */
function lockedVersions(ws) {
  const file = path.join(ROOT, ws, "bun.lock");
  if (!existsSync(file)) return null;
  const text = readFileSync(file, "utf8");
  const out = {};
  const re = /"(@earendil-works\/[^"]+)"\s*:\s*\[\s*"\1@([^"]+)"/g;
  for (const match of text.matchAll(re)) out[match[1]] = match[2];
  return out;
}

function lockIssues(engineNames, expected) {
  const backend = lockedVersions("bun-backend");
  const sidecar = lockedVersions("bun-sidecar");
  const issues = [];
  if (!backend) issues.push("缺少 bun-backend/bun.lock");
  if (!sidecar) issues.push("缺少 bun-sidecar/bun.lock");
  if (!backend || !sidecar) return { backend, sidecar, issues };

  const direct = new Set(
    WORKSPACES.flatMap((ws) => engineKeys(readManifest(ws).dependencies)),
  );
  const resolved = new Set([
    ...direct,
    ...Object.keys(backend),
    ...Object.keys(sidecar),
  ]);

  for (const pkg of [...resolved].sort()) {
    const left = backend[pkg];
    const right = sidecar[pkg];
    if (left === undefined) issues.push(`bun-backend/bun.lock 缺少 ${pkg}`);
    if (right === undefined) issues.push(`bun-sidecar/bun.lock 缺少 ${pkg}`);
    if (left !== undefined && left !== expected) {
      issues.push(`bun-backend/bun.lock: ${pkg}=${left}，期望 ${expected}`);
    }
    if (right !== undefined && right !== expected) {
      issues.push(`bun-sidecar/bun.lock: ${pkg}=${right}，期望 ${expected}`);
    }
    if (left !== undefined && right !== undefined && left !== right) {
      issues.push(`${pkg} 两把锁不一致：backend=${left} / sidecar=${right}`);
    }
  }
  return { backend, sidecar, issues: [...new Set(issues)] };
}

function breakingSections(changelogText, fromVersion, toVersion) {
  const entries = changelogText.split(/\n## \[/).slice(1);
  const num = (value) => value.split("-")[0].split(".").map(Number);
  const cmp = (a, b) => {
    const [x, y, z] = num(a);
    const [p, q, r] = num(b);
    return x - p || y - q || z - r;
  };
  const hits = [];
  for (const chunk of entries) {
    const match = chunk.match(/^\]?([^\]\s]+)/);
    if (!match) continue;
    const ver = match[1];
    if (cmp(ver, fromVersion) <= 0 || cmp(ver, toVersion) > 0) continue;
    const section = chunk.split(/### Breaking Changes/)[1];
    if (section) hits.push({ ver, body: section.split(/\n###? /)[0].trim() });
  }
  return hits;
}

function snapshot(file) {
  return {
    exists: existsSync(file),
    text: existsSync(file) ? readFileSync(file, "utf8") : "",
  };
}

const state = currentState();
console.log("=".repeat(64));
console.log("pi 引擎受控升级");
console.log("=".repeat(64));
console.log(`当前锁定: ${state.pinned || "(未找到)"}`);
console.log(`引擎版本约束: ${state.engineNames.length} 项`);
if (state.issues.length > 0) {
  console.error(`✗ 当前声明不一致：\n  ${state.issues.join("\n  ")}`);
  process.exit(1);
}

let latest;
try {
  latest = npmView(DIRECT[0], "dist-tags.latest");
} catch (err) {
  console.error(`✗ 查询 npm latest 失败：${why(err)}\n  ——无法确认上游最新版，检查未完成。`);
  process.exit(1);
}
console.log(`npm latest: ${latest}`);

const target = CHECK_ONLY || targetArg === "latest" ? latest : targetArg;
if (!target) {
  console.error("✗ 缺少目标版本。用法：node scripts/upgrade-pi.mjs <version|latest> 或 --check");
  process.exit(1);
}
console.log(`目标版本: ${target}`);

for (const pkg of state.engineNames) {
  let resolved = "";
  try {
    resolved = sh("npm", ["view", `${pkg}@${target}`, "version"], { stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (err) {
    console.error(`✗ ${pkg}@${target} 在 npm 上取不到：${why(err)}`);
    process.exit(1);
  }
  if (!resolved) {
    console.error(`✗ ${pkg}@${target} 无返回版本`);
    process.exit(1);
  }
}
console.log(`✓ 全部 ${state.engineNames.length} 项 @earendil-works/* 声明在 ${target} 可用`);

const sameMajor = target.split(".")[0] === state.pinned.split(".")[0];
console.log(`跨 major: ${sameMajor ? "否" : "是（需 --force）"}`);

console.log("\n── 上游 CHANGELOG 中 current→target 之间的 Breaking Changes ──");
let breaking = null;
try {
  const changelog = sh("curl", ["-sSL", `https://unpkg.com/${DIRECT[0]}@${target}/CHANGELOG.md`]);
  breaking = breakingSections(changelog, state.pinned, target);
  if (breaking.length === 0) {
    console.log(`  （${state.pinned} → ${target} 之间无 Breaking Changes 段）`);
  } else {
    for (const entry of breaking) {
      console.log(`\n  [${entry.ver}]`);
      console.log(
        entry.body
          .split("\n")
          .filter((line) => line.trim())
          .map((line) => `    ${line.trim().slice(0, 160)}`)
          .join("\n"),
      );
    }
    console.log("\n  ⚠️ 逐条核对 bun-sidecar/src/kernel/pi-contract.ts 与契约测试。");
  }
} catch (err) {
  console.log(`  ⚠️ 未能获取 CHANGELOG：${why(err)}`);
  console.log("     Breaking 变更未核对，本次检查不完整。");
}

const beforeLocks = lockIssues(state.engineNames, state.pinned);
if (beforeLocks.issues.length === 0) {
  console.log("\n✓ 两把 bun.lock 的全部引擎包与声明版本一致");
} else {
  console.log(`\n⚠️ 当前锁文件有 ${beforeLocks.issues.length} 项不一致：\n  ${beforeLocks.issues.join("\n  ")}`);
}

if (CHECK_ONLY) {
  if (!breaking) {
    console.error("✗ 因 CHANGELOG 未取到，本次 check 未完成。");
    process.exit(3);
  }
  if (beforeLocks.issues.length > 0) process.exit(1);
  console.log("\n（--check：只读检查通过）");
  process.exit(0);
}

if (!sameMajor && !FORCE) {
  console.error("\n✗ 跨 major 升级需显式 --force。");
  process.exit(1);
}
if (state.pinned === target && beforeLocks.issues.length === 0 && !DRY) {
  console.log("\n目标与当前一致，锁文件完整，无需升级。");
  process.exit(0);
}

const files = [
  ...WORKSPACES.flatMap((ws) => [manifestPath(ws), path.join(ROOT, ws, "bun.lock")]),
  CONTRACT_FILE,
];
const backups = new Map(files.map((file) => [file, snapshot(file)]));

function restoreFiles() {
  const failures = [];
  for (const [file, original] of backups) {
    try {
      if (original.exists) writeFileSync(file, original.text, "utf8");
      else rmSync(file, { force: true });
    } catch (err) {
      failures.push(`${path.relative(ROOT, file)}: ${why(err)}`);
    }
  }
  if (!DRY) {
    for (const ws of WORKSPACES) {
      try {
        sh("bun", ["install", "--frozen-lockfile"], {
          cwd: path.join(ROOT, ws),
          stdio: "inherit",
        });
      } catch (err) {
        failures.push(`${ws} 恢复依赖失败: ${why(err)}`);
      }
    }
  }
  if (failures.length > 0) {
    console.error(`回滚期间仍有失败：\n  ${failures.join("\n  ")}`);
  }
}

let failed = false;
try {
  if (!DRY) {
    for (const ws of WORKSPACES) {
      const file = manifestPath(ws);
      const pkg = JSON.parse(backups.get(file).text);
      for (const section of ["dependencies", "overrides"]) {
        for (const name of engineKeys(pkg[section])) pkg[section][name] = target;
      }
      writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n", "utf8");
    }

    const contract = backups.get(CONTRACT_FILE).text;
    const nextContract = contract.replace(
      /export const PI_ENGINE_VERSION = "[^"]*";/,
      `export const PI_ENGINE_VERSION = "${target}";`,
    );
    if (nextContract === contract) throw new Error("pi-contract.ts 中找不到 PI_ENGINE_VERSION");
    writeFileSync(CONTRACT_FILE, nextContract, "utf8");
    console.log(`\n已写入两个 workspace 的 ${state.engineNames.length} 项引擎声明与 pi-contract.ts`);

    for (const ws of WORKSPACES) {
      sh("bun", ["install"], { cwd: path.join(ROOT, ws), stdio: "inherit" });
    }
  } else {
    console.log("\n（--dry-run：未写入声明、未安装依赖）");
  }

  console.log("\n── 验证：类型 ──");
  sh("bun", ["x", "tsc", "--noEmit"], { cwd: path.join(ROOT, "bun-sidecar"), stdio: "inherit" });

  console.log("\n── 验证：引擎契约与边界 ──");
  sh("bun", ["test", "tests/pi-contract.test.ts", "tests/engine-boundary.test.ts"], {
    cwd: path.join(ROOT, "bun-sidecar"),
    stdio: "inherit",
  });

  console.log("\n── 验证：sidecar + backend 全量测试 ──");
  sh("bun", ["test"], { cwd: path.join(ROOT, "bun-sidecar"), stdio: "inherit" });
  sh("bun", ["test"], { cwd: path.join(ROOT, "bun-backend"), stdio: "inherit" });

  if (!DRY) {
    const locks = lockIssues(state.engineNames, target);
    if (locks.issues.length > 0) throw new Error(`升级后锁校验失败：${locks.issues.join("；")}`);

    console.log("\n── 验证：真实前端消息往返（本地假模型，零额度） ──");
    sh("bun", ["scripts/verify-ui-chat-roundtrip.mjs"], { cwd: ROOT, stdio: "inherit" });
  }
} catch (err) {
  failed = true;
  console.error(`\n✗ 升级验证失败：${why(err)}`);
  if (DRY) {
    console.error("结论：--dry-run 验证失败，未改动任何文件。");
  } else {
    restoreFiles();
    console.error("结论：升级未完成，已恢复升级前状态。");
  }
}

if (failed) {
  process.exit(1);
}

if (DRY) {
  console.log(`\n结论：--dry-run 验证通过，目标 ${target} 未写入文件。`);
} else {
  console.log(`\n结论：升级到 ${target} 完成。`);
  console.log("已通过类型、契约、测试、锁文件与真实前端消息往返验证。");
  console.log("已部署产物可用 node scripts/swap-engine.mjs <产物目录> 替换引擎。");
}
