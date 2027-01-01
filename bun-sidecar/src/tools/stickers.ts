/**
 * tools/stickers.ts — dsh-meme 工具面的 Maxma 适配。
 *
 * 工具面：send_meme（发）、meme_list（看）、meme_manage（learn/update 维护）。
 * 旧 get_sticker 别名已下线：send_meme 覆盖同一能力，多一个工具只多一份 schema。
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import type { MaxmaToolDescriptor, MaxmaToolResult } from "./descriptor";
import { maxmaBundleRoot, maxmaDataRoot } from "../kernel/project-paths";
import {
  ensurePackAt,
  MemesStore,
  MOODS,
  openIndexWriter,
  scanPacks,
} from "../../../bun-shared/dsh-meme/memes";
import { MOOD_DICT, normalizeSendMode, type PackMeta, resolveMood } from "../../../bun-shared/dsh-meme/memes";
import {
  ExposureTracker,
  rankRowsLexical,
  sampleWithDiversity,
  type LexicalHit,
} from "../../../bun-shared/dsh-meme/search-hybrid";
import { ensureOnlineMatches } from "../../../bun-shared/dsh-meme/online";
import { recordToolCandidates } from "../../../bun-shared/dsh-meme/candidate-ledger";

const sendExposure = new ExposureTracker({ windowSize: 32, recentDecay: 0.25, coldBoost: 1.15 });

const BUILTIN_PACK_ID = "maxma_builtin";
const USER_PACK_ID = "dsh-meme-user";
const MAX_IMAGE = 8 * 1024 * 1024;
const TAG_RE = /^[a-z0-9_-]{1,40}$/;
const IMAGE_EXTS = new Set([".webp", ".png", ".jpg", ".jpeg", ".gif"]);

/** 内置贴纸目录：<MAXMA_PROJECT_ROOT>/config/stickers/<category>/*.webp（旧兼容）。 */
export function stickersDir(): string {
  return path.join(maxmaBundleRoot(), "config", "stickers");
}

function packsDir(): string {
  return path.join(maxmaDataRoot(), "stickers", "packs");
}

function userPackDir(): string {
  return path.join(packsDir(), USER_PACK_ID);
}

function settingsPath(): string {
  return path.join(maxmaDataRoot(), "stickers", "settings.json");
}

/** AI 主动表情（提示词 + 工具注入）总开关；关闭时模型上下文 0 表情 Token。 */
export function isStickerAiEnabled(): boolean {
  return getStickerAiPreferences().enabled;
}

export function getStickerAiPreferences() {
  const settings = loadSettings();
  return { enabled: settings.promptEnabled !== false, gear: settings.sendGear, textOnly: settings.sendMode === "text" };
}

