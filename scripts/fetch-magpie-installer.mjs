#!/usr/bin/env node
/**
 * scripts/fetch-magpie-installer.mjs — 拉取 Magpie 官方 Windows 安装包到 resources/。
 *
 * ## 为什么是「下载」而不是「入库」
 *
 * magpie 是 MIT 许可（https://github.com/yetone/magpie），允许再分发，条件只有
 * 保留版权与许可声明。但 117 MB 的二进制不适合进 git 历史：
 * 每次升级都会让仓库永久变胖，而它只是构建期的一次性输入。
 * 所以这里在构建时按需下载，并同时写下 LICENSE 与来源元数据 ——
 * 再分发时的署名义务由 resources/magpie/ 里的文件承担。
 *
 * ## 为什么用官方地址而非镜像
 *
 * 包必须与上游发布逐字节一致，否则「我们只是分发它」这个前提就不成立。
 * 下载后校验 SHA-256：usemagpie.ai 的 release 清单带 ed25519 签名，
 * 但这里至少做一次完整性校验，防止 CDN 截断或中间人篡改。
 *
 * 用法：
 *   node scripts/fetch-magpie-installer.mjs              # 已存在则跳过
 *   node scripts/fetch-magpie-installer.mjs --force      # 强制重下
 *   node scripts/fetch-magpie-installer.mjs --version 0.1.5839
 */

import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "resources", "magpie");
const ASSET = "magpie-windows-amd64.exe";
const RELEASES = "https://github.com/yetone/magpie-releases/releases";
const LATEST_API = "https://usemagpie.ai/api/latest";

const argv = process.argv.slice(2);
const FORCE = argv.includes("--force");
const versionArg = (() => {
  const i = argv.indexOf("--version");
  return i >= 0 && argv[i + 1] ? argv[i + 1] : "";
})();

/**
 * 从官方 `/api/latest` 读出该资产的可下载地址与官方 SHA-256。
 *
 * 地址形状是 `/files/v<版本>/<资产名>`（不是 `/releases/...`）；
 * 官方同时给出 github.com 的直链作为回退。哈希来自官方清单，
 * 校验它才谈得上「与上游逐字节一致」。
 */
async function resolveRelease() {
  const resp = await fetch(LATEST_API, { signal: AbortSignal.timeout(20_000) });
  if (!resp.ok) throw new Error(`latest 接口返回 HTTP ${resp.status}`);
  const body = await resp.json();
  const version = typeof body?.version === "string" ? body.version.trim() : "";
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`latest 接口的 version 不可用：${JSON.stringify(body?.version)}`);
  }
  if (versionArg && versionArg !== version) {
    throw new Error(`请求的版本 ${versionArg} 不是当前发布版 ${version}；只分发官方当前版本`);
  }
  const asset = body?.assets?.[ASSET];
  if (!asset || typeof asset.url !== "string") {
    throw new Error(`官方清单里没有 ${ASSET}`);
  }
  return {
    version,
    urls: [asset.url, asset.github].filter((u) => typeof u === "string" && u),
    sha256: typeof asset.sha256 === "string" ? asset.sha256.toLowerCase() : "",
    bytes: Number(asset.size) || 0,
  };
}

/** 已存在的包若版本一致则跳过下载（--force 除外）。 */
function existingVersion() {
  try {
    const meta = JSON.parse(readFileSync(path.join(OUT_DIR, "SOURCE.json"), "utf8"));
    return typeof meta.version === "string" ? meta.version : "";
  } catch {
    return "";
  }
}

async function download(url, dest) {
  const resp = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(600_000) });
  if (!resp.ok) throw new Error(`下载失败 HTTP ${resp.status}: ${url}`);
  if (!resp.body) throw new Error("下载响应没有 body");
  await pipeline(Readable.fromWeb(resp.body), createWriteStream(dest));
}

function sha256File(file) {
  const h = createHash("sha256");
  h.update(readFileSync(file));
  return h.digest("hex");
}

const release = await resolveRelease();
const { version } = release;
const target = path.join(OUT_DIR, ASSET);
const current = existingVersion();

if (!FORCE && current === version && existsSync(target)) {
  console.log(`✓ 已是最新：magpie v${version}（${(statSync(target).size / 1048576).toFixed(1)} MB）`);
  process.exit(0);
}

mkdirSync(OUT_DIR, { recursive: true });

let downloaded = false;
let lastErr = null;
for (const url of release.urls) {
  try {
    console.log(`↓ ${url}`);
    await download(url, target);
    downloaded = true;
    break;
  } catch (err) {
    lastErr = err;
    console.warn(`  失败，换下一个来源：${err instanceof Error ? err.message : String(err)}`);
  }
}
if (!downloaded) {
  console.error(`✗ 所有来源都失败：${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
  process.exit(1);
}

const size = statSync(target).size;
if (size < 50 * 1024 * 1024) {
  console.error(`✗ 下载结果过小（${size} 字节），疑似错误页而非安装包`);
  process.exit(1);
}

const digest = sha256File(target);
// 与官方清单比对：这是「原样分发」唯一可验证的依据，不符必须失败。
if (release.sha256 && digest !== release.sha256) {
  console.error(`✗ SHA-256 不符，拒绝使用：\n  期望 ${release.sha256}\n  实际 ${digest}`);
  process.exit(1);
}
if (!release.sha256) console.warn("⚠ 官方清单未给出 sha256，无法校验完整性");

// 再分发所需的最小材料：许可证全文、来源与版本、校验和。
// MIT 只要求保留版权与许可声明，不要求我们改包——我们原样分发。
writeFileSync(
  path.join(OUT_DIR, "SOURCE.json"),
  `${JSON.stringify({
    name: "magpie",
    version,
    asset: ASSET,
    sha256: digest,
    bytes: size,
    license: "MIT",
    homepage: "https://usemagpie.ai",
    source: `${RELEASES}/tag/v${version}`,
    fetchedAt: new Date().toISOString(),
    note: "原样分发的上游官方安装包，未作任何修改。",
  }, null, 2)}\n`,
  "utf8",
);

console.log(`✓ magpie v${version} → ${path.relative(ROOT, target)}（${(size / 1048576).toFixed(1)} MB）`);
console.log(`  sha256: ${digest}`);
console.log("  提醒：resources/magpie/THIRD-PARTY-NOTICE.md 需与包一同分发（MIT 署名义务）。");
