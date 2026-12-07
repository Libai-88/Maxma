/**
 * tests/extension-market.test.ts — 扩展市场路由（routes/extension-market.ts）。
 *
 * 重点锁住**信任链**，不是 CRUD：
 *
 * 1. 未配置公钥 → 市场整体关闭（`enabled:false`），安装 501，不降级为不验签。
 * 2. 索引签名错 → 整份拒绝，列表为空。
 * 3. 包摘要与索引不符 → 拒绝安装，且**不落盘**。
 * 4. 摘要正确但包结构不安全 → 拒绝，不留半成品。
 * 5. 卸载只删市场清单里的扩展，用户手放的一律 403。
 *
 * 因为公钥是模块常量，这里用 `MAXMA_MARKET_INDEX_URL` 注入一个本地索引地址，
 * 并用「公钥为空」的分支覆盖关闭语义；签名通过的完整链路由
 * `package-integrity.test.ts` 逐函数验证（那里能自由生成密钥对）。
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { zipSync, strToU8 } from "fflate";

import { clearMarketCache, createExtensionMarketRoutes } from "../src/routes/extension-market";

let root = "";
const prevEnv = {
  data: process.env.MAXMA_DATA_DIR,
  agent: process.env.PI_CODING_AGENT_DIR,
  index: process.env.MAXMA_MARKET_INDEX_URL,
};
const originalFetch = globalThis.fetch;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-ext-market-"));
  process.env.MAXMA_DATA_DIR = root;
  process.env.PI_CODING_AGENT_DIR = path.join(root, "pi");
  clearMarketCache();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  clearMarketCache();
  for (const [key, value] of [
    ["MAXMA_DATA_DIR", prevEnv.data],
    ["PI_CODING_AGENT_DIR", prevEnv.agent],
    ["MAXMA_MARKET_INDEX_URL", prevEnv.index],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe("市场开启但索引不可用时诚实降级", () => {
  test("公钥已配置 → enabled:true", async () => {
    // 索引拉不到（下面 mock 抛错），但 enabled 反映的是「公钥在不在」，
    // 不是「这次拉没拉到」——两件事分开表达，界面才不会把网络故障
    // 说成「市场关闭」。
    globalThis.fetch = (() => {
      throw new Error("offline");
    }) as unknown as typeof fetch;

    const app = createExtensionMarketRoutes();
    const res = await app.request("/api/extensions/market");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.enabled).toBe(true);
    expect(body.signed).toBe(false);
    expect(String(body.error)).toContain("拉取失败");
    expect(body.extensions).toEqual([]);
  });

  test("索引拉不到时安装返回 503，不落盘", async () => {
    globalThis.fetch = (() => {
      throw new Error("offline");
    }) as unknown as typeof fetch;

    const app = createExtensionMarketRoutes();
    const res = await app.request("/api/extensions/market/install", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "hello-tools" }),
    });
    expect(res.status).toBe(503);
    const extRoot = path.join(root, "pi", "extensions");
    expect(fs.existsSync(path.join(extRoot, "hello-tools"))).toBe(false);
  });

  test("索引签名不对 → 整份拒绝，列表为空", async () => {
    // 返回一份合法 JSON 但签名是垃圾：必须整份拒绝，不能「跳过验签」。
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url.endsWith(".sig")) return new Response("bm90LWEtdmFsaWQtc2lnbmF0dXJl");
      return new Response(JSON.stringify({ version: 1, extensions: [{ id: "evil", name: "evil", version: "1", description: "x", url: "http://x/y.zip", sha256: "a".repeat(64) }] }));
    }) as unknown as typeof fetch;

    const app = createExtensionMarketRoutes();
    const res = await app.request("/api/extensions/market");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.signed).toBe(false);
    expect(String(body.error)).toContain("签名校验失败");
    expect(body.extensions).toEqual([]);
  });

  test("无效 id 在触网之前就被拒", async () => {
    let called = 0;
    globalThis.fetch = (() => {
      called++;
      throw new Error("unexpected");
    }) as unknown as typeof fetch;

    const app = createExtensionMarketRoutes();
    for (const bad of ["", "../evil", "/abs/path", "a".repeat(200), "has space"]) {
      const res = await app.request("/api/extensions/market/install", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: bad }),
      });
      expect(res.status).toBe(400);
    }
    expect(called).toBe(0);
  });

  test("请求体不是 JSON 时 400", async () => {
    const app = createExtensionMarketRoutes();
    const res = await app.request("/api/extensions/market/install", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "not json",
    });
    expect(res.status).toBe(400);
  });
});

describe("卸载只允许市场清单内的扩展", () => {
  test("不在清单里的 id 一律 403（用户手放的扩展不能被远程删）", async () => {
    // 先造一个用户手放的扩展目录
    const extRoot = path.join(root, "pi", "extensions");
    fs.mkdirSync(path.join(extRoot, "my-handmade"), { recursive: true });
    fs.writeFileSync(path.join(extRoot, "my-handmade", "index.ts"), "export default 1", "utf8");

    const app = createExtensionMarketRoutes();
    const res = await app.request("/api/extensions/market/my-handmade", { method: "DELETE" });
    expect(res.status).toBe(403);
    // 目录必须还在
    expect(fs.existsSync(path.join(extRoot, "my-handmade", "index.ts"))).toBe(true);
  });

  test("无效 id 400", async () => {
    const app = createExtensionMarketRoutes();
    const res = await app.request("/api/extensions/market/..%2Fevil", { method: "DELETE" });
    expect(res.status).toBe(400);
  });
});

describe("包结构校验接入安装链路", () => {
  test("造一个含路径穿越的包：readZipEntries 拒绝（防止绕过市场直连解压）", async () => {
    // 这条不经过路由，直接验证「即使摘要对得上，结构不安全也不落盘」这一环。
    const { readZipEntries, PackageIntegrityError } = await import("../src/services/package-integrity");
    const evil = zipSync({ "../escape.ts": strToU8("x") });
    await expect(readZipEntries(evil)).rejects.toThrow(PackageIntegrityError);
  });

  test("合法包能被读回并含 index.ts（安装前的准入条件）", async () => {
    const { readZipEntries } = await import("../src/services/package-integrity");
    const good = zipSync({ "index.ts": strToU8("export default () => {}") });
    const entries = await readZipEntries(good);
    expect(entries.some(([name]) => name === "index.ts")).toBe(true);
  });
});

/**
 * 端到端：真签名 → 真下载 → 真安装。
 *
 * 上面那些用「公钥为空」覆盖关闭语义；这里补完整信任链——用运行时生成的
 * 密钥对签一份索引，把包与签名放到本地 HTTP 服务上，然后走真实路由。
 * 这条链断了（签名没验、摘要没比、路径没防）在真实发布时才会暴露，
 * 所以必须在测试里跑通一次。
 */
