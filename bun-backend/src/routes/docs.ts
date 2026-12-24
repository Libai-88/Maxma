/** 会话级演示/画布文档事实源接口。图片正文不进文档，统一保留 materialId/assetId 引用。 */
import { Hono } from "hono";
import type { Context } from "hono";

import { requestIsLoopback } from "../middleware/loopback";
import { locatePersistedSession } from "../services/agent-workspace";
import { listMaterials } from "../../../bun-sidecar/src/store/agent-store";
import {
  docStoreEnabled,
  listSessionDocumentSummaries,
  loadDeckDocument,
  loadDocument,
  saveDocument,
  type DocumentKind,
} from "../../../bun-sidecar/src/store/doc-store";
import { documentReceipt } from "../../../bun-sidecar/src/tools/tool-receipt";
import { isPluginActiveById, pluginIdForDocumentKind } from "../../../bun-sidecar/src/plugins/plugin-registry";

function docPluginDisabled(kind: DocumentKind): boolean {
  return !isPluginActiveById(pluginIdForDocumentKind(kind));
}

function errorResponse(c: Context, status: 400 | 403 | 404 | 409 | 503, code: string, message: string, details?: Record<string, unknown>) {
  return c.json({ error: { code, message, ...(details ?? {}) } }, status);
}

function kindOf(c: Context): DocumentKind | null {
  const kind = c.req.param("kind");
  return kind === "deck" || kind === "canvas" ? kind : null;
}

function sessionOf(c: Context): string {
  return (c.req.query("session_id") ?? "").trim();
}

export interface DocumentRouteOptions {
  hasLiveSession?: (sessionId: string) => boolean;
  onDocumentSaved?: (sessionId: string, kind: DocumentKind, payload: Record<string, unknown>) => void;
}

/**
 * 会话存在性判定：除了内存活会话与磁盘 pi JSONL，还认可已经写入文档库（docs）的会话。
 * 后端崩溃被 Supervisor 拉起后 hubSessions 清空，尚未落盘 JSONL 但已有演示/画布文档的会话
 * 仍能读取和编辑自己的文档；会话删除会清理 docs 行，因此已删除会话依然 404。
 */
export function sessionHasPersistedArtifacts(sessionId: string): boolean {
  try {
    return listSessionDocumentSummaries(sessionId).length > 0 || listMaterials(sessionId).length > 0;
  } catch {
    return false;
  }
}

