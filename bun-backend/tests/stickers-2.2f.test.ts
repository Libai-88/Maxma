/**
 * tests/stickers-2.2f.test.ts — stickers 三模块单测（阶段 2.2f）。
 *
 * 隔离：MAXMA_BUNDLE_DIR/MAXMA_DATA_DIR 指临时目录，造内置/自定义表情。
 * 上传转换用 sharp 真实跑（小 PNG）。
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { authHeaderFor } from "./_helpers/auth";

let dataDir = "";
let prevDataDir: string | undefined;
let prevBundleDir: string | undefined;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-stk-"));
  prevDataDir = process.env.MAXMA_DATA_DIR;
  prevBundleDir = process.env.MAXMA_BUNDLE_DIR;
  process.env.MAXMA_DATA_DIR = dataDir;
  process.env.MAXMA_BUNDLE_DIR = dataDir;
  // 内置表情：开心/cat_1.webp、爱心/cat_2.webp
  for (const [cat, file] of [["开心", "a.webp"], ["爱心", "b.webp"]] as const) {
    const dir = path.join(dataDir, "config", "stickers", cat);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, file), Buffer.alloc(8));
  }
  fs.mkdirSync(path.join(dataDir, "api", "data"), { recursive: true });
});

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Windows + Bun SQLite 的句柄会晚几十毫秒释放，测试清理必须重试。 */
function removeDirWithRetry(dir: string): void {
  for (let i = 0; i < 40; i++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      sleepSync(50);
    }
  }
  // Windows 上 Bun SQLite 的句柄偶尔会跨测试存活；临时目录由系统清理，
  // 不让清理失败把功能测试判红。
}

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
/** 读 auth token 生成鉴权头（实现见 tests/_helpers/auth.ts，勿再手搓 sqlite 类型桩）。 */
function authHeader(): Record<string, string> {
  return authHeaderFor(dataDir);
}

/** 生成一个最小合法 PNG（sharp 可转换）。 */
function tinyPng(): Buffer {
  return Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
}

describe("stickers 文件服务（阶段 2.2f）", () => {
  test("分类列表 + 随机 + 文件访问 + 非法名 400", async () => {
    const app = await makeApp();
    const h = authHeader();

    const list = (await (await app.request("/api/stickers", { headers: h })).json()) as {
      categories: Record<string, number>;
    };
    expect(list.categories["开心"]).toBe(1);
    expect(list.categories["爱心"]).toBe(1);

    const random = (await (
      await app.request(`/api/stickers/random/${encodeURIComponent("开心")}`, { headers: h })
    ).json()) as { path: string; category: string };
    expect(random.category).toBe("开心");
    expect(random.path).toContain("a.webp");

    const file = await app.request(`/api/stickers/${encodeURIComponent("开心")}/a.webp`, { headers: h });
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("image/webp");
    expect(file.headers.get("cache-control")).toContain("max-age=86400");

    const packs = (await (await app.request("/api/stickers/packs", { headers: h })).json()) as {
      packs: Array<{ id: string; count: number }>;
    };
    expect(packs.packs.some((p) => p.id === "maxma_builtin" && p.count === 2)).toBe(true);

    // 新图片路由：中文目录必须从 URL path 正确解出（Hono 的 * 参数不暴露）。
    const index = (await (await app.request("/api/stickers/index?packId=maxma_builtin", { headers: h })).json()) as {
      memes: Array<{ path: string }>;
    };
    const meme = index.memes.find((m) => m.path === "开心/a.webp")!;
    const encoded = meme.path.split("/").map((s) => encodeURIComponent(s)).join("/");
    const newFile = await app.request(`/api/stickers/file/maxma_builtin/${encoded}`, { headers: h });
    expect(newFile.status).toBe(200);
    expect(newFile.headers.get("content-type")).toBe("image/webp");

    const badCat = await app.request("/api/stickers/bad..cat/a.webp", { headers: h });
    expect(badCat.status).toBe(400);
    const badFile = await app.request(`/api/stickers/${encodeURIComponent("开心")}/%2e%2e%2fx.webp`, { headers: h });
    expect(badFile.status).toBe(400); // decode 后 filename=../x.webp，FILENAME_RE 拒绝
  });
});

describe("stickers favorites（阶段 2.2f）", () => {
  test("添加/重复/取消/列表 path 字段", async () => {
    const app = await makeApp();
    const h = { "content-type": "application/json", ...authHeader() };

    const add = (await (
      await app.request("/api/stickers/favorites", {
        method: "POST",
        headers: h,
        body: JSON.stringify({ category: "开心", filename: "a.webp" }),
      })
    ).json()) as { success: boolean };
    expect(add.success).toBe(true);

    const dup = (await (
      await app.request("/api/stickers/favorites", {
        method: "POST",
        headers: h,
        body: JSON.stringify({ category: "开心", filename: "a.webp" }),
      })
    ).json()) as { success: boolean; message: string };
    expect(dup.success).toBe(false);
    expect(dup.message).toBe("已在收藏中");

    const list = (await (await app.request("/api/stickers/favorites", { headers: h })).json()) as {
      favorites: Array<{ path: string }>;
    };
    expect(list.favorites[0]!.path).toBe("开心/a.webp");

    const remove = (await (
      await app.request("/api/stickers/favorites?filename=a.webp&category=开心", { method: "DELETE", headers: h })
    ).json()) as { success: boolean };
    expect(remove.success).toBe(true);

    const notFound = (await (
      await app.request("/api/stickers/favorites?filename=a.webp&category=开心", { method: "DELETE", headers: h })
    ).json()) as { success: boolean; message: string };
    expect(notFound.message).toBe("未找到收藏");
  });

  test("不存在的表情 → 404（favorites/usage/skip）", async () => {
    const app = await makeApp();
    const h = { "content-type": "application/json", ...authHeader() };
    for (const ep of ["/api/stickers/favorites", "/api/stickers/usage", "/api/stickers/skip"]) {
      const res = await app.request(ep, {
        method: ep === "/api/stickers/favorites" ? "POST" : "POST",
        headers: h,
        body: JSON.stringify({ category: "开心", filename: "ghost.webp" }),
      });
      expect(res.status).toBe(404);
    }
  });

  test("recommendations 返回 limit 条以内 + 新旧索引形状", async () => {
    const app = await makeApp();
    const h = authHeader();
    const rec = (await (
      await app.request("/api/stickers/recommendations?limit=4", { headers: h })
    ).json()) as { recommendations: Array<{ path: string }> };
    expect(rec.recommendations.length).toBeGreaterThan(0);
    expect(rec.recommendations.length).toBeLessThanOrEqual(4);

    const index = (await (await app.request("/api/stickers/index", { headers: h })).json()) as {
      memes: Array<{ path: string }>;
    };
    expect(index.memes.some((m) => m.path === "开心/a.webp")).toBe(true);

    const legacy = (await (await app.request("/api/stickers/legacy/index", { headers: h })).json()) as {
      index: Record<string, unknown>;
    };
    expect(Object.keys(legacy.index)).toContain("开心/a.webp");
  });
});

