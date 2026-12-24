/**
 * 演示素材检索：内置图标（lucide）与开放图片（Wikimedia Commons）。
 * 图标由渲染端栅格化后插入幻灯片；图片下载到工作区 deck-assets/ 并带回作者与许可。
 */
import * as fs from "node:fs";
import * as path from "node:path";

import type { MaxmaToolDescriptor, MaxmaToolResult } from "./descriptor";
import { PathPolicy } from "../kernel/path-policy";
import { deckCommandBroker } from "./deck-broker";
import { researchFetch } from "./research-proxy";
import type { DeckToolContext } from "./deck";

type FetchLike = typeof fetch;

interface CommonsPage {
  title?: string;
  imageinfo?: Array<{
    url?: string;
    thumburl?: string;
    descriptionurl?: string;
    mime?: string;
    width?: number;
    height?: number;
    extmetadata?: Record<string, { value?: string }>;
  }>;
}

export interface DeckImageCandidate {
  index: number;
  imagePath: string;
  title: string;
  attribution: string;
  license: string;
  sourceUrl: string;
}

function stripHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function slugOf(value: string): string {
  const cleaned = value
    .replace(/^File:/i, "")
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return (cleaned || "image").slice(0, 48).toLowerCase();
}

/** 解析 Wikimedia Commons 图片搜索响应，过滤掉非位图与缺链接的结果。 */
export function parseCommonsPages(payload: unknown): Array<{
  title: string;
  imageUrl: string;
  sourceUrl: string;
  mime: string;
  attribution: string;
  license: string;
}> {
  const pages = (payload as { query?: { pages?: Record<string, CommonsPage> } } | null)?.query?.pages ?? {};
  const out: Array<{
    title: string;
    imageUrl: string;
    sourceUrl: string;
    mime: string;
    attribution: string;
    license: string;
  }> = [];
  for (const page of Object.values(pages)) {
    const info = page.imageinfo?.[0];
    if (!info) continue;
    const mime = typeof info.mime === "string" ? info.mime : "";
    if (!["image/jpeg", "image/png", "image/webp"].includes(mime)) continue;
    const imageUrl = info.thumburl || info.url;
    if (typeof imageUrl !== "string" || !imageUrl) continue;
    const meta = info.extmetadata ?? {};
    out.push({
      title: stripHtml(page.title).replace(/^File:/i, "") || "Wikimedia 图片",
      imageUrl,
      sourceUrl: typeof info.descriptionurl === "string" ? info.descriptionurl : imageUrl,
      mime,
      attribution: stripHtml(meta.Artist?.value) || "Wikimedia Commons 贡献者",
      license: stripHtml(meta.LicenseShortName?.value) || "未标注",
    });
  }
  return out;
}

const SEARCH_HEADERS = {
  "user-agent": "MaxmaDeckAssets/1.0 (https://github.com/earendil-works/pi; local desktop research)",
};
const SEARCH_TIMEOUT_MS = 10_000;

