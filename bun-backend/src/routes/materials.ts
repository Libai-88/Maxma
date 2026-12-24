/**
 * 会话材料库接口（仅本机回环）：工作台材料面板的创建、浏览、预览与删除。
 *
 * 数据在 `bun-sidecar/src/store/agent-store.ts` 的 `materials` 表里，与 Agent 的
 * material_add / material_list / material_get 共用同一份材料数据；每个请求都带
 * `session_id`，材料只在所属会话内可见。
 */
import { Hono } from "hono";
import type { Context } from "hono";

import { requestIsLoopback } from "../middleware/loopback";
import { locatePersistedSession } from "../services/agent-workspace";
import {
  addMaterial,
  deleteMaterial,
  getMaterial,
  listMaterialPage,
  MATERIAL_MAX_BYTES,
  MATERIAL_TEXT_MAX_CHARS,
  type MaterialKind,
} from "../../../bun-sidecar/src/store/agent-store";

function errorResponse(c: Context, status: 400 | 403 | 404, code: string, message: string) {
  return c.json({ error: { code, message } }, status);
}

function sessionOf(c: Context): string {
  return (c.req.query("session_id") ?? "").trim();
}

function kindOf(c: Context): MaterialKind | undefined {
  const raw = c.req.query("kind");
  return raw === "image" || raw === "text" ? raw : undefined;
}

const MAX_REQUEST_BYTES = MATERIAL_MAX_BYTES + 64 * 1024;
const IMAGE_HEADERS = {
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  jpeg: [0xff, 0xd8, 0xff],
  gif: [0x47, 0x49, 0x46, 0x38],
  webp: [0x52, 0x49, 0x46, 0x46],
} as const;

function validInlineImage(value: string): boolean {
  const commaIndex = value.indexOf(",");
  if (commaIndex < 0) return false;
  const headerName = value.slice(0, commaIndex);
  const kind = headerName === "data:image/png;base64" ? "png"
    : headerName === "data:image/jpeg;base64" ? "jpeg"
      : headerName === "data:image/webp;base64" ? "webp"
        : headerName === "data:image/gif;base64" ? "gif" : undefined;
  if (!kind) return false;
  const encoded = value.slice(commaIndex + 1);
  if (encoded.length === 0 || encoded.length % 4 !== 0) return false;

  let padding = false;
  for (let i = 0; i < encoded.length; i++) {
    const code = encoded.charCodeAt(i);
    const alphabet = (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) ||
      (code >= 0x30 && code <= 0x39) || code === 0x2b || code === 0x2f;
    if (code === 0x3d && i >= encoded.length - 2) padding = true;
    else if (!alphabet || padding) return false;
  }

  const header = Buffer.from(encoded.slice(0, 16), "base64");
  if (!IMAGE_HEADERS[kind].every((byte, index) => header[index] === byte)) return false;
  if (kind === "webp") return header.toString("ascii", 8, 12) === "WEBP";
  if (kind === "gif") return header.toString("ascii", 3, 6) === "87a" || header.toString("ascii", 3, 6) === "89a";
  return true;
}

export interface MaterialRouteOptions {
  hasLiveSession?: (sessionId: string) => boolean;
}

export function createMaterialRoutes(options: MaterialRouteOptions = {}): Hono {
  const app = new Hono();
  const sessionExists = (sessionId: string) => options.hasLiveSession?.(sessionId) || locatePersistedSession(sessionId);

  const guard = async (c: Context, next: () => Promise<void>) => {
    if (!requestIsLoopback(c)) {
      return errorResponse(c, 403, "LOOPBACK_ONLY", "材料接口仅允许本机访问");
    }
    if (!sessionOf(c)) {
      return errorResponse(c, 400, "SESSION_REQUIRED", "缺少 session_id");
    }
    c.header("Cache-Control", "no-store");
    await next();
  };
  app.use("/api/materials", guard);
  app.use("/api/materials/*", guard);

  app.post("/api/materials", async (c) => {
    const contentLength = Number(c.req.header("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
      return errorResponse(c, 400, "MATERIAL_INVALID", "请求内容过大");
    }

    const rawBody = await c.req.text();
    if (Buffer.byteLength(rawBody, "utf8") > MAX_REQUEST_BYTES) {
      return errorResponse(c, 400, "MATERIAL_INVALID", "请求内容过大");
    }

    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return errorResponse(c, 400, "MATERIAL_INVALID", "请求 JSON 无效");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return errorResponse(c, 400, "MATERIAL_INVALID", "请求内容无效");
    }

    const input = body as Record<string, unknown>;
    if ((input.kind !== "text" && input.kind !== "image") || typeof input.title !== "string" ||
        (input.source !== undefined && typeof input.source !== "string") || typeof input.content !== "string") {
      return errorResponse(c, 400, "MATERIAL_INVALID", "kind、title、source 或 content 无效");
    }
    if (!input.content.trim()) return errorResponse(c, 400, "MATERIAL_INVALID", "材料内容为空");
    if (input.kind === "text" && input.content.length > MATERIAL_TEXT_MAX_CHARS) {
      return errorResponse(c, 400, "MATERIAL_INVALID", "文字材料超过字符上限");
    }
    if (input.kind === "image" && !validInlineImage(input.content)) {
      return errorResponse(c, 400, "MATERIAL_INVALID", "图片必须是 PNG、JPEG、WebP 或 GIF 的有效 base64 data URL");
    }
    if (!sessionExists(sessionOf(c))) {
      return errorResponse(c, 404, "SESSION_NOT_FOUND", "会话不存在或已删除");
    }

    try {
      const material = addMaterial({
        sessionId: sessionOf(c),
        kind: input.kind,
        title: input.title,
        source: typeof input.source === "string" ? input.source : "",
        content: input.content,
      });
      const { content: _content, ...index } = material;
      return c.json({ material: index }, 201);
    } catch (error) {
      return errorResponse(c, 400, "MATERIAL_INVALID", error instanceof Error ? error.message : "材料无效");
    }
  });

  app.get("/api/materials", (c) => {
    const limitRaw = Number(c.req.query("limit") ?? "");
    const cursor = c.req.query("before");
    const match = cursor?.match(/^(\d{1,15}):(mat_[a-z0-9]{1,32})$/);
    if (cursor !== undefined && !match) return errorResponse(c, 400, "BAD_CURSOR", "材料分页游标无效");
    return c.json(listMaterialPage(sessionOf(c), {
      kind: kindOf(c),
      limit: Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : undefined,
      before: match ? { createdAt: Number(match[1]), id: match[2]! } : undefined,
    }));
  });

  app.get("/api/materials/:id", (c) => {
    const material = getMaterial(c.req.param("id"), sessionOf(c));
    if (!material) return errorResponse(c, 404, "MATERIAL_NOT_FOUND", "材料不存在或不属于当前会话");
    return c.json({ material });
  });

  app.delete("/api/materials/:id", (c) => {
    const removed = deleteMaterial(c.req.param("id"), sessionOf(c));
    if (!removed) return errorResponse(c, 404, "MATERIAL_NOT_FOUND", "材料不存在或不属于当前会话");
    return c.json({ ok: true, deleted: true });
  });

  return app;
}
