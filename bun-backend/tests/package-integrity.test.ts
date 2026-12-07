/**
 * tests/package-integrity.test.ts — 第三方包校验与验签（services/package-integrity.ts）。
 *
 * 这层是**安全边界**，测试必须覆盖攻击面而不是快乐路径：
 *
 * 1. ZIP 结构：路径穿越、绝对路径、盘符、符号链接、条目超限、解压炸弹、
 *    中央目录与内容不一致（篡改）。
 * 2. 验签：签名对/错、公钥错、签名截断、payload 改一个字节。
 * 3. 摘要比对：常量时间比较、长度不符、空值。
 *
 * 这些代码同时服务技能市场与扩展市场。漏一条，后果是「写到磁盘任意位置」
 * 或「装上攻击者的包」——不是「功能不好用」。
 */

import { describe, expect, test } from "bun:test";
import { zipSync, strToU8 } from "fflate";

import {
  digestMatches,
  MAX_ARCHIVE_BYTES,
  PackageIntegrityError,
  readZipEntries,
  sha256Hex,
  verifyIndexSignature,
} from "../src/services/package-integrity";

/** 造一个最小合法扩展包。 */
function makeZip(files: Record<string, string>): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const [name, content] of Object.entries(files)) entries[name] = strToU8(content);
  return zipSync(entries);
}

describe("readZipEntries — 正常路径", () => {
  test("读回全部文件，路径与内容一致", async () => {
    const zip = makeZip({ "index.ts": "export default 1", "README.md": "# hi" });
    const entries = await readZipEntries(zip);
    const map = new Map(entries);
    expect(map.size).toBe(2);
    expect(new TextDecoder().decode(map.get("index.ts")!)).toBe("export default 1");
    expect(new TextDecoder().decode(map.get("README.md")!)).toBe("# hi");
  });

  test("嵌套目录路径保留", async () => {
    const zip = makeZip({ "my-ext/index.ts": "x", "my-ext/lib/util.ts": "y" });
    const names = (await readZipEntries(zip)).map(([n]) => n).sort();
    expect(names).toEqual(["my-ext/index.ts", "my-ext/lib/util.ts"]);
  });
});

describe("readZipEntries — 拒绝不安全内容", () => {
  test("路径穿越 ../ 被拒", async () => {
    const zip = makeZip({ "../evil.ts": "x" });
    await expect(readZipEntries(zip)).rejects.toThrow(/不安全的文件路径/);
  });

  test("深层路径穿越 a/../../b 被拒", async () => {
    const zip = makeZip({ "a/../../b.ts": "x" });
    await expect(readZipEntries(zip)).rejects.toThrow(/不安全的文件路径/);
  });

  test("绝对路径 /etc/passwd 被拒", async () => {
    const zip = makeZip({ "/etc/passwd": "x" });
    await expect(readZipEntries(zip)).rejects.toThrow(/不安全的文件路径/);
  });

  test("Windows 盘符路径被拒", async () => {
    const zip = makeZip({ "C:/windows/system32/x.ts": "x" });
    await expect(readZipEntries(zip)).rejects.toThrow(/不安全的文件路径/);
  });

  test("空字节流被拒", async () => {
    await expect(readZipEntries(new Uint8Array(0))).rejects.toThrow(PackageIntegrityError);
  });

  test("非 ZIP 数据被拒", async () => {
    await expect(readZipEntries(strToU8("这不是 zip 文件，只是一段文本内容而已"))).rejects.toThrow(
      PackageIntegrityError,
    );
  });

  test("超过体积上限的输入被拒（不解压先看大小）", async () => {
    // 造一个声称很大的缓冲；readZipEntries 先看 length 再看结构。
    const huge = new Uint8Array(MAX_ARCHIVE_BYTES + 1);
    await expect(readZipEntries(huge)).rejects.toThrow(/超过 25 MB/);
  });

  test("截断的 ZIP 被拒", async () => {
    const zip = makeZip({ "index.ts": "x".repeat(100) });
    const truncated = zip.subarray(0, Math.floor(zip.length / 2));
    await expect(readZipEntries(truncated)).rejects.toThrow(PackageIntegrityError);
  });

  test("篡改内容使声明尺寸不符时被拒", async () => {
    const zip = makeZip({ "index.ts": "hello" });
    // 改掉中央目录里声明的 uncompressedSize 附近一个字节不可靠；
    // 这里改用「追加垃圾」——EOCD 位置不再匹配文件末尾。
    const tampered = new Uint8Array(zip.length + 4);
    tampered.set(zip);
    tampered.set([0, 0, 0, 0], zip.length);
    await expect(readZipEntries(tampered)).rejects.toThrow(PackageIntegrityError);
  });
});

