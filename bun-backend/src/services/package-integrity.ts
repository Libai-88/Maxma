/**
 * services/package-integrity.ts — 第三方包（技能 / 扩展）的下载校验与验签。
 *
 * ## 为什么抽成独立模块
 *
 * 这套 ZIP 校验原本内联在 `routes/capabilities.ts` 的技能市场安装里（约 150 行）。
 * 扩展市场需要**完全相同**的防护——路径穿越、条目上限、解压炸弹、目录声明不一致，
 * 一条都不能少。复制一份就是两份会漂移的实现：一边修了洞另一边没修，而这类洞
 * 是「写到你磁盘任意位置」，漏一次就是事故。
 *
 * ## 校验分两层，顺序不能反
 *
 * 1. **结构层**（`readZipEntries`）：只信任 ZIP 自己的中央目录，逐项核对
 *    条目数、声明大小、压缩方式、路径合法性、是否符号链接。任何不一致直接抛。
 * 2. **来源层**（`verifyIndexSignature` / `verifySha256`）：官方私钥签过的
 *    `index.json` 才被采信；包体按 index 里的 sha256 逐字节比对。
 *
 * 结构层防「包会弄坏你的文件系统」，来源层防「包不是你审核过的那个」。
 * 前者不能替代后者：一个结构完全合法、路径完全干净的包，仍然可以是恶意代码。
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

// ─────────────────────────────────────────────────────────────
// 限额（技能与扩展共用；扩展包通常更小，但不单独放宽）
// ─────────────────────────────────────────────────────────────

/** 下载压缩包体积上限。 */
export const MAX_ARCHIVE_BYTES = 25 * 1024 * 1024;
/** 解压后总体积上限（防解压炸弹）。 */
export const MAX_UNPACKED_BYTES = 20 * 1024 * 1024;
/** 条目数上限。 */
export const MAX_ENTRIES = 250;

export class PackageIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PackageIntegrityError";
  }
}

/** 单个 ZIP 条目：规范化后的 posix 相对路径 + 内容。 */
export type ZipEntry = readonly [path: string, contents: Uint8Array];

/**
 * 解析并校验 ZIP，返回全部**文件**条目（目录条目丢弃）。
 *
 * 只读中央目录来定尺寸，再用 fflate 实际解压，最后逐项比对
 * 「实际内容长度 == 中央目录声明长度」——不一致说明包被改过或生成器有问题。
 */
