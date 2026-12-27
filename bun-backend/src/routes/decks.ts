/**
 * 工作台演示文稿的导入/导出接口（仅本机回环）。
 *
 * 编辑态由前端 DeckDoc 持有；这里负责把 DeckDoc 写成原生 PPTX，
 * 以及把已有 PPTX 解析成可编辑文档。导出路径始终限制在授权工作区内。
 */
import type { Context } from "hono";
import { Hono } from "hono";
import * as fs from "node:fs";
import * as path from "node:path";

import { getApiDataDir } from "../app-paths";
import { requestIsLoopback } from "../middleware/loopback";
import { getWorkspaceRoot, listWorkspaceRoots, touchWorkspaceRoot } from "../services/workspace-store";
import { exportDeckToPptx } from "../../../bun-sidecar/src/tools/deck-pptx";
import { importPptxToDeck } from "../../../bun-sidecar/src/tools/deck-import";
import { normalizeDeckDoc } from "../../../bun-sidecar/src/deck/rules";
import { deckDeliveryCheck } from "../../../web/src/lib/deckComposition";

const MAX_DECK_JSON = 20 * 1024 * 1024;
const MAX_PPTX_BYTES = 20 * 1024 * 1024;

function errorResponse(c: Context, status: 400 | 403 | 404 | 413 | 500, code: string, message: string) {
  return c.json({ error: { code, message } }, status);
}

function safeName(value: unknown): string {
  const raw = typeof value === "string" ? value : "";
  const cleaned = raw.replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
  return cleaned || "演示文稿";
}

function validDeck(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const deck = value as Record<string, unknown>;
  if (deck.version !== 1) return false;
  if (typeof deck.title !== "string" || !deck.title.trim()) return false;
  if (!Array.isArray(deck.slides) || deck.slides.length === 0 || deck.slides.length > 80) return false;
  return deck.slides.every((slide) => slide && typeof slide === "object" && Array.isArray((slide as { elements?: unknown }).elements));
}

function resolveExportTarget(
  rootId: string | undefined,
  requestedPath: string | undefined,
  title: string,
): { baseDir: string; target: string; rootId: string | null } {
  const roots = listWorkspaceRoots().filter((root) => fs.existsSync(root.realpath));
  const root = rootId ? getWorkspaceRoot(rootId) : roots[0];
  if (rootId && (!root || !fs.existsSync(root.realpath))) {
    throw new Error("指定的工作区不存在或不可访问");
  }
  const defaultName = `${safeName(title)}.pptx`;
  if (!root) {
    // 没有工作区根时落到应用数据目录，仍然可导出但不会触碰任意宿主机路径。
    const baseDir = path.join(getApiDataDir(), "deck-exports");
    const requested = requestedPath?.trim();
    if (requested && path.isAbsolute(requested)) throw new Error("尚未选择工作区，不能写入绝对路径");
    const relative = requested || defaultName;
    if (relative.includes("..")) throw new Error("导出路径不合法");
    const target = path.resolve(baseDir, relative.toLowerCase().endsWith(".pptx") ? relative : `${relative}.pptx`);
    const rel = path.relative(baseDir, target);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("导出路径不合法");
    // 与工作区分支同样做真实路径复查：已存在的目标可能是符号链接，
    // 写进去会落到导出目录之外。
    if (fs.existsSync(target)) {
      const real = fs.realpathSync.native(target);
      const realRel = path.relative(fs.realpathSync.native(baseDir), real);
      if (realRel.startsWith("..") || path.isAbsolute(realRel)) throw new Error("导出路径指向导出目录外");
    }
    return { baseDir, target, rootId: null };
  }
  touchWorkspaceRoot(root.id);
  const baseDir = root.realpath;
  const requested = requestedPath?.trim();
  const relative = requested || path.join("deck-exports", defaultName);
  if (path.isAbsolute(relative)) throw new Error("导出路径必须是工作区内的相对路径");
  const withExt = relative.toLowerCase().endsWith(".pptx") ? relative : `${relative}.pptx`;
  const target = path.resolve(baseDir, withExt);
  const rel = path.relative(baseDir, target);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("导出路径必须位于工作区内");
  // 已存在的目标做一次真实路径校验，防止符号链接把写入带出工作区。
  if (fs.existsSync(target)) {
    const real = fs.realpathSync.native(target);
    const realRel = path.relative(baseDir, real);
    if (realRel.startsWith("..") || path.isAbsolute(realRel)) throw new Error("导出路径指向工作区外");
  }
  return { baseDir, target, rootId: root.id };
}

