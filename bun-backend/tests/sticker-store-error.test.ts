/**
 * tests/sticker-store-error.test.ts — 收藏/最近文件的坏 YAML 不得被当成空集合。
 *
 * 原实现 `catch { return {} }` 把「文件存在但解析失败」降级成空；下一次写入
 * （POST/DELETE favorites）会把用户全部收藏覆盖成 1 条。区分：
 *   - ENOENT → 建默认文件并返回空（正常首启）；
 *   - 存在但读不了/解析失败 → 503，且拒绝写入（保住原文件）。
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { authHeaderFor } from "./_helpers/auth";

let dataDir = "";
let prevDataDir: string | undefined;
let prevBundleDir: string | undefined;

const favFile = () => path.join(dataDir, "api", "data", "sticker_favorites.yaml");

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function removeDirWithRetry(dir: string): void {
  for (let i = 0; i < 40; i++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      sleepSync(50);
    }
  }
}

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-stk-err-"));
  prevDataDir = process.env.MAXMA_DATA_DIR;
  prevBundleDir = process.env.MAXMA_BUNDLE_DIR;
  process.env.MAXMA_DATA_DIR = dataDir;
  process.env.MAXMA_BUNDLE_DIR = dataDir;
  fs.mkdirSync(path.join(dataDir, "api", "data"), { recursive: true });
  // stickersDir() = bundleDir/config/stickers，随机接口要用。
  const cat = path.join(dataDir, "config", "stickers", "开心");
  fs.mkdirSync(cat, { recursive: true });
  fs.writeFileSync(path.join(cat, "a.webp"), Buffer.alloc(8));
});

afterEach(() => {
  if (prevDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = prevDataDir;
  if (prevBundleDir === undefined) delete process.env.MAXMA_BUNDLE_DIR;
  else process.env.MAXMA_BUNDLE_DIR = prevBundleDir;
  removeDirWithRetry(dataDir);
});

async function makeApp() {
  const { createApp } = await import("../src/server");
  return createApp();
}

describe("sticker_favorites.yaml 存储错误", () => {
  test("文件不存在时 GET 建默认并返回空收藏", async () => {
    const app = await makeApp();
    const res = await app.request("/api/stickers/favorites", { headers: authHeaderFor(dataDir) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ favorites: [] });
  });

  test("文件损坏时 GET 报 503，不返回空收藏", async () => {
    fs.writeFileSync(favFile(), "not: [valid");
    const app = await makeApp();
    const res = await app.request("/api/stickers/favorites", { headers: authHeaderFor(dataDir) });
    expect(res.status).toBe(503);
  });

  test("文件损坏时写入被拒绝，原文件不被覆盖", async () => {
    const corrupt = "favorites: [oops\n";
    fs.writeFileSync(favFile(), corrupt);
    const app = await makeApp();
    const h = authHeaderFor(dataDir);

    const post = await app.request("/api/stickers/favorites", {
      method: "POST",
      headers: { ...h, "content-type": "application/json" },
      body: JSON.stringify({ category: "开心", filename: "a.webp" }),
    });
    expect(post.status).toBe(503);
    expect(fs.readFileSync(favFile(), "utf8")).toBe(corrupt);

    const del = await app.request(
      `/api/stickers/favorites?category=${encodeURIComponent("开心")}&filename=a.webp`,
      { method: "DELETE", headers: h },
    );
    expect(del.status).toBe(503);
    expect(fs.readFileSync(favFile(), "utf8")).toBe(corrupt);
  });

  test("正常文件仍能读取与写入（无回归）", async () => {
    fs.writeFileSync(favFile(), 'favorites:\n  - category: 开心\n    filename: a.webp\n');
    const app = await makeApp();
    const h = authHeaderFor(dataDir);

    const get = await app.request("/api/stickers/favorites", { headers: h });
    expect(get.status).toBe(200);
    const body = (await get.json()) as { favorites: Array<{ filename: string }> };
    expect(body.favorites).toHaveLength(1);

    const del = await app.request(
      `/api/stickers/favorites?category=${encodeURIComponent("开心")}&filename=a.webp`,
      { method: "DELETE", headers: h },
    );
    expect(del.status).toBe(200);
    const after = (await (await app.request("/api/stickers/favorites", { headers: h })).json()) as {
      favorites: unknown[];
    };
    expect(after.favorites).toHaveLength(0);
  });
});
