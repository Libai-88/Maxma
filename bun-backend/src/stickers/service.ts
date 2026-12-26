/**
 * Maxma 表情系统服务层：pack 生命周期、索引查询、上传/扫描/删除、旧数据兼容。
 *
 * 存储模型完全采用 dsh-meme：一个图库目录 = index.db + manifest.json + 图片。
 * 不引入全局 stickers.db，不引入内容寻址 blob。
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import sharp from "sharp";

import {
  BUILTIN_PACK_ID,
  LEGACY_CUSTOM_PACK_ID,
  USER_PACK_ID,
  backupDir,
  builtinPackDir,
  legacyCustomPackDir,
  legacyCustomSourceDir,
  legacyFavoritesPath,
  legacyPreferencesPath,
  legacyRecentPath,
  packsDir,
  recentPath,
  settingsPath,
  stickersDataRoot,
  userPackDir,
} from "./paths";
import { buildBuiltinPack, builtinIndexIsCurrent } from "./build";
import {
  ensurePackAt,
  enabledPackIds as filterEnabledPacks,
  legacyTagForCategory,
  MemesStore,
  normalizeLayoutMode,
  normalizeSendMode,
  openIndexWriter,
  type PackMeta,
  walkPackImages,
} from "../../../bun-shared/dsh-meme/memes";
import * as shared from "../../../bun-shared/dsh-meme/memes";
import {
  normalizeOnlineMode,
  type OnlineMode,
} from "../../../bun-shared/dsh-meme/online";

const IMAGE_EXTS = new Set([".webp", ".png", ".jpg", ".jpeg", ".gif"]);
const MAX_UPLOAD = 8 * 1024 * 1024;
const MAX_DIMENSION = 4096;
const TAG_RE = /^[a-z0-9_-]{1,40}$/;

export interface StickerSettings {
  packId: string;
  enabledPacks: string[];
  layoutMode: "inline" | "stacked";
  pickerSendOnClick: boolean;
  pickerAttachImage: boolean;
  sendGear: "off" | "auto" | "active" | "always";
  sendMode: "auto" | "text" | "image";
  promptEnabled: boolean;
  remoteDirUrl: string;
  remoteSubs: string[];
  /** local=纯离线；hybrid=本地优先缺好图在线补并缓存（默认）；online=优先在线新鲜梗、离线缓存兜底 */
  onlineMode: OnlineMode;
  onlineApiKey: string;
  /** 0 表示按有无 API Key 自动（免 Key 18/天，带 Key 150/天）；>0 为自定义上限 */
  onlineDailyBudget: number;
  updatedAt: number;
}

const DEFAULT_SETTINGS: StickerSettings = {
  packId: BUILTIN_PACK_ID,
  enabledPacks: [BUILTIN_PACK_ID, USER_PACK_ID, LEGACY_CUSTOM_PACK_ID],
  layoutMode: "inline",
  pickerSendOnClick: true,
  pickerAttachImage: false,
  sendGear: "auto",
  sendMode: "auto",
  promptEnabled: true,
  remoteDirUrl: "",
  remoteSubs: [],
  onlineMode: "hybrid",
  onlineApiKey: "",
  onlineDailyBudget: 0,
  updatedAt: 0,
};

function normalizeOnlineBudget(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.min(10000, Math.floor(n)) : fallback;
}

const storeCache = new Map<string, { mtimeMs: number; store: MemesStore }>();

let initialized = false;
let initializedFor = "";
let initError: string | null = null;

/** 安全读 JSON：文件缺失/损坏都回落默认值（迁移模块也用它）。 */
export function safeJsonRead<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}
/** 原子写：先写临时文件再 rename，避免半截 JSON（迁移模块也用它）。 */
export function writeJsonAtomic(file: string, value: unknown): void {  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
    fs.renameSync(tmp, file);
  } finally {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* best-effort */
    }
  }
}

function normalizeSendGear(value: unknown): StickerSettings["sendGear"] {
  return value === "off" || value === "active" || value === "always" ? value : "auto";
}