export function createDeckRoutes(): Hono {
  const app = new Hono();

  app.use("/api/decks/*", async (c, next) => {
    if (!requestIsLoopback(c)) {
      return errorResponse(c, 403, "LOOPBACK_ONLY", "演示文稿接口仅允许本机访问");
    }
    return await next();
  });

  app.post("/api/decks/export", async (c) => {
    let body: Record<string, unknown> | null = null;
    try {
      body = await c.req.json() as Record<string, unknown>;
    } catch {
      return errorResponse(c, 400, "DECK_INVALID", "请求体必须是 JSON");
    }
    if (!body || !validDeck(body.deck)) {
      return errorResponse(c, 400, "DECK_INVALID", "演示文稿数据格式不正确");
    }
    let serialized = "";
    try {
      serialized = JSON.stringify(body.deck);
    } catch {
      return errorResponse(c, 400, "DECK_INVALID", "演示文稿无法序列化");
    }
    if (serialized.length > MAX_DECK_JSON) {
      return errorResponse(c, 413, "DECK_TOO_LARGE", "演示文稿超过 20 MB 限制");
    }
    try {
      const candidate = body.deck.composed === true ? normalizeDeckDoc(body.deck) : null;
      if (candidate) {
        const [blocker] = deckDeliveryCheck(candidate).blockers;
        if (blocker) return errorResponse(c, 400, "DECK_PREFLIGHT", `第 ${blocker.slideIndex + 1} 页 · ${blocker.message}`);
      }
      const bytes = await exportDeckToPptx(
        candidate ?? body.deck,
        typeof body.session_id === "string" ? body.session_id : undefined,
      );
      const resolved = resolveExportTarget(
        typeof body.root_id === "string" ? body.root_id : undefined,
        typeof body.path === "string" ? body.path : undefined,
        String(body.deck.title),
      );
      fs.mkdirSync(path.dirname(resolved.target), { recursive: true });
      const temp = `${resolved.target}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(temp, bytes);
      try {
        fs.renameSync(temp, resolved.target);
      } catch (error) {
        try { fs.rmSync(temp, { force: true }) } catch { /* best effort */ }
        throw error;
      }
      return c.json({
        ok: true,
        path: resolved.target,
        filename: path.basename(resolved.target),
        bytes: bytes.length,
        slides: Array.isArray(body.deck.slides) ? body.deck.slides.length : 0,
        rootId: resolved.rootId,
      });
    } catch (error) {
      return errorResponse(c, 500, "DECK_EXPORT_FAILED", error instanceof Error ? error.message : String(error));
    }
  });

  app.post("/api/decks/import", async (c) => {
    const declared = Number(c.req.header("content-length") ?? 0);
    if (Number.isFinite(declared) && declared > MAX_PPTX_BYTES) {
      return errorResponse(c, 413, "DECK_TOO_LARGE", "PPTX 超过 20 MB 限制");
    }
    try {
      let buffer: ArrayBuffer;
      const contentType = c.req.header("content-type") ?? "";
      if (contentType.includes("multipart/form-data")) {
        const form = await c.req.formData();
        const file = form.get("file");
        if (!file || typeof file !== "object" || typeof (file as { arrayBuffer?: unknown }).arrayBuffer !== "function") {
          return errorResponse(c, 400, "DECK_INVALID", "缺少要导入的 PPTX 文件");
        }
        buffer = await (file as Blob).arrayBuffer();
      } else {
        buffer = await c.req.arrayBuffer();
      }
      if (buffer.byteLength === 0) return errorResponse(c, 400, "DECK_INVALID", "PPTX 文件为空");
      if (buffer.byteLength > MAX_PPTX_BYTES) return errorResponse(c, 413, "DECK_TOO_LARGE", "PPTX 超过 20 MB 限制");
      const name = c.req.query("name") || "导入的演示";
      const imported = importPptxToDeck(new Uint8Array(buffer), name.slice(0, 160));
      return c.json({
        ok: true,
        deck: imported.deck,
        warnings: imported.warnings,
        stats: imported.stats,
      });
    } catch (error) {
      return errorResponse(c, 400, "DECK_IMPORT_FAILED", error instanceof Error ? error.message : String(error));
    }
  });

  return app;
}
