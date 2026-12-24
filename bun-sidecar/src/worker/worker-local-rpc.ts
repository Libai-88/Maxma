import { handlePiCreateSession, type PiSessionRecord } from "../kernel/bridge-pi";
import type { PiBridgeDeps } from "../kernel/bridge/shared";
import type { PiPendingPlan } from "../kernel/plan";
import { resolvePiModel, registerMaxmaModelCatalog, applyRequestedThinking, type MaxmaModelCatalogEntry } from "../kernel/model";
import { maxmaProjectRoot } from "../kernel/project-paths";
import { findPersistedSessionAcross } from "../kernel/session-catalog";
import { deckCommandBroker } from "../tools/deck-broker";
import { canvasCommandBroker } from "../tools/canvas-broker";
import { runDeckCommand } from "../tools/deck";
import { runCanvasCommand } from "../tools/canvas";
import type { DeckCommandAction } from "../tools/deck-broker";
import { startSessionStateMirror } from "./state-snapshot";

export interface WorkerSessionConfig {
  sessionId: string;
  cwd?: string;
  createParams?: Record<string, unknown>;
}

let workerConfig: WorkerSessionConfig | null = null;
const inFlightLoads = new Map<string, Promise<{ ok: boolean; error?: string }>>();
const mirrorStops = new Map<string, () => void>();

export function configureWorkerSession(config: WorkerSessionConfig): void {
  workerConfig = { ...config };
}

export function getWorkerSessionConfig(): WorkerSessionConfig | null {
  return workerConfig ? { ...workerConfig } : null;
}

export function ensureWorkerMirror(deps: Pick<PiBridgeDeps, "io">, sessionId: string, record: PiSessionRecord): void {
  const existing = mirrorStops.get(sessionId);
  if (existing) {
    existing();
    mirrorStops.delete(sessionId);
  }
  mirrorStops.set(sessionId, startSessionStateMirror(deps.io, sessionId, record));
}

export function stopWorkerMirrors(): void {
  for (const stop of mirrorStops.values()) {
    try { stop(); } catch { /* ignore */ }
  }
  mirrorStops.clear();
}

function createParamsForLoad(sessionId: string, cwd?: string): Record<string, unknown> {
  const base = { ...(workerConfig?.createParams ?? {}) };
  for (const key of ["session_id", "resume_session_id", "cwd"]) delete base[key];
  return {
    ...base,
    ...(cwd ? { cwd } : {}),
    ...(Array.isArray(workerConfig?.createParams?.model_catalog)
      ? { model_catalog: workerConfig?.createParams?.model_catalog } : {}),
  };
}

