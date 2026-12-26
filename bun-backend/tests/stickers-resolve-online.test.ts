/**
 * 后端表情解析 /api/stickers/resolve 与在线设置/接口单测（临时目录隔离、纯离线断言）。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { ensurePackAt, openIndexWriter } from "../../bun-shared/dsh-meme/memes";
import { recordToolCandidates } from "../../bun-shared/dsh-meme/candidate-ledger";
import { createStickerRoutes } from "../src/routes/stickers";
import {
  initStickerSystem,
  invalidateStore,
  loadSettings,
  saveSettings,
} from "../src/stickers/service";
import { resolveStickerTokens } from "../src/stickers/resolve";
import { packsDir, userPackDir } from "../src/stickers/paths";

let dataDir = "";
let prevData: string | undefined;
let prevBundle: string | undefined;

function addRow(packDir: string, rel: string, tag: string, caption: string, keywords: string): void {
  const file = path.join(packDir, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]));
  const writer = openIndexWriter(packDir);
  try {
    writer
      .prepare("INSERT OR REPLACE INTO memes (path, tag, file_name, caption, keywords, mtime, captioned_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(rel, tag, path.basename(rel), caption, keywords, Date.now(), null);
  } finally {
    writer.close();
  }
}

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-resolve-"));
  prevData = process.env.MAXMA_DATA_DIR;
  prevBundle = process.env.MAXMA_BUNDLE_DIR;
  process.env.MAXMA_DATA_DIR = dataDir;
  process.env.MAXMA_BUNDLE_DIR = dataDir;
  initStickerSystem();

  const userDir = userPackDir();
  for (let i = 0; i < 5; i++) {
    addRow(userDir, `memes/happy/hp${i}.png`, "happy", "开心", "开心 高兴");
  }
  addRow(userDir, "memes/daily/laugh.png", "daily", "猫猫笑到捶地", "笑死 大笑 哈哈");

  // 第二个自定义图库：同名 caption + 独有路径
  const secondDir = path.join(packsDir(), "pack_two");
  ensurePackAt(secondDir, { id: "pack_two", name: "第二图库" });
  addRow(secondDir, "memes/daily/b.png", "daily", "专属精准词abc", "专属精准词abc");
  addRow(secondDir, "memes/daily/same.png", "daily", "撞名表情", "撞名表情");
  addRow(userDir, "memes/daily/same_u.png", "daily", "撞名表情", "撞名表情");

  saveSettings({
    enabledPacks: ["maxma_builtin", "dsh-meme-user", "pack_two"],
    onlineMode: "local",
  });
  invalidateStore();
});

afterEach(() => {
  invalidateStore();
  if (prevData === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = prevData;
  if (prevBundle === undefined) delete process.env.MAXMA_BUNDLE_DIR;
  else process.env.MAXMA_BUNDLE_DIR = prevBundle;
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* Windows SQLite 句柄延迟释放 */
  }
});

describe("后端 resolveStickerTokens 解析链", () => {
  test("精确 packId/rel 路径直给且跨库命中正确图库", async () => {
    const res = await resolveStickerTokens(["pack_two/memes/daily/b.png"], { online: false });
    expect(res[0]?.found).toBe(true);
    expect(res[0]?.meme?.packId).toBe("pack_two");
    expect(res[0]?.meme?.path).toBe("memes/daily/b.png");
  });

  test("同描述「开心」连续 5 次解析避开刚发图，不再固定同一张", async () => {
    const paths = new Set<string>();
    for (let i = 0; i < 5; i++) {
      const res = await resolveStickerTokens(["开心"], { online: false });
      expect(res[0]?.found).toBe(true);
      if (res[0]?.meme) paths.add(res[0].meme.path);
    }
    // 旧实现固定哈希永远只出 1 张；新实现 L3 曝光避让应给出多张不同图
    expect(paths.size).toBeGreaterThanOrEqual(4);
  });

  test("口语黑话「蚌埠住了」经混合检索命中笑梗而非乱塞悲伤图；未知词纯离线返回 found=false", async () => {
    const slang = await resolveStickerTokens(["蚌埠住了"], { online: false });
    expect(slang[0]?.found).toBe(true);
    expect(slang[0]?.meme?.path).toBe("memes/daily/laugh.png");

    const unknown = await resolveStickerTokens(["完全不存在描述zzz999"], { online: false });
    expect(unknown[0]?.found).toBe(false);
    expect(unknown[0]?.meme).toBeNull();
  });

  test("候选账本消歧优先于随机挑 caption：指向 pack_two 的同描述图", async () => {
    recordToolCandidates(path.join(dataDir, "stickers"), [
      { caption: "撞名表情", packId: "pack_two", path: "memes/daily/same.png" },
    ]);
    const res = await resolveStickerTokens(["撞名表情"], { online: false });
    expect(res[0]?.found).toBe(true);
    expect(res[0]?.meme?.packId).toBe("pack_two");
    expect(res[0]?.meme?.path).toBe("memes/daily/same.png");
  });
});

describe("表情 HTTP 路由与在线设置", () => {
  test("settings 校验 onlineMode、online/status 不泄露明文 Key、纯离线禁在线搜索、批量 resolve 可用", async () => {
    const app = createStickerRoutes();

    const bad = await app.request("/api/stickers/settings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ onlineMode: "bogus" }),
    });
    expect(bad.status).toBe(400);

    const ok = await app.request("/api/stickers/settings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ onlineMode: "local", onlineApiKey: "secret-key-xyz", onlineDailyBudget: 30 }),
    });
    expect(ok.status).toBe(200);
    expect(loadSettings().onlineDailyBudget).toBe(30);

    const statusRes = await app.request("/api/stickers/online/status");
    expect(statusRes.status).toBe(200);
    const statusBody = await statusRes.json() as { status: { mode: string; hasApiKey: boolean } };
    expect(statusBody.status.mode).toBe("local");
    expect(statusBody.status.hasApiKey).toBe(true);
    expect(JSON.stringify(statusBody)).not.toContain("secret-key-xyz");

    const onlineSearch = await app.request("/api/stickers/online/search?q=%E6%91%B8%E9%B1%BC");
    expect(onlineSearch.status).toBe(400);
    expect(((await onlineSearch.json()) as { code: string }).code).toBe("online_disabled");

    const resolveRes = await app.request("/api/stickers/resolve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tokens: ["开心", "pack_two/memes/daily/b.png"] }),
    });
    expect(resolveRes.status).toBe(200);
    const resolveBody = await resolveRes.json() as { results: Array<{ token: string; found: boolean }> };
    expect(resolveBody.results.length).toBe(2);
    expect(resolveBody.results.every((r) => r.found)).toBe(true);

    const badImport = await app.request("/api/stickers/online/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://evil.example.com/x.png", title: "evil" }),
    });
    expect(badImport.status).toBe(400);
  });
});
