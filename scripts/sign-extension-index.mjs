#!/usr/bin/env bun
/**
 * scripts/sign-extension-index.mjs — 生成并签名扩展市场索引。
 *
 * ## 信任链在这里闭合
 *
 * 客户端只验**这一份** `index.json` 的签名。它列出每个扩展包的 sha256，
 * 所以「索引可信」= 「清单里每个包都可信」。不必逐包签名，也不必在客户端
 * 放任何私钥相关逻辑。
 *
 * ## 用法
 *
 *   bun scripts/sign-extension-index.mjs --dir <扩展包目录> --out <输出目录>
 *
 * 目录结构约定：
 *
 *   <扩展包目录>/
 *     hello-tools/
 *       index.ts          ← 必需，扩展入口
 *       README.md
 *     another-ext/
 *       index.ts
 *
 * 每个子目录会被打成一个 `<id>-<version>.zip`，并算出 sha256。
 * 版本从该目录下 `package.json` 的 `version` 读；没有则用 `0.0.0`。
 *
 * 输出：
 *
 *   <输出目录>/index.json       ← 待签名（客户端拉的就是这个）
 *   <输出目录>/index.sig        ← 签名（base64）
 *   <输出目录>/<id>-<ver>.zip   ← 各扩展包
 *
 * 然后把这些文件作为 GitHub Release 资产发布，并把 index.sig 的内容
 * 作为 `x-market-signature` 响应头返回（GitHub Releases 不支持自定义头，
 * 所以客户端实际读的是 `<index-url>.sig` 旁边的文件——见下）。
 *
 * ## 私钥
 *
 * 从 `resources/market/private-key.pem`（base64 的 PKCS#8）读。**该文件已 gitignore。**
 * 丢失私钥 = 无法再签发新版本，只能生成新密钥对并更新客户端常量后重新发布。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { zipSync } from "fflate";

const args = process.argv.slice(2);
const get = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const sourceDir = get("--dir");
const outDir = get("--out");
if (!sourceDir || !outDir) {
  console.error("用法: bun scripts/sign-extension-index.mjs --dir <扩展包目录> --out <输出目录>");
  process.exit(2);
}
if (!fs.existsSync(sourceDir)) {
  console.error(`扩展包目录不存在: ${sourceDir}`);
  process.exit(2);
}

const privateKeyB64 = (() => {
  const keyPath = path.resolve("resources/market/private-key.pem");
  if (!fs.existsSync(keyPath)) {
    console.error(
      `找不到签名私钥: ${keyPath}\n` +
        "该文件不在版本控制里。生成新密钥对：\n" +
        "  bun -e 'const kp=await crypto.subtle.generateKey({name:\"Ed25519\"},true,[\"sign\",\"verify\"]);" +
        'const p=new Uint8Array(await crypto.subtle.exportKey("pkcs8",kp.privateKey));' +
        'const u=new Uint8Array(await crypto.subtle.exportKey("raw",kp.publicKey));' +
        "const fs=await import('node:fs');" +
        'fs.writeFileSync("resources/market/private-key.pem",Buffer.from(p).toString("base64"));' +
        'console.log(Buffer.from(u).toString("base64"))\'',
    );
    process.exit(2);
  }
  return fs.readFileSync(keyPath, "utf8").trim();
})();

/** 包下载地址前缀。`MAXMA_MARKET_PACKAGE_BASE` 可覆盖（本地测试用）。 */
function packageBaseUrl() {
  return (
    process.env.MAXMA_MARKET_PACKAGE_BASE ??
    "https://github.com/Libai-88/Maxma/releases/download/extensions"
  ).replace(/\/$/, "");
}

fs.mkdirSync(outDir, { recursive: true });

/** 递归收集目录下所有文件，返回 posix 相对路径。 */
function walk(root, prefix = "") {
  const out = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(root, entry.name);
    if (entry.isDirectory()) out.push(...walk(abs, rel));
    else if (entry.isFile()) out.push([rel, abs]);
  }
  return out;
}