export async function readZipEntries(archive: Uint8Array): Promise<ZipEntry[]> {
  if (archive.length < 22) throw new PackageIntegrityError("压缩包大小无效");
  if (archive.length > MAX_ARCHIVE_BYTES) throw new PackageIntegrityError("压缩包超过 25 MB");

  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const eocdStart = Math.max(0, archive.length - 65_557);
  let eocd = -1;
  for (let offset = archive.length - 22; offset >= eocdStart; offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (
    eocd < 0 ||
    view.getUint16(eocd + 4, true) !== 0 ||
    view.getUint16(eocd + 6, true) !== 0 ||
    view.getUint16(eocd + 8, true) !== view.getUint16(eocd + 10, true) ||
    eocd + 22 + view.getUint16(eocd + 20, true) !== archive.length
  ) {
    throw new PackageIntegrityError("ZIP 目录无效或不支持分卷压缩包");
  }

  const entryCount = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (
    entryCount < 1 ||
    entryCount > MAX_ENTRIES ||
    entryCount === 0xffff ||
    centralSize === 0xffffffff ||
    centralOffset === 0xffffffff ||
    centralOffset + centralSize > eocd
  ) {
    throw new PackageIntegrityError("ZIP 文件数量或目录无效");
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  const declaredSizes = new Map<string, number>();
  let totalDeclaredBytes = 0;
  let cursor = centralOffset;

  for (let index = 0; index < entryCount; index++) {
    if (cursor + 46 > centralOffset + centralSize || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new PackageIntegrityError("ZIP 中央目录损坏");
    }
    const flags = view.getUint16(cursor + 8, true);
    const compression = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const externalAttributes = view.getUint32(cursor + 38, true);
    const recordEnd = cursor + 46 + nameLength + extraLength + commentLength;

    if (
      recordEnd > centralOffset + centralSize ||
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      (flags & 1) !== 0 ||
      (compression !== 0 && compression !== 8)
    ) {
      throw new PackageIntegrityError("ZIP 包含不支持或无效的文件条目");
    }

    const archivePath = decoder
      .decode(archive.subarray(cursor + 46, cursor + 46 + nameLength))
      .replace(/\\/g, "/");
    const isDirectory = archivePath.endsWith("/");
    const normalizedParts = archivePath.split("/").filter((part) => (isDirectory && part === "" ? false : true));

    if (
      !archivePath ||
      archivePath.startsWith("/") ||
      /^[a-z]:/i.test(archivePath) ||
      normalizedParts.some((part) => !part || part === "." || part === "..") ||
      ((externalAttributes >>> 16) & 0xf000) === 0xa000
    ) {
      throw new PackageIntegrityError("压缩包包含不安全的文件路径");
    }
    if (isDirectory && (compressedSize !== 0 || uncompressedSize !== 0)) {
      throw new PackageIntegrityError("ZIP 目录条目包含意外数据");
    }
    if (!isDirectory) {
      totalDeclaredBytes += uncompressedSize;
      if (totalDeclaredBytes > MAX_UNPACKED_BYTES) throw new PackageIntegrityError("解压后超过 20 MB");
      declaredSizes.set(archivePath, uncompressedSize);
    }
    cursor = recordEnd;
  }

  if (cursor !== centralOffset + centralSize) throw new PackageIntegrityError("ZIP 中央目录长度不匹配");

  const entries = await inflate(archive, entryCount);
  if (
    entries.length !== declaredSizes.size ||
    entries.some(([name, contents]) => declaredSizes.get(name) !== contents.length)
  ) {
    throw new PackageIntegrityError("ZIP 实际内容与目录声明不一致");
  }
  return entries;
}

/** fflate 解压，带条目数与解压体积上限。 */
async function inflate(archive: Uint8Array, expectedEntries: number): Promise<ZipEntry[]> {
  const { Unzip, UnzipInflate, UnzipPassThrough } = await import("fflate");
  const { promise, resolve, reject } = Promise.withResolvers<ZipEntry[]>();
  {
    const files: ZipEntry[] = [];
    let entryCount = 0;
    let completedCount = 0;
    let totalOutputBytes = 0;
    let settled = false;

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      reject(new PackageIntegrityError(message));
    };

    const unzip = new Unzip((file) => {
      if (settled) {
        void file.terminate();
        return;
      }
      entryCount++;
      if (entryCount > MAX_ENTRIES || entryCount > expectedEntries) {
        fail("文件数量无效或超过 250 个");
        void file.terminate();
        return;
      }
      const normalized = file.name.replace(/\\/g, "/");
      const isDirectory = normalized.endsWith("/");
      const parts = normalized.split("/").filter((part) => !(isDirectory && part === ""));
      if (
        !normalized ||
        normalized.startsWith("/") ||
        /^[a-z]:/i.test(normalized) ||
        parts.some((part) => !part || part === "." || part === "..")
      ) {
        fail("压缩包包含不安全的文件路径");
        void file.terminate();
        return;
      }

      const pieces: Uint8Array[] = [];
      let fileBytes = 0;
      file.ondata = (error, data, final) => {
        if (settled) {
          void file.terminate();
          return;
        }
        if (error) {
          fail("ZIP 解压失败: " + String(error));
          void file.terminate();
          return;
        }
        if (data?.length) {
          fileBytes += data.length;
          totalOutputBytes += data.length;
          if (totalOutputBytes > MAX_UNPACKED_BYTES) {
            fail("解压后超过 20 MB");
            void file.terminate();
            return;
          }
          pieces.push(data);
        }
        if (final) {
          completedCount++;
          if (!isDirectory) {
            const contents = new Uint8Array(fileBytes);
            let offset = 0;
            for (const piece of pieces) {
              contents.set(piece, offset);
              offset += piece.length;
            }
            files.push([normalized, contents]);
          }
          if (entryCount === expectedEntries && completedCount === expectedEntries && !settled) {
            settled = true;
            resolve(files);
          }
        }
      };
      try {
        file.start();
      } catch (error) {
        fail("ZIP 解压失败: " + String(error));
      }
    });

    unzip.register(UnzipInflate);
    unzip.register(UnzipPassThrough);
    try {
      unzip.push(archive, true);
      if (!settled && (entryCount !== expectedEntries || completedCount !== expectedEntries)) {
        fail("ZIP 文件条目不完整");
      }
    } catch (error) {
      fail("ZIP 解压失败: " + (error instanceof Error ? error.message : String(error)));
    }
  }
  return promise;
}

/**
 * 把条目安全落盘到目标目录（原子：先写临时目录，成功后 rename）。
 *
 * `rootPrefix` 用来剥掉包内多余的外层目录（`my-ext/SKILL.md` → `SKILL.md`）。
 */
export function writeZipEntries(target: string, entries: ZipEntry[], rootPrefix = ""): void {
  const temp = `${target}.install-${crypto.randomUUID()}`;
  try {
    fs.mkdirSync(temp, { recursive: true });
    for (const [archivePath, contents] of entries) {
      const relative = rootPrefix && archivePath.startsWith(rootPrefix) ? archivePath.slice(rootPrefix.length) : archivePath;
      if (!relative) continue;
      const destination = path.resolve(temp, relative);
      if (!destination.startsWith(path.resolve(temp) + path.sep)) {
        throw new PackageIntegrityError("文件路径越界");
      }
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, contents, { flag: "wx" });
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(temp, target);
  } catch (error) {
    fs.rmSync(temp, { recursive: true, force: true });
    throw error;
  }
}

// ─────────────────────────────────────────────────────────────
// 签名与摘要
// ─────────────────────────────────────────────────────────────

/**
 * 官方扩展市场公钥（Ed25519 raw, base64）。空串表示「未配置」→ 市场整体关闭。
 *
 * 私钥在 `resources/market/private-key.pem`（**已 gitignore**，绝不进版本控制：
 * 泄露等于任何人可签发「官方」包，整个信任模型归零）。这里只放公钥——
 * 它本来就是公开的，写进源码反而保证「构建产物里的公钥就是你看到的那一个」，
 * 不依赖运行时读文件（便携包里容易漏拷）。
 *
 * 轮换：生成新密钥对 → 更新本常量 → 用新私钥重签 index.json。
 * 旧公钥签的索引在轮换后会被拒绝，所以轮换要配合重新发布索引。
 */
export const MARKET_PUBLIC_KEY_B64 = "IXwqEll8xlx2ULAW+QBCEx/Rmoe74q9NDiqQrQXOGQQ=";

/**
 * 校验市场索引的 Ed25519 签名。
 *
 * `index.json` 是信任根：它列出每个扩展的 `sha256`。**只验这一份签名**，
 * 就能信它列的全部摘要——不必逐包签名，也不必在客户端存任何私钥相关逻辑。
 *
 * @param payload  签名的原始字节（**不是**解析后的对象：重序列化会改字节序）
 * @param signature base64 签名（64 字节）
 */
export async function verifyIndexSignature(
  payload: Uint8Array,
  signatureB64: string,
  publicKeyB64 = MARKET_PUBLIC_KEY_B64,
): Promise<boolean> {
  if (!publicKeyB64) return false;
  try {
    const publicKey = await crypto.subtle.importKey(
      "raw",
      Buffer.from(publicKeyB64, "base64"),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    // Buffer 的底层可能是 SharedArrayBuffer，WebCrypto 只收 ArrayBuffer 视图；
    // 复制成独立 Uint8Array 让类型与运行时都成立（签名只有 64 字节，代价可忽略）。
    const signature = new Uint8Array(Buffer.from(signatureB64, "base64"));
    const body = new Uint8Array(payload);
    return await crypto.subtle.verify({ name: "Ed25519" }, publicKey, signature, body);
  } catch {
    // 公钥格式坏 / 签名格式坏一律视为验签失败（fail-closed）。
    return false;
  }
}

/** 常量时间比较两个 hex 摘要。 */
export function sha256Hex(data: Uint8Array): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

/** 摘要比对；长度或内容任一不符即 false。 */
export function digestMatches(expectedHex: string, actualHex: string): boolean {
  const a = Buffer.from(expectedHex.toLowerCase(), "hex");
  const b = Buffer.from(actualHex.toLowerCase(), "hex");
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}
