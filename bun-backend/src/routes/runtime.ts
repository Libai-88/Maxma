import { Hono, type Context } from "hono";

import type { PiSessionRecord } from "../../../bun-sidecar/src/kernel/bridge-pi";
import { normalizeSessionId } from "../../../bun-sidecar/src/kernel/session-catalog";
import { runtimeV2Mode, type SessionRuntimeRegistry } from "../services/session-runtime";
import {
  RuntimeCommandEntry,
  isRuntimeCommandInputKind,
  runtimeReceiptHttpStatus,
  type RuntimeCommandInput,
} from "../services/runtime-entry";
import type { KernelRpcResult } from "./chat-ws";
import { requestIsLoopback } from "../middleware/loopback";
import { workbenchPresenceStore } from "../services/workbench-presence";
import { getPrincipal, principalHasScope } from "../middleware/auth-principal";
import { writeRemoteAudit, type RemoteScope } from "../services/remote-auth";

export interface RuntimeRoutesDeps {
  sessions: Map<string, PiSessionRecord>;
  registry: SessionRuntimeRegistry;
  ensureLiveSession: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
  callRpc?: (method: string, params: Record<string, unknown>) => Promise<KernelRpcResult>;
  broadcast?: (sessionId: string, event: { type: string; payload?: unknown }) => void;
  emitKernelEvent?: (sessionId: string, event: { type: string; payload?: Record<string, unknown> }) => void | Promise<void>;
  seenClientMsgIds?: Map<string, string[]>;
  entry?: RuntimeCommandEntry;
}

