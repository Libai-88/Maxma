/**
 * 演示素材检索：内置图标（lucide）与开放图片（Wikimedia Commons）。
 * 图标由渲染端栅格化后插入幻灯片；图片下载到工作区 deck-assets/ 并带回作者与许可。
 */
import * as fs from "node:fs";
import * as path from "node:path";

import type { MaxmaToolDescriptor, MaxmaToolResult } from "./descriptor";
import { PathPolicy } from "../kernel/path-policy";
import { deckCommandBroker } from "./deck-broker";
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

export async function searchWikimediaImages(
  query: string,
  limit: number,
  fetchImpl: FetchLike = fetch,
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
  const response = await fetchImpl(url.toString(), {
    headers: { "user-agent": "MaxmaDeckAssets/1.0 (local desktop presentation tool)" },
  });
  if (!response.ok) throw new Error(`图片搜索失败：HTTP ${response.status}`);
  const payload = await response.json();
  return parseCommonsPages(payload).slice(0, limit);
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
      "检索演示素材：kind=icon 搜内置图标（返回 name，用 add_icon 插入）；" +
      "kind=image 搜 Wikimedia Commons 图片并下载到 deck-assets/，返回 imagePath、作者、许可。",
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
          const response = await (context.fetchImpl ?? fetch)(item.imageUrl, {
            headers: { "user-agent": "MaxmaDeckAssets/1.0 (local desktop presentation tool)" },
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
                images: candidates.map(({ index, imagePath, title, attribution, license }) => ({
                  index, imagePath, title, attribution, license,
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
