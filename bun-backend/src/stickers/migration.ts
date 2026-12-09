/**
 * migration.ts — 旧表情数据迁移（M0-M5）。
 *
 * 从 service.ts 抽出来：迁移是「一次性、只读旧数据、写 marker」的路径，与运行期的
 * 图库索引/上传/扫描完全不同的变更节奏。service.ts 已到 777 行（上限 800）。
 *
 * 依赖方向是单向的：migration → service（要用 getStore / ensurePackAt / legacyResolve），
 * service 只在 initStickerSystem 里调用 runStickerMigration，不反向依赖本模块。
 */
import * as fs from "node:fs";
import * as path from "node:path";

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
  recentPath,
  stickersDataRoot,
  userPackDir,
} from "./paths";
import {
  ensurePackAt,
  legacyTagForCategory,
  openIndexWriter,
  walkPackImages,
} from "../../../bun-shared/dsh-meme/memes";
import { getStore, legacyResolve, safeJsonRead, writeJsonAtomic } from "./service";

/** 迁移阶段只读旧 YAML 收藏（service 里那份是私有的，且只服务迁移）。 */
function readLegacyFavoritesYaml(): Array<Record<string, unknown>> {
  try {
    if (!fs.existsSync(legacyFavoritesPath())) return [];
    const parsed = Bun.YAML.parse(fs.readFileSync(legacyFavoritesPath(), "utf8")) as {
      favorites?: Array<Record<string, unknown>>;
    } | null;
    return Array.isArray(parsed?.favorites) ? parsed.favorites : [];
  } catch {
    return [];
  }
}

/** 迁移只接受位图扩展名；与 service 的写入路径保持一致。 */
const IMAGE_EXTS = new Set([".webp", ".png", ".jpg", ".jpeg", ".gif"]);
/** 分类名会拼进路径，只允许安全字符。 */
const CATEGORY_SAFE_RE = /^[\w\u4e00-\u9fff-]+$/;
/** 把旧 data/config/stickers/custom 复制到 legacy pack；不删原文件。 */
export function migrateLegacyCustom(): { copied: number; skipped: number } {
  const src = legacyCustomSourceDir();
  const dst = legacyCustomPackDir();
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) return { copied: 0, skipped: 0 };
  ensurePackAt(dst, {
    id: LEGACY_CUSTOM_PACK_ID,
    name: "旧自定义表情（兼容）",
    description: "从旧 custom 目录迁移，仅用于兼容旧消息",
  });
  const files = fs
    .readdirSync(src)
    .filter((f) => IMAGE_EXTS.has(path.extname(f).toLowerCase()));
  let copied = 0;
  let skipped = 0;
  const writer = openIndexWriter(dst);
  try {
    for (const file of files) {
      const rel = `custom/${file}`;
      const target = path.join(dst, "custom", file);
      if (fs.existsSync(target)) {
        skipped++;
      } else {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(path.join(src, file), target);
        copied++;
      }
      const exists = writer.prepare("SELECT path FROM memes WHERE path = ?").get(rel);
      if (!exists) {
        writer
          .prepare(
            "INSERT OR REPLACE INTO memes (path, tag, file_name, caption, keywords, mtime, captioned_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          )
          .run(rel, "daily", file, path.basename(file, path.extname(file)).slice(0, 200), "custom", Date.now(), null);
      }
    }
  } finally {
    writer.close();
  }
  return { copied, skipped };
}

export interface StickerMigrationReport {
  version: 1;
  at: number;
  backupDir: string;
  ok: boolean;
  custom: { copied: number; skipped: number };
  favorites: { copied: number; skipped: number };
  recent: { migrated: boolean; count: number };
  reconcile: {
    builtinRows: number;
    builtinImages: number;
    legacyRows: number;
    legacyImages: number;
    oldUrlsChecked: number;
    oldUrlsOk: number;
  };
  errors: string[];
}

function migrationMarkerPath(): string {
  return path.join(stickersDataRoot(), "migration.json");
}