export function loadSettings(): StickerSettings {
  const raw = safeJsonRead<Partial<StickerSettings>>(settingsPath(), {});
  const enabled = Array.isArray(raw.enabledPacks)
    ? raw.enabledPacks.map(String)
    : DEFAULT_SETTINGS.enabledPacks;
  return {
    packId: typeof raw.packId === "string" && raw.packId ? raw.packId : DEFAULT_SETTINGS.packId,
    enabledPacks: enabled,
    layoutMode: normalizeLayoutMode(raw.layoutMode),
    pickerSendOnClick:
      typeof raw.pickerSendOnClick === "boolean"
        ? raw.pickerSendOnClick
        : DEFAULT_SETTINGS.pickerSendOnClick,
    pickerAttachImage:
      typeof raw.pickerAttachImage === "boolean"
        ? raw.pickerAttachImage
        : DEFAULT_SETTINGS.pickerAttachImage,
    sendGear: normalizeSendGear(raw.sendGear),
    sendMode: normalizeSendMode(raw.sendMode),
    promptEnabled:
      typeof raw.promptEnabled === "boolean" ? raw.promptEnabled : DEFAULT_SETTINGS.promptEnabled,
    remoteDirUrl: typeof raw.remoteDirUrl === "string" ? raw.remoteDirUrl : "",
    remoteSubs: Array.isArray(raw.remoteSubs) ? raw.remoteSubs.map(String) : [],
    onlineMode: normalizeOnlineMode(raw.onlineMode),
    onlineApiKey: typeof raw.onlineApiKey === "string" ? raw.onlineApiKey.trim().slice(0, 200) : "",
    onlineDailyBudget: normalizeOnlineBudget(raw.onlineDailyBudget),
    updatedAt: Number(raw.updatedAt) || 0,
  };
}

export function saveSettings(patch: Partial<StickerSettings>): StickerSettings {
  const current = loadSettings();
  const next: StickerSettings = {
    ...current,
    ...patch,
    packId: typeof patch.packId === "string" && patch.packId ? patch.packId : current.packId,
    enabledPacks: Array.isArray(patch.enabledPacks)
      ? [...new Set(patch.enabledPacks.map(String))]
      : current.enabledPacks,
    layoutMode: patch.layoutMode ? normalizeLayoutMode(patch.layoutMode) : current.layoutMode,
    sendGear: patch.sendGear ? normalizeSendGear(patch.sendGear) : current.sendGear,
    sendMode: patch.sendMode ? normalizeSendMode(patch.sendMode) : current.sendMode,
    onlineMode: patch.onlineMode !== undefined ? normalizeOnlineMode(patch.onlineMode) : current.onlineMode,
    onlineApiKey: patch.onlineApiKey !== undefined ? String(patch.onlineApiKey).trim().slice(0, 200) : current.onlineApiKey,
    onlineDailyBudget: patch.onlineDailyBudget !== undefined
      ? normalizeOnlineBudget(patch.onlineDailyBudget, current.onlineDailyBudget)
      : current.onlineDailyBudget,
    updatedAt: Date.now(),
  };
  writeJsonAtomic(settingsPath(), next);
  return next;
}