function loadSettings(): Record<string, unknown> {
  try {
    return JSON.parse(fs.readFileSync(settingsPath(), "utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function scanAllPacks(): PackMeta[] {
  return scanPacks(stickersDir(), packsDir()).map((pack) =>
    path.resolve(pack.path) === path.resolve(stickersDir())
      ? { ...pack, id: BUILTIN_PACK_ID }
      : pack,
  );
}

function enabledStores(): Array<{ pack: PackMeta; store: MemesStore }> {
  const packs = scanAllPacks();
  const settings = loadSettings();
  const enabled = Array.isArray(settings.enabledPacks)
    ? settings.enabledPacks.map(String)
    : packs.map((p) => p.id);
  const alive = new Set(packs.map((p) => p.id));
  const ids = enabled.filter((id) => alive.has(id));
  const selected = ids.length > 0 ? ids : [packs.find((p) => p.id === BUILTIN_PACK_ID)?.id].filter(Boolean) as string[];
  const out: Array<{ pack: PackMeta; store: MemesStore }> = [];
  for (const id of selected) {
    const pack = packs.find((p) => p.id === id);
    if (!pack) continue;
    try {
      out.push({ pack, store: new MemesStore(pack.path) });
    } catch {
      /* 坏库跳过 */
    }
  }
  return out;
}

function absolutePath(pack: PackMeta, rel: string): string {
  return path.join(pack.path, ...rel.split("/"));
}

function allRows(): Array<{ pack: PackMeta; row: Awaited<ReturnType<MemesStore["readRows"]>>[number] }> {
  return enabledStores().flatMap(({ pack, store }) =>
    store.rows.map((row) => ({ pack, row })),
  );
}

function tagStats(): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>();
  for (const { row } of allRows()) counts.set(row.tag, (counts.get(row.tag) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count }));
}

function tagHint(): string {
  const stats = tagStats();
  if (stats.length > 0) {
    return `当前启用图库里的分类(按张数): ${stats.slice(0, 15).map((s) => `${s.tag}(${s.count})`).join(" / ")}`;
  }
  return `情绪字典: ${MOOD_DICT}`;
}

function clampLimit(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 8;
  return Math.max(1, Math.min(20, Math.floor(n)));
}

function captionOf(row: { caption?: string; file_name?: string }): string {
  return String(row.caption || row.file_name || "").slice(0, 80);
}

function lineFor(pack: PackMeta, row: { path: string; tag: string; caption?: string; file_name?: string }, index: number, textMode: boolean): string {
  const caption = captionOf(row);
  if (textMode) return `${index + 1}. 描述=${caption} | 分类=${row.tag}`;
  return `${index + 1}. [表情: ${caption}]`;
}

function detailFor(pack: PackMeta, row: { path: string; tag: string; caption?: string; file_name?: string }) {
  return {
    path: absolutePath(pack, row.path),
    pack: pack.id,
    library: pack.name,
    tag: row.tag,
    caption: captionOf(row),
  };
}

function sendToolResult(
  pack: PackMeta,
  row: { path: string; tag: string; caption?: string; file_name?: string },
  textMode: boolean,
) {
  return {
    ...detailFor(pack, row),
    ...(textMode ? {} : { marker: `[表情: ${captionOf(row)}]` }),
  };
}

function stickersStateDir(): string {
  return path.join(maxmaDataRoot(), "stickers");
}

const sendMemeSchema = {
  type: "object",
  properties: {
    tag: { type: "string", description: "情绪标签" },
    query: { type: "string", description: "场景短语，如摸鱼" },
    limit: { type: "number" },
  },
  additionalProperties: false,
} as const;

type SidecarRow = { pack: PackMeta; row: { path: string; tag: string; caption?: string; file_name?: string; keywords?: string } };

function noteCandidates(items: Array<{ caption: string; packId: string; path: string }>): void {
  recordToolCandidates(stickersStateDir(), items);
}

export interface SendMemeDeps {
  ensureOnline?: typeof ensureOnlineMatches;
}

export async function runSendMeme(
  params: Record<string, unknown>,
  deps: SendMemeDeps = {},
): Promise<MaxmaToolResult> {
  const query = typeof params.query === "string" ? params.query.trim() : "";
  const tag = typeof params.tag === "string" ? params.tag.trim().toLowerCase() : "";
  const limit = clampLimit(params.limit);
  const settings = loadSettings();
  if (settings.promptEnabled === false) {
    return {
      content: [{ type: "text", text: "AI 表情已关闭（0 Token 纯手动模式），可用界面表情选择器手动发送" }],
      details: { ok: false, disabled: true },
    };
  }
  const sendMode = normalizeSendMode(settings.sendMode);
  const textMode = sendMode === "text";
  const onlineMode =
    settings.onlineMode === "local" || settings.onlineMode === "online" || settings.onlineMode === "hybrid"
      ? settings.onlineMode
      : "hybrid";
  const stores = enabledStores();
  if (stores.length === 0) {
    return {
      content: [{ type: "text", text: "当前没有启用的图库，先在后端表情设置里启用一个图库。" }],
      details: { ok: false, reason: "no-pack" },
    };
  }

  // 跨全部启用图库扁平化后统一跑一次 L1–L3 排序（旧版逐库 topN 拼接会导致前几个库占满名额）。
  const flat: Array<{ row: SidecarRow["row"] & Record<string, unknown>; pack: PackMeta }> = [];
  for (const { pack, store } of stores) {
    for (const row of store.rows) flat.push({ row: { ...row, packId: pack.id }, pack });
  }
  const packOf = new Map<object, PackMeta>(flat.map((f) => [f.row, f.pack]));

  const formatCandidates = (cands: SidecarRow[]) => {
    sendExposure.recordShown(cands.map((c) => ({ ...c.row, packId: c.pack.id })));
    noteCandidates(cands.map((c) => ({ caption: captionOf(c.row), packId: c.pack.id, path: c.row.path })));
    const lines = cands.map((c, i) => lineFor(c.pack, c.row, i, textMode)).join("\n");
    const how = textMode
      ? "发图:当前发送方式是「纯文字」，不发图片；把下面某行「描述=」原文用进文字回复里。"
      : "发图:把下面某一行的 [表情: ...] 整段原样写进回复(描述抄候选原文;冒号用半角 :)。候选 path 只是出处信息，不要贴进回复。";
    return {
      content: [
        {
          type: "text",
          text: `命中 ${cands.length} 张候选。\n${how}\n${lines}`,
        },
      ],
      details: {
        ok: true,
        mode: query ? "keyword" : tag ? "mood" : "random",
        source: "local",
        sendMode,
        tags: tagStats(),
        hits: cands.map((c) => sendToolResult(c.pack, c.row, textMode)),
      },
    } satisfies MaxmaToolResult;
  };

  if (query) {
    let scoped = flat;
    if (tag) {
      const mood = resolveMood(tag, null);
      if (mood) {
        const allowed = new Set(MOODS[mood] as readonly string[]);
        scoped = flat.filter((f) => allowed.has(f.row.tag) || f.row.tag === tag);
      }
    }
    const ranked = rankRowsLexical(
      scoped.map((f) => f.row),
      query,
      Math.min(limit, 12),
      { exposureTracker: sendExposure },
    );
    if (ranked.pool.length > 0) {
      const top = ranked.hits[0]!;
      const bestPerToken = Math.max(...top.perToken);
      // 本地有好结果（直接命中或有效同义词桥接）就直接抽样；纯 2-gram 碎片不算好结果，交给在线兜底。
      if (top.directHits > 0 || (top.synonymHits || 0) > 0 || bestPerToken >= 1.5) {
        const picked = sampleWithDiversity(ranked.pool, Math.min(limit, 6), {
          exposureTracker: sendExposure,
          diversify: true,
        });
        return formatCandidates(picked.map((r) => ({ row: r, pack: packOf.get(r)! })));
      }
    }
  } else if (tag) {
    const mood = resolveMood(tag, null);
    const rows = flat.filter((f) => (mood ? (MOODS[mood] as readonly string[]).includes(f.row.tag) : f.row.tag === tag));
    if (rows.length > 0) {
      const pool: Array<LexicalHit<(typeof flat)[number]["row"]>> = rows.map((r) => ({
        row: r.row,
        perToken: [1],
        directHits: 1,
        expandedHits: 1,
        score: 1,
      }));
      const picked = sampleWithDiversity(pool, Math.min(limit, 6), { exposureTracker: sendExposure });
      return formatCandidates(picked.map((r) => ({ row: r, pack: packOf.get(r)! })));
    }
  } else {
    const pool: Array<LexicalHit<(typeof flat)[number]["row"]>> = flat.map((r) => ({
      row: r.row,
      perToken: [1],
      directHits: 1,
      expandedHits: 1,
      score: 1,
    }));
    const picked = sampleWithDiversity(pool, Math.min(limit, 6), { exposureTracker: sendExposure });
    if (picked.length > 0) {
      return formatCandidates(picked.map((r) => ({ row: r, pack: packOf.get(r)! })));
    }
  }

  // 本地无好图 → 在线补图并落盘进离线缓存库（纯离线模式跳过）。
  if (query && onlineMode !== "local") {
    const ensure = deps.ensureOnline || ensureOnlineMatches;
    const res = await ensure(query, {
      stateDir: stickersStateDir(),
      settings,
      maxDownloads: onlineMode === "online" ? 3 : 2,
    }).catch(() => null);
    if (res && res.ok && res.items.length > 0) {
      const onlinePackId = res.items[0]!.packId;
      const cands: SidecarRow[] = res.items.map((it) => ({
        pack: {
          id: it.packId,
          name: "在线缓存",
          description: "在线搜索自动缓存图库",
          version: "1.0",
          count: res.items.length,
          cover: "",
          size: 0,
          path: path.join(packsDir(), it.packId),
          source: "custom",
        } as PackMeta,
        row: { path: it.path, tag: it.tag, caption: it.caption, keywords: it.keywords, file_name: it.file_name },
      }));
      noteCandidates(cands.map((c) => ({ caption: captionOf(c.row), packId: c.pack.id, path: c.row.path })));
      const lines = cands.map((c, i) => lineFor(c.pack, c.row, i, textMode)).join("\n");
      const prefix = `在线找到并缓存了 ${cands.length} 张（库 ${onlinePackId}，之后断网也能用）。`;
      const how = textMode
        ? "发图:当前发送方式是「纯文字」，把某行「描述=」用进文字回复。"
        : "发图:把下面某一行 [表情: ...] 整段原样写进回复（描述原样抄，冒号用半角 :），不要贴路径。";
      return {
        content: [{ type: "text", text: `${prefix}\n${how}\n${lines}` }],
        details: {
          ok: true,
          mode: "online",
          source: "online",
          sendMode,
          hits: cands.map((c) => sendToolResult(c.pack, c.row, textMode)),
        },
      };
    }
  }

  return {
    content: [
      {
        type: "text",
        text: `没有找到合适的表情。${query ? `关键词「${query}」没命中。` : ""}换一个更常见的词，或给一个情绪 tag。${tagHint()}`,
      },
    ],
    details: { ok: false, tags: tagStats() },
  };
}

export function sendMemeTool(): MaxmaToolDescriptor {
  return {
    name: "send_meme",
    label: "发表情",
    description: "按语境找表情包，把返回的 [表情: 描述] 写进回复。",
    parameters: sendMemeSchema as unknown as MaxmaToolDescriptor["parameters"],
    approval: "read",
    async execute(_id, params) {
      return runSendMeme(params);
    },
  };
}

const memeListSchema = {
  type: "object",
  properties: {
    q: { type: "string", description: "关键词子串" },
    tag: { type: "string" },
    packId: { type: "string", description: "图库 id，缺省全部" },
    limit: { type: "number", description: "1-50，默认 20" },
  },
  additionalProperties: false,
} as const;

export function memeListTool(): MaxmaToolDescriptor {
  return {
    name: "meme_list",
    label: "表情清单",
    description: "只读列出图库里的表情：分类、描述、关键词、磁盘绝对路径。用于确认图库内容或挑选已有图。",
    parameters: memeListSchema as unknown as MaxmaToolDescriptor["parameters"],
    approval: "read",
    async execute(_id, params) {
      const q = typeof params.q === "string" ? params.q.trim() : "";
      const tag = typeof params.tag === "string" ? params.tag.trim().toLowerCase() : "";
      const packId = typeof params.packId === "string" ? params.packId.trim() : "";
      const limit = Math.max(1, Math.min(50, Number(params.limit) || 20));
      const packs = scanAllPacks().filter((p) => !packId || p.id === packId);
      const out: Array<Record<string, unknown>> = [];
      for (const pack of packs) {
        let store: MemesStore;
        try {
          store = new MemesStore(pack.path);
        } catch {
          continue;
        }
        let rows = store.rows;
        if (tag) {
          const mood = resolveMood(tag, null);
          rows = rows.filter((r) => (mood ? (MOODS[mood] as readonly string[]).includes(r.tag) : r.tag === tag));
        }
        if (q) {
          const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
          rows = rows.filter((r) =>
            tokens.some((t) => `${r.tag} ${r.caption} ${r.keywords} ${r.file_name}`.toLowerCase().includes(t)),
          );
        }
        for (const row of rows.slice(0, limit)) {
          out.push({ pack: pack.id, library: pack.name, tag: row.tag, caption: captionOf(row), keywords: row.keywords, path: absolutePath(pack, row.path) });
        }
      }
      if (out.length === 0) {
        return {
          content: [{ type: "text", text: "没有匹配的表情；可先不传 q/tag 查看当前图库。" }],
          details: { ok: false, total: 0 },
        };
      }
      return {
        content: [
          {
            type: "text",
            text: out
              .map((r, i) => `${i + 1}. [${r.tag}] ${r.caption} | ${r.library} | ${r.path}`)
              .join("\n"),
          },
        ],
        details: { ok: true, total: out.length, memes: out },
      };
    },
  };
}


function packForAbsolute(file: string): { pack: PackMeta; rel: string } | null {
  const abs = path.resolve(file);
  for (const pack of scanAllPacks()) {
    const root = path.resolve(pack.path);
    if (abs === root || abs.startsWith(root + path.sep)) {
      return { pack, rel: abs.slice(root.length + 1).replace(/\\/g, "/") };
    }
  }
  return null;
}

/** 改分类/描述/关键词；只动 index.db。由 meme_manage(action=update) 调用。 */
export async function runMemeUpdate(params: Record<string, unknown>): Promise<MaxmaToolResult> {
  {
      const file = typeof params.path === "string" ? params.path.trim() : "";
      if (!file) return { content: [{ type: "text", text: "缺少 path" }], details: { ok: false } };
      const found = packForAbsolute(file);
      if (!found) return { content: [{ type: "text", text: "路径不在任何图库内" }], details: { ok: false } };
      if (found.pack.source === "bundled") {
        return { content: [{ type: "text", text: "内置图库不可编辑；请复制到我的收藏图库后再改" }], details: { ok: false } };
      }
      const patch: Record<string, string> = {};
      for (const key of ["tag", "caption", "keywords"] as const) {
        if (typeof params[key] === "string") patch[key] = String(params[key]);
      }
      if (Object.keys(patch).length === 0) {
        return { content: [{ type: "text", text: "至少提供 tag/caption/keywords 之一" }], details: { ok: false } };
      }
      if (patch.tag !== undefined && !TAG_RE.test(patch.tag)) {
        return { content: [{ type: "text", text: "非法 tag：只允许小写英文/数字/-/_" }], details: { ok: false } };
      }
      const writer = openIndexWriter(found.pack.path, { packageDir: stickersDir() });
      try {
        const row = writer.prepare("SELECT path FROM memes WHERE path = ?").get(found.rel);
        if (!row) return { content: [{ type: "text", text: "索引里没有这张图" }], details: { ok: false } };
        for (const [key, value] of Object.entries(patch)) {
          writer.prepare(`UPDATE memes SET ${key} = ? WHERE path = ?`).run(value.slice(0, 200), found.rel);
        }
        return { content: [{ type: "text", text: `已更新 ${found.rel}` }], details: { ok: true, path: found.rel } };
      } finally {
        writer.close();
      }
  }
}

function sniffImageExt(buf: Buffer): string | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return ".png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return ".jpg";
  if (buf.length >= 6 && buf.subarray(0, 6).toString("ascii") === "GIF87a") return ".gif";
  if (buf.length >= 6 && buf.subarray(0, 6).toString("ascii") === "GIF89a") return ".gif";
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return ".webp";
  return null;
}

