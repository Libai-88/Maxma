/**
 * stickers/legacy.ts — 旧表情协议的只读投影。
 *
 * 这些接口早于 dsh-meme pack 模型（分类目录、YAML 收藏/最近、随机推荐）。
 * 与主存储解耦，避免 service.ts 继续膨胀；路由仍按原路径返回同一形状。
 */
import * as fs from "node:fs";

import { BUILTIN_PACK_ID, LEGACY_CUSTOM_PACK_ID, legacyFavoritesPath, legacyRecentPath } from "./paths";
import { getStore, initStickerSystem, packUrl, recentItems } from "./service";

/**
 * 文件存在但解析/读取失败：不允许降级成空数组，否则下一次写入会把用户全部
 * 收藏覆盖成 1 条。ENOENT 仍走正常「还没建文件」语义。
 */
export class StickerStoreError extends Error {}

function readLegacyYaml(file: string): Record<string, unknown> | null {
  if (!fs.existsSync(file)) return null;
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    throw new StickerStoreError(`读取收藏配置失败：${String(err)}`);
  }
  try {
    const parsed = Bun.YAML.parse(raw) as Record<string, unknown> | null;
    if (parsed !== null && (typeof parsed !== "object" || Array.isArray(parsed))) {
      throw new StickerStoreError("收藏配置格式错误（顶层必须是对象）");
    }
    return parsed;
  } catch (err) {
    if (err instanceof StickerStoreError) throw err;
    throw new StickerStoreError(`收藏配置解析失败：${String(err)}`);
  }
}

export function legacyIndex(): Record<string, unknown> {
  initStickerSystem();
  const out: Record<string, unknown> = {};
  for (const id of [BUILTIN_PACK_ID, LEGACY_CUSTOM_PACK_ID]) {
    const store = getStore(id);
    if (!store) continue;
    for (const row of store.rows) {
      const category = row.path.startsWith("custom/") ? "custom" : row.path.split("/")[0] || "custom";
      out[row.path] = {
        category,
        filename: row.file_name,
        path: row.path,
      };
    }
  }
  return out;
}

export function legacyCategories(): Record<string, number> {
  initStickerSystem();
  const categories: Record<string, number> = {};
  const builtin = getStore(BUILTIN_PACK_ID);
  if (builtin) {
    for (const row of builtin.rows) {
      const category = row.path.split("/")[0] || "";
      if (!category || category === "custom") continue;
      categories[category] = (categories[category] || 0) + 1;
    }
  }
  const legacy = getStore(LEGACY_CUSTOM_PACK_ID);
  if (legacy?.rows.length) categories.custom = legacy.rows.length;
  return categories;
}

export function randomByCategory(category: string): { path: string; category: string; url: string } | null {
  initStickerSystem();
  const store = getStore(BUILTIN_PACK_ID);
  if (!store) return null;
  const rows = store.rows.filter((r) => r.path.startsWith(`${category}/`));
  if (rows.length === 0) return null;
  const pick = rows[Math.floor(Math.random() * rows.length)]!;
  return { path: pick.path, category, url: packUrl(BUILTIN_PACK_ID, pick.path) };
}

export function legacyFavorites(): Array<Record<string, unknown>> {
  const parsed = readLegacyYaml(legacyFavoritesPath());
  if (parsed === null) return [];
  const list = Array.isArray(parsed.favorites) ? parsed.favorites : [];
  return list.map((item) => ({
    ...(item as Record<string, unknown>),
    path: `${(item as Record<string, unknown>).category ?? ""}/${(item as Record<string, unknown>).filename ?? ""}`,
    usage_count: 0,
  }));
}

export function legacyRecent(): Array<Record<string, unknown>> {
  const parsed = readLegacyYaml(legacyRecentPath());
  if (parsed === null) return recentItems();
  return Array.isArray(parsed.recent) ? parsed.recent : [];
}

export function recommendations(limit = 4): Array<{ category: string; filename: string; path: string; url: string }> {
  initStickerSystem();
  const store = getStore(BUILTIN_PACK_ID);
  if (!store) return [];
  const preferred = ["happy", "daily", "sad", "confused"];
  const out: Array<{ category: string; filename: string; path: string; url: string }> = [];
  for (const mood of preferred) {
    const rows = store.rows.filter((r) => r.tag === mood).slice(0, 1);
    for (const row of rows) {
      const category = row.path.split("/")[0] || "daily";
      out.push({
        category,
        filename: row.file_name,
        path: row.path,
        url: packUrl(BUILTIN_PACK_ID, row.path),
      });
    }
    if (out.length >= limit) break;
  }
  return out.slice(0, Math.max(1, Math.min(12, limit)));
}
