/**
 * 在线表情源（memecub）与本地缓存飞轮单测：
 * 全部通过注入 fetchImpl + 临时 stateDir 离线执行，绝不发起真实外网请求。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { MemesStore } from "../../bun-shared/dsh-meme/memes";
import {
  ONLINE_CACHE_PACK_ID,
  ensureOnlineMatches,
  findCachedOnlineMeme,
  importOnlineMemeToCache,
  isAllowedOnlineImageUrl,
  onlineCacheCount,
  searchOnlineMemes,
  type OnlineMemeItem,
} from "../../bun-shared/dsh-meme/online";

let stateDir = "";

beforeEach(() => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-online-sticker-"));
});

afterEach(() => {
  try {
    fs.rmSync(stateDir, { recursive: true, force: true });
  } catch {
    /* Windows SQLite 句柄延迟释放 */
  }
});

function makePng(w = 120, h = 80): Buffer {
  const buf = Buffer.alloc(64, 0);
  buf[0] = 0x89; buf[1] = 0x50; buf[2] = 0x4e; buf[3] = 0x47;
  buf.writeUInt32BE(w, 16);
  buf.writeUInt32BE(h, 20);
  return buf;
}

function apiItem(over: Partial<OnlineMemeItem> & { id: string }): Record<string, unknown> {
  return {
    id: over.id,
    title: over.title ?? `标题${over.id}`,
    title_zh: over.title_zh ?? null,
    description: "",
    tags: ["cat"],
    tags_zh: ["猫咪", "摸鱼"],
    url: over.url ?? `https://gpic.code-nav.cn/memecub/public/${over.id}.png`,
    thumb_url: "",
    page_url: `https://memecub.com/memes/${over.id}`,
    width: 120,
    height: 80,
    format: "png",
    kind: "static",
    category: "cat",
    license: { code: "cc0", name: "CC0", url: "", commercial_use: true, attribution_required: false, remix_allowed: true },
    attribution: "tester",
    review_status: "approved",
    private: false,
    profane: over.profane ?? false,
    markdown: "",
  };
}

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } });
}