async function imageBytesFrom(params: Record<string, unknown>): Promise<{ buf: Buffer; name: string }> {
  const imageUrl = typeof params.imageUrl === "string" ? params.imageUrl.trim() : "";
  const sourcePath = typeof params.sourcePath === "string" ? params.sourcePath.trim() : "";
  const attachmentId = typeof params.attachmentId === "string" ? params.attachmentId.trim() : "";

  if (sourcePath) {
    if (!path.isAbsolute(sourcePath)) throw new Error("sourcePath 必须是绝对路径");
    const buf = fs.readFileSync(sourcePath);
    return { buf, name: path.basename(sourcePath) };
  }
  if (attachmentId) {
    const uploads = path.join(maxmaDataRoot(), "uploads");
    let names: string[] = [];
    try {
      names = fs.readdirSync(uploads);
    } catch {
      /* no uploads */
    }
    const hit = names.find((n) => n.includes(attachmentId));
    if (!hit) throw new Error("找不到对应附件");
    return { buf: fs.readFileSync(path.join(uploads, hit)), name: hit };
  }
  if (imageUrl) {
    if (!/^https?:\/\//i.test(imageUrl)) throw new Error("imageUrl 必须是 http(s)");
    const res = await fetch(imageUrl, { signal: AbortSignal.timeout(15_000), redirect: "follow" });
    if (!res.ok) throw new Error(`下载失败: HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    return { buf, name: path.basename(new URL(imageUrl).pathname) || "sticker.img" };
  }
  throw new Error("需要 attachmentId/imageUrl/sourcePath 之一");
}


/** 收录到「我的收藏」图库。由 meme_manage(action=learn) 调用。 */
export async function runLearnMeme(params: Record<string, unknown>): Promise<MaxmaToolResult> {
  {
      let buf: Buffer;
      let name: string;
      try {
        const got = await imageBytesFrom(params);
        buf = got.buf;
        name = got.name;
      } catch (err) {
        return { content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }], details: { ok: false } };
      }
      if (buf.length > MAX_IMAGE) {
        return { content: [{ type: "text", text: `图片超过 ${MAX_IMAGE / 1024 / 1024}MB，未收录` }], details: { ok: false } };
      }
      const ext = sniffImageExt(buf);
      if (!ext) {
        return { content: [{ type: "text", text: "不是可识别的 jpg/png/gif/webp 图片，未收录" }], details: { ok: false } };
      }
      const rawTag = typeof params.tag === "string" ? params.tag.trim().toLowerCase() : "";
      const tag = TAG_RE.test(rawTag) ? rawTag : "daily";
      const caption = String(params.caption || path.basename(name, path.extname(name))).slice(0, 200);
      const keywords = String(params.keywords || tag).slice(0, 200);
      ensurePackAt(userPackDir(), { id: USER_PACK_ID, name: "我的收藏" });
      const hash = crypto.createHash("md5").update(buf).digest("hex").slice(0, 16);
      const filename = `sticker_${hash}${ext}`;
      const rel = `memes/${tag}/${filename}`;
      const dst = path.join(userPackDir(), ...rel.split("/"));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      if (!fs.existsSync(dst)) fs.writeFileSync(dst, buf);
      const writer = openIndexWriter(userPackDir());
      try {
        const exists = writer.prepare("SELECT path FROM memes WHERE path = ?").get(rel);
        if (!exists) {
          writer
            .prepare(
              "INSERT OR REPLACE INTO memes (path, tag, file_name, caption, keywords, mtime, captioned_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            )
            .run(rel, tag, filename, caption, keywords, Date.now(), null);
        }
      } finally {
        writer.close();
      }
      const hint = !rawTag ? "（没给 tag，按 daily 收录；可用 meme_manage(action=update) 改分类）" : "";
      return {
        content: [{ type: "text", text: `已收录到「我的收藏」：${caption}（${tag}）${hint}` }],
        details: { ok: true, pack: USER_PACK_ID, path: rel, tag, caption, keywords },
      };
  }
}
/** 图库维护：收录（learn）与改分类/描述（update）合成一个工具，少一套 schema。 */
export function memeManageTool(): MaxmaToolDescriptor {
  return {
    name: "meme_manage",
    label: "表情图库维护",
    description:
      "维护「我的收藏」图库：learn 收录新图（attachmentId/imageUrl/sourcePath 三选一），update 改分类/描述。",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["learn", "update"] },
        attachmentId: { type: "string" },
        imageUrl: { type: "string" },
        sourcePath: { type: "string" },
        path: { type: "string" },
        tag: { type: "string" },
        caption: { type: "string" },
        keywords: { type: "string" },
      },
      required: ["action"],
      additionalProperties: false,
    } as unknown as MaxmaToolDescriptor["parameters"],
    approval: "write",
    async execute(_id, params) {
      const action = typeof params.action === "string" ? params.action : "";
      if (action === "learn") return runLearnMeme(params);
      if (action === "update") return runMemeUpdate(params);
      return {
        content: [{ type: "text", text: `未知 action：${action || "(空)"}；只支持 learn / update` }],
        details: { ok: false },
      };
    },
  };
}