async function imageInfoByTitlesOrIds(
  keys: string[],
  mode: "titles" | "pageids",
  fetchImpl: FetchLike,
): Promise<ReturnType<typeof parseCommonsPages>> {
  const url = new URL("https://commons.wikimedia.org/w/api.php");
  url.searchParams.set("action", "query");
  url.searchParams.set("format", "json");
  url.searchParams.set(mode, keys.join("|"));
  url.searchParams.set("prop", "imageinfo");
  url.searchParams.set("iiprop", "url|extmetadata|size|mime");
  url.searchParams.set("iiurlwidth", "960");
  const response = await fetchImpl(url.toString(), {
    headers: SEARCH_HEADERS,
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`图片元数据查询失败：HTTP ${response.status}`);
  const payload = await response.json() as { error?: { code?: string; info?: string }; query?: { pages?: Record<string, CommonsPage & { pageid?: number }> } };
  if (payload.error) throw new Error(`图片元数据查询失败：${payload.error.code || payload.error.info || "API error"}`);
  // MediaWiki pages 字典按 pageid 升序排列而非相关度排序，这里恢复搜索顺序。
  const rawPages = Object.values(payload.query?.pages ?? {});
  if (mode === "pageids") {
    const rank = new Map(keys.map((id, index) => [String(id), index]));
    rawPages.sort((a, b) => (rank.get(String(a.pageid)) ?? 0) - (rank.get(String(b.pageid)) ?? 0));
  }
  return parseCommonsPages({ query: { pages: Object.fromEntries(rawPages.map((p, i) => [`page_${i}`, p])) } });
}

/** Commons REST 搜索（w/rest.php）→ 按 pageids 批量取 imageinfo，避开 CirrusSearch 繁忙。 */
async function searchCommonsRestFiles(
  query: string,
  limit: number,
  fetchImpl: FetchLike,
): Promise<ReturnType<typeof parseCommonsPages>> {
  const restUrl = new URL("https://commons.wikimedia.org/w/rest.php/v1/search/page");
  restUrl.searchParams.set("q", query);
  restUrl.searchParams.set("limit", "24");
  const response = await fetchImpl(restUrl.toString(), {
    headers: SEARCH_HEADERS,
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Commons 图片检索失败：HTTP ${response.status}`);
  const payload = await response.json() as { pages?: Array<{ id?: number; title?: string }>; error?: string };
  if (payload.error) throw new Error(`Commons 图片检索失败：${payload.error}`);
  const ids: string[] = [];
  for (const page of payload.pages ?? []) {
    if (page.id && /^File:.*\.(jpe?g|png|webp)$/i.test(String(page.title ?? ""))) ids.push(String(page.id));
    if (ids.length >= Math.min(20, Math.max(limit * 4, 12))) break;
  }
  if (ids.length === 0) return [];
  return (await imageInfoByTitlesOrIds(ids, "pageids", fetchImpl)).slice(0, limit);
}

/** 第二回退：Wikipedia opensearch（前缀索引，长查询逐级缩短关键词）→ 条目 media-list → Commons imageinfo。 */
async function searchImagesViaArticleMedia(
  query: string,
  limit: number,
  fetchImpl: FetchLike,
): Promise<ReturnType<typeof parseCommonsPages>> {
  const lang = /[\u3040-\u30ff\u3400-\u9fff]/.test(query) ? "zh" : "en";
  const words = query.split(/\s+/).filter(Boolean);
  const candidates = [...new Set([query, words.slice(0, 3).join(" "), words.slice(0, 2).join(" "), words[0] || ""].filter((q) => q.length >= 2))];
  const articleTitles: string[] = [];
  for (const candidate of candidates) {
    const openUrl = new URL(`https://${lang}.wikipedia.org/w/api.php`);
    openUrl.searchParams.set("action", "opensearch");
    openUrl.searchParams.set("search", candidate);
    openUrl.searchParams.set("limit", "4");
    openUrl.searchParams.set("namespace", "0");
    openUrl.searchParams.set("format", "json");
    try {
      const openResponse = await fetchImpl(openUrl.toString(), {
        headers: SEARCH_HEADERS,
        signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
      });
      if (!openResponse.ok) continue;
      const openPayload = await openResponse.json() as [string, string[]?];
      for (const title of Array.isArray(openPayload?.[1]) ? openPayload![1]! : []) {
        if (title && !articleTitles.includes(title)) articleTitles.push(title);
      }
    } catch { /* 继续尝试更短的关键词 */ }
    if (articleTitles.length >= 3) break;
  }
  const fileTitles: string[] = [];
  for (const article of articleTitles.slice(0, 3)) {
    const mediaUrl = `https://${lang}.wikipedia.org/api/rest_v1/page/media-list/${encodeURIComponent(article.replace(/\s+/g, "_"))}`;
    try {
      const mediaResponse = await fetchImpl(mediaUrl, {
        headers: SEARCH_HEADERS,
        signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
      });
      if (!mediaResponse.ok) continue;
      const mediaPayload = await mediaResponse.json() as { items?: Array<{ title?: string; type?: string }> };
      for (const item of mediaPayload.items ?? []) {
        const title = String(item.title ?? "");
        if (/^File:.*\.(jpe?g|png|webp)$/i.test(title) && !fileTitles.includes(title)) fileTitles.push(title);
      }
    } catch { /* 单个条目媒体列表失败时继续尝试其余候选条目。 */ }
    if (fileTitles.length >= 12) break;
  }
  if (fileTitles.length === 0) return [];
  return (await imageInfoByTitlesOrIds(fileTitles.slice(0, 12), "titles", fetchImpl)).slice(0, limit);
}

export async function searchWikimediaImages(
  query: string,
  limit: number,
  fetchImpl: FetchLike = researchFetch,
): Promise<ReturnType<typeof parseCommonsPages>> {
  const url = new URL("https://commons.wikimedia.org/w/api.php");
  url.searchParams.set("action", "query");
  url.searchParams.set("format", "json");
  url.searchParams.set("generator", "search");
  url.searchParams.set("gsrsearch", `filetype:bitmap ${query}`);
  url.searchParams.set("gsrnamespace", "6");
  url.searchParams.set("gsrlimit", String(Math.min(20, Math.max(limit * 2, 4))));
  url.searchParams.set("prop", "imageinfo");
  url.searchParams.set("iiprop", "url|extmetadata|size|mime");
  url.searchParams.set("iiurlwidth", "960");
  let primaryError: unknown = null;
  try {
    const response = await fetchImpl(url.toString(), {
      headers: SEARCH_HEADERS,
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`图片搜索失败：HTTP ${response.status}`);
    const payload = await response.json() as { error?: { code?: string; info?: string } };
    // Commons 搜索繁忙时返回 HTTP 200 + error JSON（如 cirrussearch-too-busy-error），不能当 0 条处理。
    if (payload.error) {
      throw new Error(`图片搜索失败：${payload.error.code || payload.error.info || "Commons API error"}`);
    }
    const rows = parseCommonsPages(payload).slice(0, limit);
    if (rows.length > 0) return rows;
  } catch (error) {
    primaryError = error;
  }
  let lastFallbackError: unknown = null;
  for (const fallback of [searchCommonsRestFiles, searchImagesViaArticleMedia]) {
    try {
      const rows = await fallback(query, limit, fetchImpl);
      if (rows.length > 0 || !primaryError) return rows;
    } catch (error) {
      lastFallbackError = error;
    }
  }
  if (primaryError instanceof Error) throw primaryError;
  if (lastFallbackError instanceof Error) throw lastFallbackError;
  return [];
}

function extOfMime(mime: string): string {
  if (mime === "image/png") return ".png";
  if (mime === "image/webp") return ".webp";
  return ".jpg";
}

function resolveWorkspacePath(
  rawPath: string,
  cwd: string | undefined,
  policy: PathPolicy | undefined,
): string {
  const base = cwd || process.cwd();
  const checker = policy ?? new PathPolicy({ cwd: base, roots: [base] });
  const decision = checker.check(rawPath, "write");
  if (!decision.allowed) {
    throw new Error(`素材路径被拒绝（${decision.code ?? "PATH_OUTSIDE_ROOT"}）：${decision.reason ?? "路径不在授权工作区内"}`);
  }
  return decision.resolved ?? path.resolve(base, rawPath);
}

export interface DeckAssetsToolContext extends DeckToolContext {
  /** 测试注入用。 */
  fetchImpl?: FetchLike;
}

export function deckAssetsTool(context: DeckAssetsToolContext): MaxmaToolDescriptor {
  return {
    name: "deck_assets",
    label: "检索演示素材",
    description:
      "检索演示素材：kind=icon 返回图标 name；" +
      "kind=image 下载开放图片到工作区，返回 imagePath、作者、许可、来源。",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["icon", "image"] },
        query: { type: "string" },
        count: { type: "number" },
      },
      required: ["kind", "query"],
      additionalProperties: false,
    },
    approval: "write",
    async execute(_toolCallId, rawParams): Promise<MaxmaToolResult> {
      const params = rawParams && typeof rawParams === "object" && !Array.isArray(rawParams)
        ? rawParams as Record<string, unknown>
        : {};
      const kind = params.kind === "image" ? "image" : "icon";
      const query = typeof params.query === "string" ? params.query.trim() : "";
      if (!query) {
        return { content: [{ type: "text", text: JSON.stringify({ ok: false, error: "query 不能为空" }) }] };
      }
      try {
        if (kind === "icon") {
          const reply = await deckCommandBroker.request(
            context.sessionId,
            "icons",
            { query },
            context.sendEvent,
          );
          if (!reply.ok) throw new Error(reply.error || "图标检索失败");
          return { content: [{ type: "text", text: JSON.stringify({ ok: true, ...(reply.result as Record<string, unknown>) }) }] };
        }
        const count = typeof params.count === "number" && Number.isFinite(params.count)
          ? Math.min(4, Math.max(1, Math.floor(params.count)))
          : 3;
        const found = await searchWikimediaImages(query, count, context.fetchImpl);
        if (found.length === 0) {
          return { content: [{ type: "text", text: JSON.stringify({ ok: true, images: [], note: "没有找到可用图片，换一个更具体的关键词再试" }) }] };
        }
        const base = context.cwd || process.cwd();
        const folder = resolveWorkspacePath(path.join(base, "deck-assets"), context.cwd, context.pathPolicy);
        fs.mkdirSync(folder, { recursive: true });
        const stamp = Date.now().toString(36);
        const candidates: DeckImageCandidate[] = [];
        const previews: Array<{ type: "image"; data: string; mimeType: string }> = [];
        for (let index = 0; index < found.length; index += 1) {
          const item = found[index]!;
          const response = await (context.fetchImpl ?? researchFetch)(item.imageUrl, {
            headers: { "user-agent": "MaxmaDeckAssets/1.0 (https://github.com/earendil-works/pi; local desktop research)" },
            redirect: "error",
            signal: AbortSignal.timeout(15_000),
          });
          if (!response.ok) continue;
          const bytes = Buffer.from(await response.arrayBuffer());
          if (bytes.length === 0 || bytes.length > 5 * 1024 * 1024) continue;
          const ext = extOfMime(item.mime);
          const target = path.join(folder, `${stamp}-${index + 1}-${slugOf(item.title)}${ext}`);
          fs.writeFileSync(target, bytes);
          candidates.push({
            index: candidates.length,
            imagePath: target,
            title: item.title,
            attribution: item.attribution,
            license: item.license,
            sourceUrl: item.sourceUrl,
          });
          previews.push({
            type: "image",
            data: bytes.toString("base64"),
            mimeType: item.mime,
          });
        }
        if (candidates.length === 0) {
          return { content: [{ type: "text", text: JSON.stringify({ ok: false, error: "图片下载失败或超过 5MB 限制" }) }] };
        }
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                ok: true,
                images: candidates.map(({ index, imagePath, title, attribution, license, sourceUrl }) => ({
                  index, imagePath, title, attribution, license, sourceUrl,
                })),
                note: "用 imagePath 传给 add_slide/set_image/add_image；生成材料时保留作者与许可信息。",
              }),
            },
            ...previews,
          ],
        };
      } catch (error) {
        return {
          content: [{
            type: "text",
            text: JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }),
          }],
        };
      }
    },
  };
}