describe("在线源 URL 白名单与内容安全", () => {
  test("只允许 HTTPS + 443/空端口 + 白名单域名 + 无 userinfo", () => {
    expect(isAllowedOnlineImageUrl("https://gpic.code-nav.cn/memecub/public/a.gif")).toBe(true);
    expect(isAllowedOnlineImageUrl("http://gpic.code-nav.cn/a.gif")).toBe(false);
    expect(isAllowedOnlineImageUrl("https://evil.example.com/a.png")).toBe(false);
    expect(isAllowedOnlineImageUrl("https://user:pass@gpic.code-nav.cn/a.png")).toBe(false);
    expect(isAllowedOnlineImageUrl("https://gpic.code-nav.cn:8443/a.png")).toBe(false);
    expect(isAllowedOnlineImageUrl("https://127.0.0.1/a.png")).toBe(false);
  });

  test("搜索结果过滤 profane 与非白名单 URL；正缓存 24h 命中不重复扣额度", async () => {
    let apiCalls = 0;
    const fetchImpl = (async (url: string | URL | Request) => {
      apiCalls++;
      expect(String(url)).toContain("https://memecub.com/api/v1/search");
      return jsonResponse({
        data: [
          apiItem({ id: "good1" }),
          apiItem({ id: "nsfw1", profane: true }),
          apiItem({ id: "evil1", url: "https://evil.example.com/x.png" }),
        ],
      });
    }) as unknown as typeof fetch;

    const settings = { onlineMode: "hybrid" as const };
    const r1 = await searchOnlineMemes("摸鱼猫", { stateDir, settings, fetchImpl });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.items.length).toBe(1);
    expect(r1.items[0]!.url.endsWith("/good1.png")).toBe(true);
    expect(r1.quota.used).toBe(1);
    expect(r1.quota.budget).toBeGreaterThan(0);
    expect(r1.fromCache).toBe(false);

    const r2 = await searchOnlineMemes("摸鱼猫", { stateDir, settings, fetchImpl });
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      expect(r2.fromCache).toBe(true);
      expect(r2.quota.used).toBe(1);
    }
    expect(apiCalls).toBe(1);
  });

  test("每日额度耗尽时拒绝新词查询且不再发请求，负缓存命中不扣次数", async () => {
    let apiCalls = 0;
    const fetchImpl = (async () => {
      apiCalls++;
      return jsonResponse({ data: [] });
    }) as unknown as typeof fetch;
    const settings = { onlineMode: "hybrid" as const, onlineDailyBudget: 1 };

    const empty1 = await searchOnlineMemes("查无此梗A", { stateDir, settings, fetchImpl });
    expect(empty1.ok).toBe(true);
    expect(empty1.quota.used).toBe(1);
    // 15min 负缓存命中：不发请求、不扣次数
    const empty2 = await searchOnlineMemes("查无此梗A", { stateDir, settings, fetchImpl });
    expect(empty2.ok).toBe(true);
    if (empty2.ok) expect(empty2.quota.used).toBe(1);
    expect(apiCalls).toBe(1);

    const blocked = await searchOnlineMemes("另一个新词B", { stateDir, settings, fetchImpl });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.code).toBe("quota_exceeded");
      expect(blocked.error).toContain("1/1");
    }
    expect(apiCalls).toBe(1);
  });

  test("导入在线图落盘为本地图库、写授权记录、同 URL 幂等且拦截伪图", async () => {
    let downloadCalls = 0;
    let indexedDir = "";
    const fetchImpl = (async (url: string | URL | Request) => {
      downloadCalls++;
      const u = String(url);
      if (u.endsWith("fake.png")) return new Response(Buffer.from("<html>not an image, padding bytes...</html>"), { status: 200 });
      return new Response(makePng(120, 80), { status: 200, headers: { "Content-Type": "image/png" } });
    }) as unknown as typeof fetch;

    const item: OnlineMemeItem = {
      id: "g1", title: "摸鱼猫", titleZh: "摸鱼猫", description: "", tags: ["摸鱼"], tagsZh: ["摸鱼"],
      url: "https://gpic.code-nav.cn/memecub/public/g1.png", thumbUrl: "", pageUrl: "https://memecub.com/memes/g1",
      width: 120, height: 80, format: "png", licenseCode: "cc0", licenseName: "CC0",
      commercialUse: true, attributionRequired: false,
    };

    const opts = {
      stateDir,
      settings: { onlineMode: "hybrid" as const },
      fetchImpl,
      skipDnsCheck: true,
      onIndexed: (dir: string) => { indexedDir = dir; },
    };
    const r1 = await importOnlineMemeToCache(item, "摸鱼", opts);
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.cachedLocal).toBe(false);
    expect(r1.meme.packId).toBe(ONLINE_CACHE_PACK_ID);
    expect(r1.meme.caption).toBe("摸鱼猫");
    expect(indexedDir.length).toBeGreaterThan(0);

    // index.db 与 ATTRIBUTION.md 已落盘且能被 MemesStore 检索
    expect(onlineCacheCount(stateDir)).toBe(1);
    const packDir = path.join(stateDir, "packs", ONLINE_CACHE_PACK_ID);
    expect(fs.existsSync(path.join(packDir, "ATTRIBUTION.md"))).toBe(true);
    const store = new MemesStore(packDir);
    const found = store.search("摸鱼", 5);
    store.close();
    expect(found.memes.some((m) => m.caption.includes("摸鱼") || (m.keywords || "").includes("摸鱼"))).toBe(true);

    // 同 URL 再导入：命中本地缓存，不再下载
    const r2 = await importOnlineMemeToCache(item, "摸鱼", opts);
    expect(r2.ok).toBe(true);
    if (r2.ok) expect(r2.cachedLocal).toBe(true);
    expect(downloadCalls).toBe(1);
    expect(findCachedOnlineMeme(stateDir, item.url)?.path).toBe(r1.meme.path);

    // HTML 伪装图片：魔数拦截，不入库
    const fake: OnlineMemeItem = { ...item, id: "fake", url: "https://gpic.code-nav.cn/memecub/public/fake.png" };
    const rf = await importOnlineMemeToCache(fake, "假图", opts);
    expect(rf.ok).toBe(false);
    expect(onlineCacheCount(stateDir)).toBe(1);

    // 非白名单域名：不发起下载直接拒绝
    const evil: OnlineMemeItem = { ...item, url: "https://evil.example.com/hack.png" };
    const re = await importOnlineMemeToCache(evil, "坏图", opts);
    expect(re.ok).toBe(false);
    expect(downloadCalls).toBe(2);
  });

  test("纯离线模式 ensureOnlineMatches 零网络调用直接拒绝", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      throw new Error("should not fetch");
    }) as unknown as typeof fetch;
    const res = await ensureOnlineMatches("摸鱼", {
      stateDir,
      settings: { onlineMode: "local" },
      fetchImpl,
      skipDnsCheck: true,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("online_disabled");
    expect(calls).toBe(0);
  });
});