export function createDocumentRoutes(options: DocumentRouteOptions = {}): Hono {
  const app = new Hono();
  const sessionExists = (sessionId: string) => options.hasLiveSession?.(sessionId) || locatePersistedSession(sessionId) || sessionHasPersistedArtifacts(sessionId);
  const guard = async (c: Context, next: () => Promise<void>) => {
    if (!requestIsLoopback(c)) return errorResponse(c, 403, "LOOPBACK_ONLY", "文档接口仅允许本机访问");
    if (!sessionOf(c)) return errorResponse(c, 400, "SESSION_REQUIRED", "缺少 session_id");
    if (!sessionExists(sessionOf(c))) return errorResponse(c, 404, "SESSION_NOT_FOUND", "会话不存在或已删除");
    c.header("Cache-Control", "no-store");
    await next();
  };
  app.use("/api/docs", guard);
  app.use("/api/docs/*", guard);

  app.get("/api/docs", (c) => {
    const sessionId = sessionOf(c);
    return c.json({ session_id: sessionId, documents: listSessionDocumentSummaries(sessionId) });
  });

  app.get("/api/docs/:kind", (c) => {
    if (!docStoreEnabled()) return errorResponse(c, 503, "DOC_STORE_DISABLED", "统一文档存储已关闭");
    const kind = kindOf(c);
    if (!kind) return errorResponse(c, 400, "BAD_KIND", "文档类型必须是 deck 或 canvas");
    const sessionId = sessionOf(c);
    const document = kind === "deck" ? loadDeckDocument(sessionId) : loadDocument(sessionId, kind);
    if (!document) return errorResponse(c, 404, "DOCUMENT_NOT_FOUND", "当前会话没有该文档");
    if (docPluginDisabled(kind)) {
      return c.json({ document: { ...document, availability: "disabled", pluginDisabled: true }, pluginDisabled: true });
    }
    return c.json({ document });
  });

  app.put("/api/docs/:kind", async (c) => {
    if (!docStoreEnabled()) return errorResponse(c, 503, "DOC_STORE_DISABLED", "统一文档存储已关闭");
    const sessionId = sessionOf(c);
    let body: unknown;
    try { body = await c.req.json(); } catch { return errorResponse(c, 400, "DOCUMENT_INVALID", "请求 JSON 无效"); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return errorResponse(c, 400, "DOCUMENT_INVALID", "请求内容无效");
    const input = body as Record<string, unknown>;
    const payload = input.payload;
    if (input.baseRevision !== undefined && input.baseRevision !== null
      && (typeof input.baseRevision !== "number" || !Number.isSafeInteger(input.baseRevision) || input.baseRevision < 0)) {
      return errorResponse(c, 400, "DOCUMENT_INVALID", "baseRevision 必须是非负整数或 null");
    }
    const baseRevision = input.baseRevision as number | null | undefined;
    const revision = typeof input.revision === "number" && Number.isFinite(input.revision)
      ? Math.max(0, Math.floor(input.revision))
      : undefined;
    const kind = kindOf(c);
    if (!kind) return errorResponse(c, 400, "BAD_KIND", "文档类型必须是 deck 或 canvas");
    if (docPluginDisabled(kind)) return errorResponse(c, 403, "PLUGIN_DISABLED", `${kind === "deck" ? "演示" : "画布"}插件已禁用，文档内容保持完整可读但暂停写入；重新启用插件后恢复编辑。`);
    if (!sessionExists(sessionId)) return errorResponse(c, 404, "SESSION_NOT_FOUND", "会话不存在或已删除");
    const before = kind === "deck" ? loadDeckDocument(sessionId) : baseRevision !== undefined ? loadDocument(sessionId, kind) : null;
    const rawPayload = payload as Record<string, unknown>;
    const stripMeta = (obj: Record<string, unknown>) => {
      const { updatedAt: _updatedAt, ...rest } = obj;
      return rest;
    };
    const exactRetry = before && revision === before.revision &&
      (typeof input.id !== "string" || input.id === before.id) && JSON.stringify(stripMeta(before.payload)) === JSON.stringify(stripMeta(rawPayload));
    const prevPayloadTs = before && typeof before.payload.updatedAt === "number" ? before.payload.updatedAt : before?.updatedAt ?? 0;
    const stampedUpdatedAt = Math.max(Date.now(), (before?.updatedAt ?? 0) + 1, prevPayloadTs + 1);
    const payloadToSave = exactRetry ? payload : { ...rawPayload, updatedAt: stampedUpdatedAt };
    const saved = exactRetry ? { saved: true as const, document: before, changed: false } : saveDocument({
      sessionId,
      kind,
      payload: payloadToSave,
      baseRevision,
      ...(typeof revision === "number" ? { revision } : {}),
      ...(typeof input.id === "string" ? { id: input.id } : {}),
    });
    if (!saved.saved) {
      if (saved.reason === "conflict" || saved.reason === "stale_revision") {
        const current = before ?? loadDocument(sessionId, kind);
        const currentRevision = saved.currentRevision ?? current?.revision ?? 0;
        return c.json({ ok: false,
          receipt: { ok: false, sessionId, objectId: current?.id ?? `${kind}:${sessionId}`, objectType: kind,
            revision: currentRevision, changed: false, reason: saved.reason, materialIds: [], sourceRefs: [],
            conflict: { currentRevision, reason: saved.reason } },
          error: { code: "DOCUMENT_CONFLICT", message: `文档版本冲突，当前 revision=${currentRevision}`, currentRevision, reason: saved.reason },
        }, 409);
      }
      return errorResponse(c, 400, "DOCUMENT_INVALID", "文档内容无效或超过大小上限");
    }
    const document = saved.document!;
    const payloadRecord = document.payload as Record<string, unknown>;
    const runId = typeof input.runId === "string" ? input.runId : typeof payloadRecord.runId === "string" ? payloadRecord.runId : `run_${crypto.randomUUID()}`;
    const receipt = documentReceipt(sessionId, kind, { [kind]: payloadRecord, revision: document.revision, runId }, undefined, document.id) as {
      materialIds?: string[];
      artifactManifest?: { sourceRefs?: Array<Record<string, unknown>> };
      objectSummaries?: Array<Record<string, unknown>>;
    };
    const changed = saved.changed === true;
    if (changed && (kind === "deck" || baseRevision !== undefined)) options.onDocumentSaved?.(sessionId, kind, {
      request_id: runId, runId, objectId: document.id,
      [kind === "deck" ? "deck" : "project"]: payloadRecord,
      revision: document.revision,
      ...(before ? { base_updated_at: prevPayloadTs } : {}),
    });
    return c.json({
      document,
      receipt: {
        ok: true,
        sessionId,
        objectId: document.id,
        objectType: kind,
        revision: document.revision,
        changed,
        materialIds: receipt.materialIds ?? [],
        ...receipt,
        runId,
        sourceRefs: receipt.artifactManifest?.sourceRefs ?? [],
        object: receipt.objectSummaries?.[0] ?? { id: document.id, kind, title: String(payloadRecord.title ?? payloadRecord.name ?? kind).slice(0, 240), revision: document.revision },
      },
    }, 200);
  });

  return app;
}