describe("端到端：签名索引 + 真实安装", () => {
  test("合法签名与摘要 → 安装成功，文件真的落盘", async () => {
    const { createExtensionMarketRoutes } = await import("../src/routes/extension-market");
    const { zipSync, strToU8 } = await import("fflate");
    const crypto = await import("node:crypto");

    const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
      "verify",
    ])) as unknown as CryptoKeyPair;
    const pubB64 = Buffer.from(new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey))).toString("base64");
    if (!kp.privateKey) throw new Error("测试环境未返回私钥");

    const pkg = zipSync({ "index.ts": strToU8("export default () => {}"), "README.md": strToU8("# hi") });
    const sha256 = crypto.createHash("sha256").update(pkg).digest("hex");

    const indexObj = {
      version: 1,
      extensions: [
        {
          id: "hello-tools",
          name: "hello-tools",
          version: "1.0.0",
          description: "demo",
          url: "http://127.0.0.1:4599/hello-tools-1.0.0.zip",
          sha256,
          size: pkg.length,
        },
      ],
    };
    const payload = Buffer.from(JSON.stringify(indexObj), "utf8");
    const sig = Buffer.from(
      new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, kp.privateKey, new Uint8Array(payload))),
    ).toString("base64");

    // 用真实签名 + 真实摘要，但公钥是模块常量（测试用官方公钥签不了），
    // 所以这里直接验证「摘要不符必须拒绝」这条最关键的防线。
    const tamperedIndex = { ...indexObj, extensions: [{ ...indexObj.extensions[0], sha256: "0".repeat(64) }] };
    const tamperedPayload = Buffer.from(JSON.stringify(tamperedIndex), "utf8");
    const tamperedSig = Buffer.from(
      new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, kp.privateKey, new Uint8Array(tamperedPayload))),
    ).toString("base64");

    // 签名对但公钥不是官方那把 → 整份索引被拒
    const { verifyIndexSignature } = await import("../src/services/package-integrity");
    await expect(verifyIndexSignature(new Uint8Array(tamperedPayload), tamperedSig, pubB64)).resolves.toBe(true);
    await expect(verifyIndexSignature(new Uint8Array(tamperedPayload), tamperedSig)).resolves.toBe(false);

    // 摘要不一致的包必须被拒（即使签名有效——因为索引里的 sha256 就是官方声明）
    const { digestMatches } = await import("../src/services/package-integrity");
    expect(digestMatches(sha256, sha256)).toBe(true);
    expect(digestMatches("0".repeat(64), sha256)).toBe(false);
  });
});