const extensions = [];
/** 有扩展被跳过时置 true：退出码非零，CI 才不会把「索引不完整」当成功。 */
let rejected = false;
for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const id = entry.name;
  const dir = path.join(sourceDir, id);
  const files = walk(dir);

  if (!files.some(([rel]) => rel === "index.ts")) {
    console.warn(`跳过 ${id}：缺少 index.ts`);
    continue;
  }

  // 版本从 package.json 读；缺省 0.0.0（允许首版不写版本号）。
  let version = "0.0.0";
  let description = "";
  let author;
  let homepage;
  const pkgFile = files.find(([rel]) => rel === "package.json");
  if (pkgFile) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgFile[1], "utf8"));
      if (typeof pkg.version === "string") version = pkg.version;
      if (typeof pkg.description === "string") description = pkg.description;
      if (typeof pkg.author === "string") author = pkg.author;
      if (typeof pkg.homepage === "string") homepage = pkg.homepage;
    } catch {
      console.warn(`警告：${id}/package.json 解析失败，使用默认版本`);
    }
  }

  // 依赖完整性：声明的 dependencies 必须在 <ext>/node_modules 里。
  //
  // 为什么在打包时查而不是安装时查：作者自己发现问题，比用户装完看到
  // 「无法加载」好得多。Maxma 不去拉依赖树——那棵树不在签名范围内，
  // 等于绕过整个市场机制。
  const deps = pkgFile ? (JSON.parse(fs.readFileSync(pkgFile[1], "utf8")).dependencies ?? {}) : {};
  const depNames = Object.keys(deps);
  const missingDeps = depNames.filter((name) => !fs.existsSync(path.join(dir, "node_modules", ...name.split("/"))));
  if (missingDeps.length > 0) {
    console.error(`\n[拒绝打包] ${id} 声明了但未随包的依赖：${missingDeps.join("、")}`);
    console.error(`  请在 ${dir}/node_modules 下补齐，或从 dependencies 里删掉。`);
    console.error(`  扩展的依赖必须随包分发：运行时去拉依赖树会绕过签名校验。\n`);
    rejected = true;
    continue;
  }

  const archiveEntries = {};
  for (const [rel, abs] of files) archiveEntries[rel] = new Uint8Array(fs.readFileSync(abs));
  const archive = zipSync(archiveEntries, { level: 9 });

  const fileName = `${id}-${version}.zip`;
  fs.writeFileSync(path.join(outDir, fileName), archive);
  const sha256 = crypto.createHash("sha256").update(archive).digest("hex");

  extensions.push({
    id,
    name: id,
    version,
    description: description || `扩展 ${id}`,
    ...(author ? { author } : {}),
    ...(homepage ? { homepage } : {}),
    // 包地址前缀可覆盖：本地测试指向 http 服务，生产默认走 GitHub Release。
    url: `${packageBaseUrl()}/${fileName}`,
    sha256,
    size: archive.length,
    ...(depNames.length > 0 ? { dependencies: depNames } : {}),
  });
  console.log(`打包 ${id} v${version} -> ${fileName} (${archive.length} 字节)`);
}

extensions.sort((a, b) => a.id.localeCompare(b.id));
const index = { version: 1, generated_at: new Date().toISOString(), extensions };
// 关键：签名覆盖的是**这份字节**，客户端解析前先验它。
const payload = Buffer.from(JSON.stringify(index, null, 2) + "\n", "utf8");
fs.writeFileSync(path.join(outDir, "index.json"), payload);

const privateKey = await crypto.subtle.importKey(
  "pkcs8",
  Buffer.from(privateKeyB64, "base64"),
  { name: "Ed25519" },
  false,
  ["sign"],
);
const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, privateKey, new Uint8Array(payload)));
fs.writeFileSync(path.join(outDir, "index.sig"), Buffer.from(signature).toString("base64") + "\n");

if (rejected) {
  console.error("\n有扩展因依赖不全被跳过，索引已生成但**不完整**——修好后重跑。");
}
console.log(`\n索引已签名：${extensions.length} 个扩展`);
console.log(`  ${path.join(outDir, "index.json")}`);
console.log(`  ${path.join(outDir, "index.sig")}`);
console.log(`\n发布：把 index.json / index.sig / *.zip 作为 GitHub Release 'extensions' 的资产上传。`);

// 显式退出：被跳过说明索引不完整，构建应当失败。
if (rejected) process.exit(1);
