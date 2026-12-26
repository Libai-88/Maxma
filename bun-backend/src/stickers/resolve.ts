/**
 * 表情混合语义解析与在线离线飞轮（在线缓存落盘成普通离线库，永久可离线使用）。
 *
 * 设计分工：
 * - 本地：L1 模板词去噪 + L2 多字段/IDF/同义词桥接 + L3 曝光衰减（见 bun-shared/dsh-meme/search-hybrid）。
 * - 消歧：先查跨进程 send_meme 候选账本（candidate-ledger），再 caption 精确匹配，再混合检索。
 * - 在线：仅当本地无好图（或在线优先模式）才调 memecub，结果自动下载校验后写进 maxma_online_cache 图库。
 */
import * as fs from "node:fs";
import * as path from "node:path";

import {
  ExposureTracker,
  rankRowsLexical,
  sampleWithDiversity,
  type LexicalHit,
} from "../../../bun-shared/dsh-meme/search-hybrid";
import {
  ONLINE_CACHE_PACK_ID,
  ensureOnlineMatches,
  effectiveOnlineApiKey,
  findCachedOnlineMeme,
  importOnlineMemeToCache,
  onlineCacheCount,
  onlineQuota,
  searchOnlineMemes,
} from "../../../bun-shared/dsh-meme/online";
import { lookupRecentCandidates } from "../../../bun-shared/dsh-meme/candidate-ledger";
import {
  indexPayload,
  initStickerSystem,
  invalidateStore,
  isSafeRelPath,
  listPacks,
  loadSettings,
  packUrl,
  saveSettings,
  type IndexMeme,
} from "./service";
import { stickersDataRoot } from "./paths";

/** 在线缓存图库索引写入后：刷新内存 store 缓存并确保该离线库被启用。 */
export function noteOnlinePackIndexed(): void {
  invalidateStore(ONLINE_CACHE_PACK_ID);
  const s = loadSettings();
  if (!s.enabledPacks.includes(ONLINE_CACHE_PACK_ID)) {
    saveSettings({ enabledPacks: [...s.enabledPacks, ONLINE_CACHE_PACK_ID] });
  }
}

const localExposure = new ExposureTracker({ windowSize: 32, recentDecay: 0.2, coldBoost: 1.15 });

let hybridCache: { sig: string; memes: IndexMeme[] } | null = null;

function indexMtime(dir: string): number {
  try {
    return fs.statSync(path.join(dir, "index.db")).mtimeMs;
  } catch {
    return 0;
  }
}

function enabledIndexMemesCached(): IndexMeme[] {
  initStickerSystem();
  const packs = listPacks();
  const enabledSet = new Set(loadSettings().enabledPacks);
  const enabledPacks = packs.filter((p) => enabledSet.has(p.id));
  const sig = enabledPacks.map((p) => `${p.id}:${indexMtime(p.path)}`).join("|");
  if (hybridCache && hybridCache.sig === sig) return hybridCache.memes;
  const fresh = indexPayload({ packId: "all", limit: 5000 }).memes;
  hybridCache = { sig, memes: fresh };
  return fresh;
}

/** 在已启用图库中做 L1–L3 混合检索（含模板词去噪、口语同义词、L3 曝光衰减）。 */
export function searchLocalHybrid(
  query: string,
  opts: { limit?: number; packId?: string; tag?: string } = {},
): { hits: Array<LexicalHit<IndexMeme>>; pool: Array<LexicalHit<IndexMeme>>; tokens: string[] } {
  const all = enabledIndexMemesCached();
  const rows = all.filter((m) => {
    if (opts.packId && opts.packId !== "all" && m.packId !== opts.packId) return false;
    if (opts.tag && m.tag !== opts.tag) return false;
    return true;
  });
  const ranked = rankRowsLexical(rows, query, opts.limit || 8, { exposureTracker: localExposure });
  return { hits: ranked.hits, pool: ranked.pool, tokens: ranked.tokens };
}

function toOnlineIndexMeme(m: {
  packId: string;
  path: string;
  tag: string;
  caption: string;
  keywords: string;
  file_name: string;
}): IndexMeme {
  return {
    packId: m.packId,
    packName: m.packId === ONLINE_CACHE_PACK_ID ? "在线缓存" : m.packId,
    path: m.path,
    url: packUrl(m.packId, m.path),
    tag: m.tag,
    caption: m.caption,
    keywords: m.keywords,
    file_name: m.file_name,
  };
}

export interface ResolvedStickerToken {
  token: string;
  found: boolean;
  meme: (IndexMeme & { origin: "local" | "online-cache" }) | null;
}

function emitResolved(token: string, meme: IndexMeme): ResolvedStickerToken {
  localExposure.recordSent(meme);
  return {
    token,
    found: true,
    meme: { ...meme, origin: meme.packId === ONLINE_CACHE_PACK_ID ? "online-cache" : "local" },
  };
}

const MOOD_FALLBACK: Record<string, string> = {
  开心: "happy", 高兴: "happy", 哈哈: "happy", 生气: "angry", 气死: "angry",
  难过: "sad", 伤心: "sad", 委屈: "sad", 哭: "sad", 害羞: "shy",
  困惑: "confused", 疑惑: "confused", 日常: "daily",
  happy: "happy", angry: "angry", sad: "sad", shy: "shy", confused: "confused", daily: "daily",
};