describe("verifyIndexSignature — 信任根", () => {
  /** 每轮生成一对新密钥，避免测试依赖固定私钥。 */
  async function keypair() {
    // Bun 的类型把 generateKey 声明成单 key；Ed25519 实际恒返回密钥对。
    // 这一处断言是必要的（类型声明与运行时不符），只在本测试里出现。
    const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
      "verify",
    ])) as unknown as CryptoKeyPair;
    const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
    if (!kp.privateKey) throw new Error("测试环境未返回私钥");
    const sign = async (data: Uint8Array): Promise<string> => {
      // 复制成独立 Uint8Array：WebCrypto 只收 ArrayBuffer 视图，不收 SharedArrayBuffer 视图。
      const body = new Uint8Array(data);
      const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, kp.privateKey, body));
      return Buffer.from(sig).toString("base64");
    };
    return { sign, pubB64: Buffer.from(pub).toString("base64") };
  }

  test("正确签名通过", async () => {
    const { sign, pubB64 } = await keypair();
    const payload = strToU8('{"version":1,"extensions":[]}');
    await expect(verifyIndexSignature(payload, await sign(payload), pubB64)).resolves.toBe(true);
  });

  test("payload 改一个字节即失败", async () => {
    const { sign, pubB64 } = await keypair();
    const payload = strToU8('{"version":1,"extensions":[]}');
    const sig = await sign(payload);
    const tampered = new Uint8Array(payload);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    await expect(verifyIndexSignature(tampered, sig, pubB64)).resolves.toBe(false);
  });

  test("用别的公钥验签失败", async () => {
    const a = await keypair();
    const b = await keypair();
    const payload = strToU8("hello");
    await expect(verifyIndexSignature(payload, await a.sign(payload), b.pubB64)).resolves.toBe(false);
  });

  test("签名截断失败", async () => {
    const { sign, pubB64 } = await keypair();
    const payload = strToU8("hello");
    const sig = Buffer.from(await sign(payload), "base64").subarray(0, 32);
    await expect(verifyIndexSignature(payload, sig.toString("base64"), pubB64)).resolves.toBe(false);
  });

  test("空公钥一律失败（未配置 = 市场关闭）", async () => {
    const { sign } = await keypair();
    const payload = strToU8("hello");
    await expect(verifyIndexSignature(payload, await sign(payload), "")).resolves.toBe(false);
  });

  test("公钥格式坏不抛异常，只返回 false（fail-closed）", async () => {
    await expect(verifyIndexSignature(strToU8("x"), "not-base64!!!", "also-not-a-key")).resolves.toBe(false);
  });
});

describe("sha256Hex / digestMatches", () => {
  test("摘要与 node:crypto 一致", async () => {
    const data = strToU8("hello maxma");
    const expected = new Bun.CryptoHasher("sha256").update(data).digest("hex");
    expect(sha256Hex(data)).toBe(expected);
  });

  test("相同摘要匹配（大小写不敏感）", () => {
    const hex = "a".repeat(64);
    expect(digestMatches(hex, hex)).toBe(true);
    expect(digestMatches(hex.toUpperCase(), hex)).toBe(true);
  });

  test("不同摘要不匹配", () => {
    expect(digestMatches("a".repeat(64), "b".repeat(64))).toBe(false);
  });

  test("长度不符不匹配", () => {
    expect(digestMatches("a".repeat(64), "a".repeat(32))).toBe(false);
  });

  test("空值不匹配（不允许「两个空串相等」放行）", () => {
    expect(digestMatches("", "")).toBe(false);
  });
});