export function initStickerSystem(): void {
  // 测试/便携启动会改 MAXMA_BUNDLE_DIR / MAXMA_DATA_DIR；按根路径重新初始化。
  const key = `${builtinPackDir()}|${stickersDataRoot()}`;
  if (initialized && initializedFor === key) return;
  initialized = true;
  initializedFor = key;
  initError = null;
  try {
    fs.mkdirSync(stickersDataRoot(), { recursive: true });
    fs.mkdirSync(packsDir(), { recursive: true });
    // 内置索引：开发模式自动生成；只读便携包由构建脚本预生成。
    try {
      if (!builtinIndexIsCurrent(builtinPackDir())) {
        buildBuiltinPack(builtinPackDir());
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // 安装到只读位置（Program Files、只读盘符）时重建索引会写失败，但包里
      // 预生成的 index.db 仍然能读。以前这里一律置 initError → /api/stickers/index
      // 直接 500，整块表情面板变「表情库加载失败」。只有连索引都没有时才真算失败。
      if (!fs.existsSync(path.join(builtinPackDir(), "index.db"))) {
        initError = `内置表情索引生成失败: ${msg}`;
        console.error("[stickers]", initError);
      } else {
        console.warn("[stickers] 内置表情索引重建失败，沿用随包索引：", msg);
      }
    }
    ensurePackAt(userPackDir(), {
      id: USER_PACK_ID,
      name: "我的收藏",
      description: "上传/学图/收藏的稳定图库",
    });
    runStickerMigration();
    // 首次运行写入默认设置，后续尊重用户已有设置。
    if (!fs.existsSync(settingsPath())) {
      writeJsonAtomic(settingsPath(), { ...DEFAULT_SETTINGS, updatedAt: Date.now() });
    }
  } catch (err) {
    initError = err instanceof Error ? err.message : String(err);
    console.error("[stickers] init failed", err);
  }
}

export function stickerInitError(): string | null {
  return initError;
}

/**
 * 迁移实现在 ./migration（依赖方向 migration → service）。
 * 这里重新导出，是为了让 routes 与测试都不用改 import 路径。
 */
import { runStickerMigration } from "./migration";

export { migrateLegacyCustom, migrationStatus, runStickerMigration } from "./migration";
export type { StickerMigrationReport } from "./migration";

export function listPacks(): Array<PackMeta & { enabled: boolean }> {
  initStickerSystem();
  return scanPacksAll().map((pack) => ({
    ...pack,
    enabled: settingsEnabledIds().includes(pack.id),
  }));
}

function scanPacksAll(): PackMeta[] {
  // 直接 import 的函数会读 module 位置；Maxma 必须显式传两个根。
  const { scanPacks } = shared;
  const packs = scanPacks(builtinPackDir(), packsDir());
  // 内置目录物理名是 config/stickers；对外稳定 id 必须是 maxma_builtin。
  return packs.map((pack) =>
    path.resolve(pack.path) === path.resolve(builtinPackDir())
      ? { ...pack, id: BUILTIN_PACK_ID }
      : pack,
  );
}

export function settingsEnabledIds(): string[] {
  const settings = loadSettings();
  const packs = scanPacksAll();
  const active = packs.some((p) => p.id === settings.packId) ? settings.packId : packs[0]?.id || "";
  const ids = filterEnabledPacks(settings as never, packs, active);
  return ids.length > 0 ? ids : active ? [active] : [];
}

export function activePackId(): string {
  const settings = loadSettings();
  const packs = scanPacksAll();
  if (packs.some((p) => p.id === settings.packId)) return settings.packId;
  return packs.find((p) => p.id === BUILTIN_PACK_ID)?.id || packs[0]?.id || BUILTIN_PACK_ID;
}

export function getPack(packId: string): PackMeta | null {
  return scanPacksAll().find((p) => p.id === packId) || null;
}

export function getStore(packId: string): MemesStore | null {
  const pack = getPack(packId);
  if (!pack) return null;
  let mtimeMs = 0;
  try {
    mtimeMs = fs.statSync(path.join(pack.path, "index.db")).mtimeMs;
  } catch {
    mtimeMs = Date.now();
  }
  const hit = storeCache.get(pack.id);
  if (hit && hit.mtimeMs === mtimeMs) return hit.store;
  try {
    const store = new MemesStore(pack.path);
    storeCache.set(pack.id, { mtimeMs, store });
    return store;
  } catch (err) {
    console.error(`[stickers] 读取图库失败 ${pack.id}`, err);
    return null;
  }
}

export function invalidateStore(packId?: string): void {
  if (packId) storeCache.delete(packId);
  else storeCache.clear();
}

export function packUrl(packId: string, rel: string): string {
  return `/api/stickers/file/${encodeURIComponent(packId)}/${rel
    .split("/")
    .filter(Boolean)
    .map((s) => encodeURIComponent(s))
    .join("/")}`;
}

export function isSafeRelPath(rel: string): boolean {
  const posix = String(rel || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!posix || posix.includes("\0")) return false;
  if (posix.includes("..")) return false;
  if (posix.startsWith("/") || /^[a-zA-Z]:/.test(posix)) return false;
  const segs = posix.split("/");
  return segs.every((s) => s && s !== "." && s !== "..");
}

export function resolveMemeFile(packId: string, rel: string): string | null {
  if (!isSafeRelPath(rel)) return null;
  const pack = getPack(packId);
  const store = getStore(packId);
  if (!pack || !store) return null;
  const row = store.rows.find((r) => r.path === rel.replace(/\\/g, "/"));
  if (!row) return null;
  try {
    return store.resolveStored(row.path);
  } catch {
    return null;
  }
}

export function legacyResolve(category: string, filename: string): string | null {
  const rel = `${category}/${filename}`;
  const direct = resolveMemeFile(BUILTIN_PACK_ID, rel);
  if (direct) return direct;
  return resolveMemeFile(LEGACY_CUSTOM_PACK_ID, `custom/${filename}`);
}

export interface IndexMeme {
  packId: string;
  packName: string;
  path: string;
  url: string;
  tag: string;
  caption: string;
  keywords: string;
  file_name: string;
}

export function indexPayload(opts: {
  packId?: string;
  tag?: string;
  q?: string;
  limit?: number;
}): {
  ok: boolean;
  total: number;
  tags: Array<{ tag: string; count: number; mood?: string }>;
  packs: Array<PackMeta & { enabled: boolean }>;
  memes: IndexMeme[];
} {
  initStickerSystem();
  const settings = loadSettings();
  const enabled = settingsEnabledIds();
  const requested = opts.packId && opts.packId !== "all" ? opts.packId : "all";
  const ids = requested === "all" ? enabled : [requested];
  const packs = listPacks();
  const tagCounts = new Map<string, number>();
  const rows: IndexMeme[] = [];
  for (const id of ids) {
    const pack = packs.find((p) => p.id === id);
    const store = getStore(id);
    if (!pack || !store) continue;
    const listed = store.list(opts.tag, opts.q, Boolean(opts.tag));
    for (const m of listed.memes) {
      tagCounts.set(m.tag, (tagCounts.get(m.tag) || 0) + 1);
      rows.push({
        packId: id,
        packName: pack.name,
        path: m.path,
        url: packUrl(id, m.path),
        tag: m.tag,
        caption: m.caption || m.file_name || "",
        keywords: m.keywords || "",
        file_name: m.file_name,
      });
    }
  }
  // 去重：同一 pack/path 只留一条；跨 pack 同 path 仍保留（来源不同）。
  const unique = new Map<string, IndexMeme>();
  for (const row of rows) unique.set(`${row.packId}\u0000${row.path}`, row);
  const all = [...unique.values()];
  const limit = Math.max(1, Math.min(5000, Number(opts.limit) || 2000));
  const tags = [...tagCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([tag, count]) => ({ tag, count }));
  return {
    ok: true,
    total: all.length,
    tags,
    packs,
    memes: all.slice(0, limit),
  };
}

export function scanPack(packId: string): { added: number; removed: number } {
  const pack = getPack(packId);
  if (!pack) throw new Error("图库不存在");
  if (pack.source === "bundled") throw new Error("内置图库请用构建脚本重建索引");
  const files = walkPackImages(pack.path);
  const writer = openIndexWriter(pack.path);
  let added = 0;
  let removed = 0;
  try {
    const existing = writer.prepare("SELECT path FROM memes").all() as Array<{ path: string }>;
    const existingSet = new Set(existing.map((r) => r.path));
    const fileSet = new Set(files);
    for (const rel of files) {
      if (existingSet.has(rel)) continue;
      const row = shared.scanRowFor(rel);
      let mtime = Date.now();
      try {
        mtime = fs.statSync(path.join(pack.path, rel)).mtimeMs;
      } catch {
        /* ignore */
      }
      writer
        .prepare(
          "INSERT OR REPLACE INTO memes (path, tag, file_name, caption, keywords, mtime, captioned_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(row.path, row.tag, row.file_name, row.caption, "", mtime, null);
      added++;
    }
    for (const row of existing) {
      if (fileSet.has(row.path)) continue;
      writer.prepare("DELETE FROM memes WHERE path = ?").run(row.path);
      removed++;
    }
  } finally {
    writer.close();
    invalidateStore(packId);
  }
  return { added, removed };
}

export async function uploadSticker(
  file: File,
  opts: { tag?: string; caption?: string; keywords?: string } = {},
): Promise<{ success: boolean; path: string; filename: string; message: string; packId: string }> {
  initStickerSystem();
  const name = file.name || "upload";
  const ext = path.extname(name).toLowerCase();
  if (!IMAGE_EXTS.has(ext)) throw new Error(`不支持的文件格式: ${ext}`);
  const content = Buffer.from(await file.arrayBuffer());
  if (content.length > MAX_UPLOAD) throw new Error(`文件过大，最大 ${MAX_UPLOAD / 1024 / 1024}MB`);
  try {
    const meta = await sharp(content, ext === ".gif" ? { animated: true } : undefined).metadata();
    if (meta.width && meta.width > MAX_DIMENSION) throw new Error("图片宽度超过 4096");
    if (meta.height && meta.height > MAX_DIMENSION) throw new Error("图片高度超过 4096");
  } catch (err) {
    if (err instanceof Error && /超过 4096/.test(err.message)) throw err;
    throw new Error("图片解码失败，不是有效图片");
  }
  const rawTag = String(opts.tag || "daily").trim().toLowerCase();
  const tag = TAG_RE.test(rawTag) ? rawTag : legacyTagForCategory(rawTag);
  const hash = crypto.createHash("md5").update(content).digest("hex").slice(0, 16);
  const filename = `sticker_${hash}${ext}`;
  const rel = `memes/${tag}/${filename}`;
  const dst = path.join(userPackDir(), ...rel.split("/"));
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const wasNew = !fs.existsSync(dst);
  if (wasNew) fs.writeFileSync(dst, content);
  const writer = openIndexWriter(userPackDir());
  try {
    const exists = writer.prepare("SELECT path FROM memes WHERE path = ?").get(rel);
    if (!exists) {
      writer
        .prepare(
          "INSERT OR REPLACE INTO memes (path, tag, file_name, caption, keywords, mtime, captioned_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          rel,
          tag,
          filename,
          String(opts.caption || path.basename(filename, ext)).slice(0, 200),
          String(opts.keywords || tag).slice(0, 200),
          Date.now(),
          null,
        );
    }
  } finally {
    writer.close();
    invalidateStore(USER_PACK_ID);
  }
  return {
    success: true,
    packId: USER_PACK_ID,
    path: rel,
    filename,
    message: wasNew ? "上传成功" : "文件已存在（重复上传）",
  };
}

export function updateMeme(
  packId: string,
  rel: string,
  patch: { tag?: string; caption?: string; keywords?: string },
): boolean {
  const pack = getPack(packId);
  if (!pack || pack.source === "bundled") throw new Error("内置图库不可编辑");
  if (!isSafeRelPath(rel)) throw new Error("路径非法");
  const writer = openIndexWriter(pack.path);
  try {
    const row = writer.prepare("SELECT path FROM memes WHERE path = ?").get(rel);
    if (!row) return false;
    if (patch.tag !== undefined) {
      const tag = String(patch.tag).trim().toLowerCase();
      if (!TAG_RE.test(tag)) throw new Error("非法 tag");
      writer.prepare("UPDATE memes SET tag = ? WHERE path = ?").run(tag, rel);
    }
    if (patch.caption !== undefined) {
      writer.prepare("UPDATE memes SET caption = ? WHERE path = ?").run(String(patch.caption).slice(0, 200), rel);
    }
    if (patch.keywords !== undefined) {
      writer.prepare("UPDATE memes SET keywords = ? WHERE path = ?").run(String(patch.keywords).slice(0, 200), rel);
    }
    return true;
  } finally {
    writer.close();
    invalidateStore(packId);
  }
}

export function deleteMeme(packId: string, rel: string): boolean {
  const pack = getPack(packId);
  if (!pack || pack.source === "bundled") throw new Error("内置图库不可删除");
  if (!isSafeRelPath(rel)) throw new Error("路径非法");
  const file = path.join(pack.path, ...rel.split("/"));
  const writer = openIndexWriter(pack.path);
  try {
    const row = writer.prepare("SELECT path FROM memes WHERE path = ?").get(rel);
    if (!row) return false;
    writer.prepare("DELETE FROM memes WHERE path = ?").run(rel);
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* Windows 占用时保留文件，索引已删 */
    }
    return true;
  } finally {
    writer.close();
    invalidateStore(packId);
  }
}

export function setPackEnabled(packId: string, enabled: boolean): StickerSettings {
  const current = loadSettings();
  const ids = new Set(current.enabledPacks);
  if (enabled) ids.add(packId);
  else ids.delete(packId);
  const enabledPacks = [...ids];
  const nextPackId = !enabled && current.packId === packId && enabledPacks.length > 0
    ? enabledPacks[0]!
    : current.packId;
  return saveSettings({ enabledPacks, packId: nextPackId });
}

export function setActivePack(packId: string): StickerSettings {
  if (!getPack(packId)) throw new Error("图库不存在");
  return saveSettings({ packId });
}

export function recentItems(): Array<Record<string, unknown>> {
  const data = safeJsonRead<{ recent?: Array<Record<string, unknown>> }>(recentPath(), { recent: [] });
  return Array.isArray(data.recent) ? data.recent : [];
}

export function addRecent(item: Record<string, unknown>): void {
  const current = recentItems();
  const key = String(item.path || "");
  const next = [item, ...current.filter((x) => String(x.path || "") !== key)].slice(0, 50);
  writeJsonAtomic(recentPath(), { recent: next });
}