function copyIfExists(src: string, dst: string): void {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try {
    fs.cpSync(src, dst, { recursive: true });
  } catch (err) {
    throw new Error(`备份失败 ${path.basename(src)}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * 旧数据迁移（M0-M5）。只复制/索引，不删除旧 YAML、custom 或内置图片。
 * 迁移结果写入 data/stickers/migration.json；失败只记录，不阻断新系统启动。
 */
export function runStickerMigration(): StickerMigrationReport {
  const marker = migrationMarkerPath();
  if (fs.existsSync(marker)) {
    try {
      return JSON.parse(fs.readFileSync(marker, "utf8")) as StickerMigrationReport;
    } catch {
      /* 损坏的 marker 走重建 */
    }
  }
  const at = Date.now();
  const backup = backupDir(at);
  const errors: string[] = [];
  const report: StickerMigrationReport = {
    version: 1,
    at,
    backupDir: backup,
    ok: false,
    custom: { copied: 0, skipped: 0 },
    favorites: { copied: 0, skipped: 0 },
    recent: { migrated: false, count: 0 },
    reconcile: { builtinRows: 0, builtinImages: 0, legacyRows: 0, legacyImages: 0, oldUrlsChecked: 0, oldUrlsOk: 0 },
    errors,
  };
  try {
    // M0 备份：旧 custom + 三个 YAML；备份失败仍不阻断读取旧数据。
    copyIfExists(legacyCustomSourceDir(), path.join(backup, "config", "stickers", "custom"));
    for (const file of [legacyFavoritesPath(), legacyRecentPath(), legacyPreferencesPath()]) {
      copyIfExists(file, path.join(backup, "api", "data", path.basename(file)));
    }
    // M2 旧 custom → maxma_legacy_custom（原地原文件保留）。
    report.custom = migrateLegacyCustom();
    // M3 用户 pack 由 initStickerSystem 的 ensurePackAt 创建；这里确保以支持独立调用。
    ensurePackAt(userPackDir(), { id: USER_PACK_ID, name: "我的收藏" });

    // M4 旧 YAML favorites → dsh-meme-user：复制图片并写索引行。
    const favorites = readLegacyFavoritesYaml();
    if (favorites.length > 0) {
      const writer = openIndexWriter(userPackDir());
      try {
        for (const fav of favorites) {
          const category = String(fav.category || "");
          const filename = String(fav.filename || "");
          if (!CATEGORY_SAFE_RE.test(category) || !filename || filename.includes("/") || filename.includes("\\")) {
            report.favorites.skipped++;
            continue;
          }
          const src = path.join(builtinPackDir(), category, filename);
          if (!fs.existsSync(src) || !IMAGE_EXTS.has(path.extname(filename).toLowerCase())) {
            report.favorites.skipped++;
            continue;
          }
          const tag = legacyTagForCategory(category) || "daily";
          const rel = `memes/${tag}/${filename}`;
          const dst = path.join(userPackDir(), "memes", tag, filename);
          if (fs.existsSync(dst)) {
            report.favorites.skipped++;
            continue;
          }
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.copyFileSync(src, dst);
          writer
            .prepare(
              "INSERT OR REPLACE INTO memes (path, tag, file_name, caption, keywords, mtime, captioned_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            )
            .run(rel, tag, filename, path.basename(filename, path.extname(filename)), category, Date.now(), null);
          report.favorites.copied++;
        }
      } catch (err) {
        errors.push(`favorites: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        writer.close();
      }
    }

    // M4 旧 recent YAML → data/stickers/recent.json；已有新文件则不覆盖。
    try {
      const yamlRecent = safeJsonRead<{ recent?: Array<Record<string, unknown>> }>(recentPath(), { recent: [] });
      if (!fs.existsSync(recentPath()) && fs.existsSync(legacyRecentPath())) {
        const parsed = Bun.YAML.parse(fs.readFileSync(legacyRecentPath(), "utf8")) as {
          recent?: Array<Record<string, unknown>>;
        } | null;
        if (Array.isArray(parsed?.recent)) {
          writeJsonAtomic(recentPath(), { recent: parsed.recent });
          report.recent = { migrated: true, count: parsed.recent.length };
        }
      } else {
        report.recent = { migrated: false, count: Array.isArray(yamlRecent.recent) ? yamlRecent.recent.length : 0 };
      }
      void yamlRecent;
    } catch (err) {
      errors.push(`recent: ${err instanceof Error ? err.message : String(err)}`);
    }

    // M5 对账 + 旧 URL 抽样（只证明 shim 能解析，不访问 HTTP）。
    try {
      const builtinStore = getStore(BUILTIN_PACK_ID);
      const legacyStore = getStore(LEGACY_CUSTOM_PACK_ID);
      report.reconcile.builtinRows = builtinStore?.rows.length || 0;
      // builtin pack 的扫描根包含旧的 custom 子目录；custom 由 maxma_legacy_custom 负责。
      report.reconcile.builtinImages = walkPackImages(builtinPackDir()).filter((rel) => !rel.startsWith("custom/")).length;
      report.reconcile.legacyRows = legacyStore?.rows.length || 0;
      report.reconcile.legacyImages = walkPackImages(legacyCustomPackDir()).length;
      const samples = (builtinStore?.rows || []).slice(0, 200);
      report.reconcile.oldUrlsChecked = samples.length;
      for (const row of samples) {
        const category = row.path.split("/")[0] || "";
        if (legacyResolve(category, row.file_name)) report.reconcile.oldUrlsOk++;
      }
      if (report.reconcile.builtinRows !== report.reconcile.builtinImages) {
        errors.push(`内置对账失败: rows=${report.reconcile.builtinRows} images=${report.reconcile.builtinImages}`);
      }
      if (report.custom.copied + report.custom.skipped > 0 && report.reconcile.legacyRows !== report.reconcile.legacyImages) {
        errors.push(`旧 custom 对账失败: rows=${report.reconcile.legacyRows} images=${report.reconcile.legacyImages}`);
      }
    } catch (err) {
      errors.push(`reconcile: ${err instanceof Error ? err.message : String(err)}`);
    }
    report.ok = errors.length === 0;
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
    report.ok = false;
  }
  try {
    writeJsonAtomic(marker, report);
  } catch {
    /* marker 写失败不阻断启动 */
  }
  return report;
}

export function migrationStatus(): StickerMigrationReport | null {
  try {
    return JSON.parse(fs.readFileSync(migrationMarkerPath(), "utf8")) as StickerMigrationReport;
  } catch {
    return null;
  }
}

