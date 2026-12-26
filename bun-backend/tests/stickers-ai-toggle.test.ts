/**
 * 后端表情开关：promptEnabled=false 时 /resolve 绝不触发在线搜图下载，本地精确/检索照常免费可用。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { openIndexWriter } from "../../bun-shared/dsh-meme/memes";
import { createStickerRoutes } from "../src/routes/stickers";
import { initStickerSystem, invalidateStore, saveSettings } from "../src/stickers/service";
import { resolveStickerTokens } from "../src/stickers/resolve";
import { userPackDir } from "../src/stickers/paths";

let dataDir = "";
let prevData: string | undefined;
let prevBundle: string | undefined;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-st-ai-toggle-"));
  prevData = process.env.MAXMA_DATA_DIR;
  prevBundle = process.env.MAXMA_BUNDLE_DIR;
  process.env.MAXMA_DATA_DIR = dataDir;
  process.env.MAXMA_BUNDLE_DIR = dataDir;
  initStickerSystem();

  const packDir = userPackDir();
  const rel = "memes/happy/local.png";
  const full = path.join(packDir, ...rel.split("/"));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const writer = openIndexWriter(packDir);
  try {
    writer.prepare("INSERT OR REPLACE INTO memes (path, tag, file_name, caption, keywords, mtime, captioned_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(rel, "happy", "local.png", "本地开心图", "开心 高兴", Date.now(), null);
  } finally {
    writer.close();
  }
  saveSettings({ enabledPacks: ["dsh-meme-user"], onlineMode: "hybrid", promptEnabled: false });
  invalidateStore();
});

afterEach(() => {
  invalidateStore();
  if (prevData === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = prevData;
  if (prevBundle === undefined) delete process.env.MAXMA_BUNDLE_DIR;
  else process.env.MAXMA_BUNDLE_DIR = prevBundle;
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe("后端 AI 表情开关", () => {
  test("promptEnabled=false：在线模式为 hybrid 也零外部请求，本地图仍可解析，设置路由可往返", async () => {
    const origFetch = globalThis.fetch;
    let onlineCalls = 0;
    globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const u = String(typeof input === "string" || input instanceof URL ? input : input.url);
      if (u.includes("memecub.com") || u.includes("code-nav.cn")) onlineCalls += 1;
      return origFetch(input, init);
    }) as typeof fetch;
    try {
      const r = await resolveStickerTokens(["完全未知的短语zzq", "本地开心图"], { online: true });
      expect(onlineCalls).toBe(0);
      expect(r[0]?.found).toBe(false);
      expect(r[1]?.found).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
    }

    const app = createStickerRoutes();
    const post = await app.request("/api/stickers/settings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ promptEnabled: true }),
    });
    expect(post.status).toBe(200);
    const get = await app.request("/api/stickers/settings");
    const body = (await get.json()) as { settings: { promptEnabled: boolean } };
    expect(body.settings.promptEnabled).toBe(true);
  });
});