/** Worker 内按需从磁盘 JSONL 恢复（或按原参数重建）绑定会话，不依赖后端内存会话表。 */
export function ensureScopedWorkerSession(
  deps: { io: PiBridgeDeps["io"]; sessions: Map<string, PiSessionRecord>; pendingPlans: Map<string, PiPendingPlan> },
  sessionId: string,
  cwdHint?: string,
  allowCreate = false,
): Promise<{ ok: boolean; error?: string }> {
  if (deps.sessions.has(sessionId)) {
    ensureWorkerMirror(deps, sessionId, deps.sessions.get(sessionId)!);
    return Promise.resolve({ ok: true });
  }
  const running = inFlightLoads.get(sessionId);
  if (running) return running;

  const task = (async (): Promise<{ ok: boolean; error?: string }> => {
    const cwd = cwdHint ?? workerConfig?.cwd ?? process.env.MAXMA_WORKER_CWD;
    const roots = [...new Set([cwd, maxmaProjectRoot(), process.cwd()].filter((r): r is string => Boolean(r)))];
    const persisted = findPersistedSessionAcross(sessionId, roots);
    if (!persisted && !allowCreate) return { ok: false, error: `会话不存在：${sessionId}` };
    const baseParams = createParamsForLoad(sessionId, cwd);
    if (persisted && cwd) delete baseParams.cwd;
    const params: Record<string, unknown> = persisted
      ? { ...baseParams, cwd: persisted.root, session_id: sessionId, resume_session_id: sessionId }
      : { ...baseParams, session_id: sessionId };

    const loaded = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      let settled = false;
      const finish = (result: { ok: boolean; error?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => finish({ ok: false, error: `Worker 会话恢复超时：${sessionId}` }), 30_000);
      const io = {
        send: (id: number | null, result: unknown) => { deps.io.send(id, result); finish({ ok: true }); },
        sendError: (id: number | null, message: string) => { deps.io.sendError(id, message); finish({ ok: false, error: message }); },
        sendEvent: deps.io.sendEvent,
      };
      void handlePiCreateSession(
        { io, sessions: deps.sessions, pendingPlans: deps.pendingPlans },
        params,
        null,
      ).catch((err) => finish({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    });
    if (deps.sessions.has(sessionId)) {
      const record = deps.sessions.get(sessionId)!;
      record.io = deps.io;
      ensureWorkerMirror(deps, sessionId, record);
      return { ok: true };
    }
    return { ok: false, error: loaded.error ?? `Session not found: ${sessionId}` };
  })().finally(() => { inFlightLoads.delete(sessionId); });

  inFlightLoads.set(sessionId, task);
  return task;
}

/** Worker 专属本地 RPC（不进入引擎 PI_RPC_METHODS，不影响 sidecar 方法契约表）。 */
export async function handleWorkerLocalRpc(
  deps: { io: PiBridgeDeps["io"]; sessions: Map<string, PiSessionRecord>; pendingPlans: Map<string, PiPendingPlan> },
  method: string,
  params: Record<string, unknown>,
  id: number | null,
): Promise<boolean> {
  const scopedSid = workerConfig?.sessionId;
  if (method === "worker_configure") {
    if (typeof params.session_id === "string" && params.session_id.trim()) {
      configureWorkerSession({
        sessionId: params.session_id.trim(),
        ...(typeof params.cwd === "string" ? { cwd: params.cwd } : {}),
        ...(params.createParams && typeof params.createParams === "object" ? { createParams: params.createParams as Record<string, unknown> } : {}),
      });
    }
    deps.io.send(id, { ok: true });
    return true;
  }
  if (!scopedSid) return false;

  if (method === "worker_ensure_session") {
    const ensured = await ensureScopedWorkerSession(deps, scopedSid, typeof params.cwd === "string" ? params.cwd : undefined, true);
    if (ensured.ok) deps.io.send(id, { ok: true });
    else deps.io.sendError(id, ensured.error ?? `Session not found: ${scopedSid}`);
    return true;
  }

  if (method === "worker_surface_command") {
    const ensured = await ensureScopedWorkerSession(deps, scopedSid, undefined, true);
    const record = deps.sessions.get(scopedSid);
    if (!ensured.ok || !record) {
      deps.io.sendError(id, ensured.error ?? `Session not found: ${scopedSid}`);
      return true;
    }
    const surface = params.surface === "canvas" ? "canvas" : "deck";
    const action = String(params.action ?? "");
    const args = params.args && typeof params.args === "object" ? params.args as Record<string, unknown> : {};
    const timeoutMs = typeof params.timeoutMs === "number" ? params.timeoutMs : undefined;
    const ctx = { sessionId: scopedSid, cwd: record.cwd, sendEvent: deps.io.sendEvent };
    try {
      const result = surface === "deck"
        ? await runDeckCommand(ctx, action as DeckCommandAction, args, timeoutMs)
        : await runCanvasCommand(ctx, action as "read" | "apply" | "export", args, timeoutMs);
      deps.io.send(id, result);
    } catch (err) {
      deps.io.sendError(id, err instanceof Error ? err.message : String(err));
    }
    return true;
  }

  if (method === "worker_deck_result" || method === "worker_canvas_result") {
    const payload = params.payload ?? params;
    const resolved = method === "worker_deck_result"
      ? deckCommandBroker.resolve(scopedSid, payload)
      : canvasCommandBroker.resolve(scopedSid, payload);
    deps.io.send(id, { ok: true, resolved });
    return true;
  }

  if (method === "worker_apply_model") {
    const ensured = await ensureScopedWorkerSession(deps, scopedSid, undefined, true);
    const record = deps.sessions.get(scopedSid);
    if (!ensured.ok || !record) {
      deps.io.sendError(id, ensured.error ?? `Session not found: ${scopedSid}`);
      return true;
    }
    try {
      const modelName = typeof params.model_name === "string" ? params.model_name.trim() : "";
      const providerId = typeof params.provider_id === "string" ? params.provider_id.trim() : "";
      if (!modelName || !providerId) throw new Error("provider_id 与 model_name 必须同时提供");
      const catalog = Array.isArray(params.model_catalog)
        ? params.model_catalog as MaxmaModelCatalogEntry[]
        : Array.isArray(workerConfig?.createParams?.model_catalog)
          ? workerConfig!.createParams!.model_catalog as MaxmaModelCatalogEntry[] : undefined;
      await registerMaxmaModelCatalog(record.session.modelRuntime, catalog);
      let resolved = await resolvePiModel({
        model: modelName,
        provider: providerId,
        ...(typeof params.base_url === "string" ? { baseUrl: params.base_url } : {}),
        ...(typeof params.api_key === "string" ? { apiKey: params.api_key } : {}),
        ...(typeof params.provider_type === "string" ? { providerType: params.provider_type } : {}),
        ...(params.context_window !== undefined ? { contextWindow: Number(params.context_window) || undefined } : {}),
        ...(typeof params.reasoning === "boolean" ? { reasoning: params.reasoning } : {}),
        ...(typeof params.supports_vision === "boolean" ? { supportsVision: params.supports_vision } : {}),
      }, record.session.modelRuntime);
      if (typeof params.thinking_level === "string" && params.thinking_level) {
        resolved = { ...resolved, model: applyRequestedThinking(resolved.model, params.thinking_level) };
      }
      await record.session.setModel(resolved.model);
      record.modelPriceStatus = resolved.priceStatus;
      record.modelCacheStatus = resolved.cacheStatus;
      deps.io.send(id, { ok: true, model: resolved.model.id });
    } catch (err) {
      deps.io.sendError(id, err instanceof Error ? err.message : String(err));
    }
    return true;
  }

  return false;
}