describe("stickers 设置与启用图库一致性", () => {
  test("选中的图库被禁用时自动切到仍启用的图库", async () => {
    const app = await makeApp();
    const h = authHeader();
    const jsonHeaders = { "content-type": "application/json", ...h };

    const form = new FormData();
    form.append("file", new File([tinyPng()], "sticker.png", { type: "image/png" }));
    const upload = await app.request("/api/stickers/upload", { method: "POST", headers: h, body: form });
    expect(upload.status).toBe(200);

    const setActive = await app.request("/api/stickers/settings", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        packId: "dsh-meme-user",
        enabledPacks: ["maxma_builtin", "dsh-meme-user"],
      }),
    });
    expect(setActive.status).toBe(200);
    expect(((await setActive.json()) as { settings: { packId: string } }).settings.packId).toBe("dsh-meme-user");

    const disableActive = await app.request("/api/stickers/packs/dsh-meme-user", {
      method: "PATCH",
      headers: jsonHeaders,
      body: JSON.stringify({ enabled: false }),
    });
    expect(disableActive.status).toBe(200);
    const disabled = ((await disableActive.json()) as {
      settings: { packId: string; enabledPacks: string[] };
    }).settings;
    expect(disabled.enabledPacks).not.toContain("dsh-meme-user");
    expect(disabled.packId).toBe(disabled.enabledPacks[0] ?? "");

    const mismatch = await app.request("/api/stickers/settings", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        packId: "maxma_builtin",
        enabledPacks: ["dsh-meme-user"],
      }),
    });
    expect(mismatch.status).toBe(200);
    const corrected = ((await mismatch.json()) as { settings: { packId: string } }).settings;
    expect(corrected.packId).toBe("dsh-meme-user");
  });
});

describe("stickers upload（阶段 2.2f）", () => {
  test("上传 PNG → 写用户图库 → 列表 → 删除；重复上传幂等", async () => {
    const app = await makeApp();
    const h = authHeader();

    const form = new FormData();
    form.append("file", new File([tinyPng()], "sticker.png", { type: "image/png" }));
    const upload = (await (
      await app.request("/api/stickers/upload", { method: "POST", headers: h, body: form })
    ).json()) as { success: boolean; filename: string; path: string; packId: string };
    expect(upload.success).toBe(true);
    expect(upload.packId).toBe("dsh-meme-user");
    expect(upload.filename).toMatch(/^sticker_[0-9a-f]{16}\.png$/);
    expect(upload.path).toMatch(/^memes\/daily\/sticker_[0-9a-f]{16}\.png$/);
    expect(fs.existsSync(path.join(dataDir, "stickers", "packs", "dsh-meme-user", ...upload.path.split("/")))).toBe(true);

    // 重复上传（同内容同哈希）
    const form2 = new FormData();
    form2.append("file", new File([tinyPng()], "sticker.png", { type: "image/png" }));
    const again = (await (
      await app.request("/api/stickers/upload", { method: "POST", headers: h, body: form2 })
    ).json()) as { message: string };
    expect(again.message).toContain("已存在");

    // 旧 custom shim 也要能看到用户图库
    const list = (await (await app.request("/api/stickers/custom", { headers: h })).json()) as {
      stickers: Array<{ filename: string }>;
    };
    expect(list.stickers.some((s) => s.filename === upload.filename)).toBe(true);

    // 删除
    const del = (await (
      await app.request(`/api/stickers/custom/${upload.filename}`, { method: "DELETE", headers: h })
    ).json()) as { success: boolean };
    expect(del.success).toBe(true);

    // 非法文件名 400
    const bad = await app.request("/api/stickers/custom/evil.webp", { method: "DELETE", headers: h });
    expect(bad.status).toBe(400);
  });

  test("不支持的格式 400；缺文件 400", async () => {
    const app = await makeApp();
    const h = { "content-type": "application/json", ...authHeader() };

    const form = new FormData();
    form.append("file", new File([Buffer.alloc(4)], "sticker.bmp", { type: "image/bmp" }));
    const bad = await app.request("/api/stickers/upload", { method: "POST", headers: h, body: form });
    expect(bad.status).toBe(400);

    const empty = await app.request("/api/stickers/upload", { method: "POST", headers: h, body: new FormData() });
    expect(empty.status).toBe(400);
  });
});