/** 解析模型写的 `[表情: ...]` 内文：本地混合检索优先，缺好图时在线搜并落盘缓存。 */
export async function resolveStickerTokens(
  rawTokens: unknown,
  opts: { online?: boolean } = {},
): Promise<ResolvedStickerToken[]> {
  initStickerSystem();
  const tokens = (Array.isArray(rawTokens) ? rawTokens : [])
    .map((t) => String(t || "").trim())
    .filter(Boolean)
    .slice(0, 24);
  const uniqueTokens = [...new Set(tokens)];
  const settings = loadSettings();
  // AI 表情开关关闭时，模型正文解析绝不触发在线搜图/下载（0 外部流量）；本地精确路径仍可正常渲染。
  const allowOnline = settings.promptEnabled !== false && opts.online !== false && settings.onlineMode !== "local";
  const preferOnline = settings.onlineMode === "online";
  const memes = enabledIndexMemesCached();

  const resolveOneAsync = async (token: string): Promise<ResolvedStickerToken> => {
    const value = token.trim();
    const norm = value.toLowerCase();
    const isMoodWord = ["happy", "angry", "sad", "shy", "confused", "daily"].includes(norm);

    // 0. 精确路径直给：`packId/rel`
    if (value.includes("/")) {
      const slash = value.indexOf("/");
      const pid = value.slice(0, slash);
      const rel = value.slice(slash + 1).replace(/^\/+/, "");
      if (/^[A-Za-z0-9._-]{1,80}$/.test(pid) && isSafeRelPath(rel)) {
        const hit = memes.find((m) => m.packId === pid && m.path === rel);
        if (hit) return emitResolved(token, hit);
      }
    }

    const fetchOnline = async () => {
      const r = await ensureOnlineMatches(value, {
        stateDir: stickersDataRoot(),
        settings,
        maxDownloads: preferOnline ? 4 : 3,
        onIndexed: noteOnlinePackIndexed,
      });
      if (!r.ok || r.items.length === 0) return null;
      const pool: IndexMeme[] = r.items.map(toOnlineIndexMeme);
      const hits: Array<LexicalHit<IndexMeme>> = pool.map((row, i) => ({
        row,
        perToken: [10 - i * 0.1],
        directHits: 1,
        expandedHits: 1,
        score: 10 - i * 0.1,
      }));
      const chosen = sampleWithDiversity(hits, 1, { exposureTracker: localExposure })[0] || pool[0]!;
      return emitResolved(token, chosen);
    };

    if (preferOnline && allowOnline && !isMoodWord) {
      const fromOnline = await fetchOnline().catch(() => null);
      if (fromOnline) return fromOnline;
    }

    // 1. 工具候选账本消歧（send_meme 刚给模型看过的候选优先精确对应）
    const ledger = lookupRecentCandidates(stickersDataRoot(), value);
    if (ledger.length > 0) {
      const candidates = memes.filter((m) => ledger.some((l) => l.packId === m.packId && l.path === m.path));
      if (candidates.length > 0) {
        const fresh = candidates.filter((m) => !localExposure.isRecent(m));
        const list = fresh.length > 0 ? fresh : candidates;
        return emitResolved(token, list[Math.floor(Math.random() * list.length)]!);
      }
    }

    // 2. caption 精确匹配（多图同描述时避开刚发过的）
    const exactCaption = memes.filter((m) => m.caption.trim().toLowerCase() === norm);
    if (exactCaption.length > 0) {
      const fresh = exactCaption.filter((m) => !localExposure.isRecent(m));
      const list = fresh.length > 0 ? fresh : exactCaption;
      return emitResolved(token, list[Math.floor(Math.random() * list.length)]!);
    }

    // 3. L1–L3 混合检索（模板词去噪 + 口语同义词 + 曝光衰减）
    const local = searchLocalHybrid(value, { limit: 16 });
    if (local.pool.length > 0) {
      const top = local.hits[0]!;
      const bestPerToken = Math.max(...top.perToken);
      if (top.directHits > 0 || (top.synonymHits || 0) > 0 || bestPerToken >= 1.5) {
        const chosen = sampleWithDiversity(local.pool, 1, { exposureTracker: localExposure })[0]!;
        return emitResolved(token, chosen);
      }
    }

    // 4. 本地无好图 → 在线补盲并缓存进离线库
    if (allowOnline) {
      const fromOnline = await fetchOnline().catch(() => null);
      if (fromOnline) return fromOnline;
    }

    // 5. 仅对已识别的纯情绪词给同桶兜底；未知短语绝不乱塞图（宁可保留原文）
    const fallbackTag = MOOD_FALLBACK[norm] || "";
    if (fallbackTag) {
      const pool = memes.filter((m) => m.tag === fallbackTag);
      if (pool.length > 0) {
        const fresh = pool.filter((m) => !localExposure.isRecent(m));
        const list = fresh.length > 0 ? fresh : pool;
        return emitResolved(token, list[Math.floor(Math.random() * list.length)]!);
      }
    }
    return { token, found: false, meme: null };
  };

  return Promise.all(uniqueTokens.map((t) => resolveOneAsync(t)));
}

export function onlineStatusPayload() {
  initStickerSystem();
  const s = loadSettings();
  return {
    mode: s.onlineMode,
    hasApiKey: Boolean(effectiveOnlineApiKey(s)),
    quota: onlineQuota(stickersDataRoot(), s),
    cacheCount: onlineCacheCount(stickersDataRoot()),
    onlinePackEnabled: s.enabledPacks.includes(ONLINE_CACHE_PACK_ID),
  };
}

export { searchOnlineMemes, importOnlineMemeToCache };

export function findCachedByUrl(url: string) {
  return findCachedOnlineMeme(stickersDataRoot(), url);
}
