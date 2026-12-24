/**
 * 检索缓存：同一页、同一 query 不重复抓。
 *
 * 为什么需要它：研究阶段会把「搜一次 + 抓几页」当成常规动作，没有缓存时
 * 同一个 URL 在被反复引用时会被反复拉取——既慢，又容易被搜索端点限流。
 * 键是「归一化后的 URL」或「query+参数」，值为完整结果；命中时调用方返回
 * `cached: true`，模型因此知道自己拿到的是旧数据。
 *
 * 落盘目录 `<data>/api/data/web-cache/`；`MAXMA_WEB_CACHE=0` 关闭，
 * `MAXMA_WEB_CACHE_DIR` 换目录（测试用）。缓存内容本身仍是真实抓到的网页，
 * 所以命中时照常记入来源账本。
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { maxmaDataRoot } from "../kernel/project-paths";

/** 网页正文 24 小时；搜索结果 12 小时。 */
export const WEB_PAGE_TTL_MS = 24 * 60 * 60 * 1000;
export const WEB_SEARCH_TTL_MS = 12 * 60 * 60 * 1000;

const MAX_ENTRIES = 400;

export function webCacheEnabled(): boolean {
  return process.env.MAXMA_WEB_CACHE !== "0";
}

export function webCacheDir(): string {
  const override = process.env.MAXMA_WEB_CACHE_DIR;
  if (override && override.trim()) return path.resolve(override.trim());
  return path.join(maxmaDataRoot(), "api", "data", "web-cache");
}

function entryPath(key: string): string {
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 32);
  return path.join(webCacheDir(), `${hash}.json`);
}

export interface WebCacheHit<T> {
  value: T;
  cachedAt: number;
  ageMs: number;
}

export function readWebCache<T>(key: string, ttlMs: number, now = Date.now()): WebCacheHit<T> | null {
  if (!webCacheEnabled()) return null;
  try {
    const raw = fs.readFileSync(entryPath(key), "utf8");
    const parsed = JSON.parse(raw) as { key?: unknown; cachedAt?: unknown; value?: unknown };
    if (parsed.key !== key) return null;
    const cachedAt = typeof parsed.cachedAt === "number" ? parsed.cachedAt : 0;
    const ageMs = now - cachedAt;
    if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > ttlMs) return null;
    return { value: parsed.value as T, cachedAt, ageMs };
  } catch {
    return null;
  }
}

function prune(dir: string): void {
  try {
    const names = fs.readdirSync(dir);
    // 目录没满就不统计 mtime：每次写入都全量 stat 一轮，等于把缓存变成新的慢点。
    if (names.length <= MAX_ENTRIES) return;
    const files = names
      .map((name) => ({ name, at: fs.statSync(path.join(dir, name)).mtimeMs }))
      .sort((a, b) => b.at - a.at);
    for (const stale of files.slice(MAX_ENTRIES)) {
      fs.rmSync(path.join(dir, stale.name), { force: true });
    }
  } catch {
    /* 清理失败不影响读写 */
  }
}

export function writeWebCache<T>(key: string, value: T, now = Date.now()): void {
  if (!webCacheEnabled()) return;
  try {
    const dir = webCacheDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(entryPath(key), JSON.stringify({ key, cachedAt: now, value }), "utf8");
    prune(dir);
  } catch {
    /* 缓存写失败不影响本次结果 */
  }
}

export function clearWebCache(): void {
  try {
    fs.rmSync(webCacheDir(), { recursive: true, force: true });
  } catch {
    /* 没有目录也算清空 */
  }
}