export function createRuntimeRoutes(deps: RuntimeRoutesDeps): Hono {
  const app = new Hono();
  const disabled = { detail: "Runtime V2 已关闭（MAXMA_RUNTIME_V2=off）", error: { code: "RUNTIME_V2_DISABLED", mode: "off" } };
  const entry = deps.entry ?? (deps.callRpc
    ? new RuntimeCommandEntry({
        sessions: deps.sessions,
        seenClientMsgIds: deps.seenClientMsgIds,
        callRpc: deps.callRpc,
        broadcast: deps.broadcast ?? (() => {}),
        emitKernelEvent: deps.emitKernelEvent,
        runtimeRegistry: deps.registry,
      })
    : undefined);

  app.get("/api/runtime/:sessionId", async (c) => {
    const mode = runtimeV2Mode();
    if (mode === "off") return c.json(disabled, 503);
    const sessionId = normalizeSessionId(c.req.param("sessionId"));
    if (!sessionId) return c.json({ detail: "无效的会话 ID" }, 400);
    const ensured = await deps.ensureLiveSession(sessionId);
    if (!ensured.ok) return c.json({ detail: ensured.error ?? "会话不存在" }, 404);
    const snapshot = deps.registry.getSnapshot(sessionId);
    if (!snapshot) return c.json({ detail: "Runtime 不可用" }, 503);
    return c.json(mode === "shadow" ? { ...snapshot, runtimeMode: mode } : snapshot);
  });

  app.get("/api/runtime/:sessionId/events", async (c) => {
    const mode = runtimeV2Mode();
    if (mode === "off") return c.json(disabled, 503);
    const sessionId = normalizeSessionId(c.req.param("sessionId"));
    if (!sessionId) return c.json({ detail: "无效的会话 ID" }, 400);
    const ensured = await deps.ensureLiveSession(sessionId);
    if (!ensured.ok) return c.json({ detail: ensured.error ?? "会话不存在" }, 404);
    const rawAfter = Number(c.req.query("after") ?? 0);
    const after = Number.isFinite(rawAfter) && rawAfter >= 0 ? Math.floor(rawAfter) : 0;
    const epoch = c.req.query("epoch");
    const result = deps.registry.getEvents(sessionId, after, epoch);
    if (!result) return c.json({ detail: "Runtime 不可用" }, 503);
    return c.json({ sessionId, protocolVersion: 1, after, ...result, ...(mode === "shadow" ? { runtimeMode: mode } : {}) });
  });

  const requireScope = (c: Context, scope: RemoteScope) => {
    const principal = getPrincipal(c);
    if (principalHasScope(principal, scope)) return null;
    const subject = principal?.kind === "remote" ? principal.deviceId : "unknown";
    writeRemoteAudit("remote_scope_denied", subject, `需要 scope ${scope}`, "error");
    return c.json({ detail: `缺少权限范围：${scope}`, error: { code: "SCOPE_FORBIDDEN", message: `缺少权限范围：${scope}`, requiredScope: scope, retryable: false } }, 403);
  };

  // R17 统一会话状态：引擎 get_session_state + Runtime 快照经同一入口返回。
  app.get("/api/runtime/:sessionId/state", async (c) => {
    const denied = requireScope(c, "runtime:read");
    if (denied) return denied;
    if (runtimeV2Mode() === "off") return c.json(disabled, 503);
    const sessionId = normalizeSessionId(c.req.param("sessionId"));
    if (!sessionId) return c.json({ detail: "无效的会话 ID" }, 400);
    if (!entry) return c.json({ detail: "统一运行时入口未配置" }, 503);
    const receipt = await entry.execute({ kind: "session_state", sessionId });
    return c.json(receipt, receipt.ok ? 200 : runtimeReceiptHttpStatus(receipt.error?.code));
  });

  // R17 统一命令入口：prompt / steer / cancel / session_state / deck_command / canvas_command。
  app.post("/api/runtime/:sessionId/commands", async (c) => {
    if (!requestIsLoopback(c) && getPrincipal(c)?.kind !== "remote") {
      return c.json({ detail: "仅允许本机调用", error: { code: "LOOPBACK_ONLY" } }, 403);
    }
    if (runtimeV2Mode() === "off") return c.json(disabled, 503);
    const sessionId = normalizeSessionId(c.req.param("sessionId"));
    if (!sessionId) return c.json({ detail: "无效的会话 ID" }, 400);
    if (!entry) return c.json({ detail: "统一运行时入口未配置" }, 503);
    const rawBody = await c.req.json().catch(() => null);
    if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
      return c.json({ detail: "请求体必须是 JSON 对象", error: { code: "INVALID_INPUT", message: "请求体必须是 JSON 对象", retryable: false } }, 400);
    }
    const body = rawBody as Record<string, unknown>;
    if (!isRuntimeCommandInputKind(body.kind)) {
      return c.json({ detail: `不支持的运行时命令 kind：${String(body.kind ?? "")}`, error: { code: "INVALID_INPUT", message: "无效的运行时命令 kind", retryable: false } }, 400);
    }
    const neededScope: RemoteScope = body.kind === "session_state" ? "runtime:read" : "runtime:write";
    const denied = requireScope(c, neededScope);
    if (denied) return denied;
    // 显式挑选允许字段，sessionId 始终以路径为准，allowBusy 不开放给 HTTP 调用方。
    const input: RuntimeCommandInput = {
      kind: body.kind,
      sessionId,
      ...(typeof body.message === "string" ? { message: body.message } : {}),
      ...(body.mode === "steer" || body.mode === "follow_up" ? { mode: body.mode } : {}),
      ...(typeof body.turnId === "string" ? { turnId: body.turnId } : {}),
      ...(typeof body.clientMsgId === "string" ? { clientMsgId: body.clientMsgId } : {}),
      ...(body.options && typeof body.options === "object" && !Array.isArray(body.options) ? { options: body.options as RuntimeCommandInput["options"] } : {}),
      ...(body.surface === "deck" || body.surface === "canvas" ? { surface: body.surface } : {}),
      ...(typeof body.action === "string" ? { action: body.action } : {}),
      ...(body.args && typeof body.args === "object" && !Array.isArray(body.args) ? { args: body.args as Record<string, unknown> } : {}),
      ...(typeof body.timeoutMs === "number" ? { timeoutMs: body.timeoutMs } : {}),
      ...(typeof body.runId === "string" ? { runId: body.runId } : {}),
    };
    const receipt = await entry.execute(input);
    return c.json(receipt, receipt.ok ? 200 : runtimeReceiptHttpStatus(receipt.error?.code));
  });

  app.put("/api/runtime/:sessionId/presence", async (c) => {
    const sessionId = normalizeSessionId(c.req.param("sessionId"));
    if (!sessionId) return c.json({ detail: "无效的会话 ID" }, 400);
    const body = await c.req.json().catch(() => null);
    const presence = workbenchPresenceStore.set(sessionId, body);
    if (!presence) return c.json({ detail: "presence 必须是 JSON 对象" }, 400);
    return c.json({ ok: true, presence });
  });

  return app;
}
