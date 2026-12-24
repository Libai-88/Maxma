import { randomUUID } from "node:crypto";

import type { PiSessionRecord } from "../../../bun-sidecar/src/kernel/bridge-pi";
import { normalizeSessionId } from "../../../bun-sidecar/src/kernel/session-catalog";
import { locatePersistedSession, withAgentWorkspaceDefaults } from "./agent-workspace";
import { decryptProviderKey, findProvider, loadProviders, providerModelSupportsVision } from "../routes/providers";
import { isPluginProvider } from "../plugins/dsh";
import { modelTuning } from "./magpie";
import type { RuntimeError } from "./session-runtime";
import type { RuntimePromptOptions } from "./runtime-entry";
import {
  getSharedSessionWorkerRunner,
  sessionWorkerMode,
  type SessionWorkerRunnerLike,
  type WorkerMirrorState,
} from "./session-worker-runner";
import type { KernelRpcResult } from "../routes/chat-ws";

const PROXY_MARK = Symbol("maxma.sessionWorkerProxy");
interface ProxyMeta { workerPid: number; mirror: WorkerMirrorState; sessionId: string }
const proxyMeta = new WeakMap<object, ProxyMeta>();

export function isWorkerSessionProxy(record: unknown): boolean {
  return Boolean(record && typeof record === "object" && (record as Record<symbol, unknown>)[PROXY_MARK] === true);
}

export function workerProxyMirror(record: unknown): WorkerMirrorState | undefined {
  return record && typeof record === "object" ? proxyMeta.get(record as object)?.mirror : undefined;
}

export function workerProxyPid(record: unknown): number | undefined {
  return proxyMeta.get(record as object)?.workerPid;
}

export interface WorkerProxyBridgeDeps {
  sessions: Map<string, PiSessionRecord>;
  runner?: SessionWorkerRunnerLike;
  cwdForSession?: (sessionId: string) => string | undefined;
  onStateChanged?: (sessionId: string) => void;
}

/** 后端 `hub.sessions` 的会话句柄代理 + Worker 事件/模型/broker 桥接。 */
export class SessionWorkerProxyBridge {
  readonly runner: SessionWorkerRunnerLike;
  private readonly sessions: Map<string, PiSessionRecord>;
  private readonly deps: WorkerProxyBridgeDeps;
  private readonly createParamsCache = new Map<string, Record<string, unknown>>();

  constructor(deps: WorkerProxyBridgeDeps) {
    this.deps = deps;
    this.sessions = deps.sessions;
    this.runner = deps.runner ?? getSharedSessionWorkerRunner({
      cwdForSession: deps.cwdForSession,
      onMirror: (sid, mirror, info) => this.handleMirror(sid, mirror, info),
      onWorkerExit: (sid, info, reason) => this.handleWorkerExit(sid, info.pid, reason),
    });
    // 若共享 runner 由外部先建（无回调注入），挂接代理桥回调由 createWorkerBridge 显式组合。
  }

  private makeProxy(sessionId: string, cwd: string, workerPid: number): PiSessionRecord {
    const existing = this.sessions.get(sessionId);
    if (existing && isWorkerSessionProxy(existing) && workerProxyPid(existing) === workerPid) return existing;
    const mirror: WorkerMirrorState = (existing && proxyMeta.get(existing)?.mirror) || {};
    const proxy = {
      [PROXY_MARK]: true,
      engine: "pi" as const,
      cwd,
      io: { send: () => {}, sendError: () => {}, sendEvent: (sid: string, ev: { type: string; payload: Record<string, unknown> }) => this.deps.onStateChanged?.(sid) },
      session: {
        get isStreaming() { return Boolean(mirror.isStreaming); },
        get isBashRunning() { return Boolean(mirror.isBashRunning); },
        get isIdle() { return mirror.isIdle ?? !mirror.isStreaming; },
        get model() { return mirror.model ? { id: mirror.model, name: mirror.model } : undefined; },
        get sessionName() { return mirror.sessionName ?? ""; },
        messages: [] as unknown[],
        sessionManager: { getLeafId: () => null },
        modelRuntime: undefined,
        setModel: async () => {},
      },
      unsubscribe: () => {},
      promptQueue: Promise.resolve(),
      promptGeneration: 0,
      get currentGuard(): unknown { return mirror.currentGuard || mirror.isStreaming ? ({ done: false } as never) : null; },
      toolCallCount: 0,
      turnMetrics: {} as never,
      permissionMode: "ask" as const,
      approvalGate: {
        pendingCount: () => mirror.pendingApprovals ?? 0,
        rejectAll: () => {},
        resolveUserApproval: () => false,
      },
      planMode: false,
      goalState: {} as never,
      suppressEvents: false,
      modelRequestStartedAt: null,
      modelPriceStatus: "catalog_estimate" as const,
      modelCacheStatus: "unknown" as const,
      latestRequestTelemetry: null,
      requestFingerprintSecret: Buffer.alloc(0),
      requestFingerprintEpoch: "",
      extensionUi: { pendingCount: () => mirror.pendingExtensionUi ?? 0 },
    } as unknown as PiSessionRecord;
    proxyMeta.set(proxy, { workerPid, mirror, sessionId });
    return proxy;
  }

  installProxy(sessionId: string, cwdHint?: string): PiSessionRecord {
    const info = this.runner.listWorkers().find((item) => item.sessionId === sessionId);
    const existing = this.sessions.get(sessionId);
    const proxy = this.makeProxy(sessionId, cwdHint || (existing && isWorkerSessionProxy(existing) ? String(existing.cwd ?? "") : "") || this.cwdFor(sessionId), info?.pid ?? 0);
    const mirror = proxyMeta.get(proxy)?.mirror;
    if (mirror) Object.assign(mirror, this.runner.getMirror?.(sessionId) ?? {});
    this.sessions.set(sessionId, proxy);
    return proxy;
  }

  /** 进程退出/空闲回收只将会话标记为非 ready（保留会话表项与文档可读性），显式删除才移除。 */
  private markProxyIdle(sessionId: string, pid: number): void {
    const existing = this.sessions.get(sessionId);
    if (!isWorkerSessionProxy(existing) || workerProxyPid(existing) !== pid) return;
    const target = proxyMeta.get(existing!)!.mirror;
    target.isStreaming = false;
    target.isBashRunning = false;
    target.isIdle = true;
    target.currentGuard = false;
    target.pendingApprovals = 0;
    target.pendingExtensionUi = 0;
  }

  handleMirror(sessionId: string, mirror: WorkerMirrorState, info: { pid: number; status: string }): void {
    if (info.status === "stopped" || info.status === "failed") {
      this.markProxyIdle(sessionId, info.pid);
      return;
    }
    const existing = this.sessions.get(sessionId);
    if (!isWorkerSessionProxy(existing) || workerProxyPid(existing) !== info.pid) {
      const proxy = this.makeProxy(sessionId, this.cwdFor(sessionId), info.pid);
      Object.assign(proxyMeta.get(proxy)!.mirror, mirror);
      this.sessions.set(sessionId, proxy);
    } else {
      const target = proxyMeta.get(existing!)!.mirror;
      for (const key of Object.keys(target)) delete (target as Record<string, unknown>)[key];
      Object.assign(target, mirror);
    }
  }

  handleWorkerExit(sessionId: string, pid: number, _reason: string): void {
    this.markProxyIdle(sessionId, pid);
  }

  removeProxyIfPid(sessionId: string, pid: number): void {
    const existing = this.sessions.get(sessionId);
    if (existing && isWorkerSessionProxy(existing) && (pid <= 0 || workerProxyPid(existing) === pid)) {
      this.sessions.delete(sessionId);
    }
  }

  removeProxy(sessionId: string): void {
    const existing = this.sessions.get(sessionId);
    if (existing && isWorkerSessionProxy(existing)) this.sessions.delete(sessionId);
  }

  cwdFor(sessionId: string): string {
    return locatePersistedSession(sessionId)?.root ?? this.deps.cwdForSession?.(sessionId) ?? process.cwd();
  }

  /** 进程模式下的 ensureLiveSession 替代：确保 Worker 进程存活且在 Worker 内加载会话（崩溃后首次自动重启恢复）。 */
  async ensureSession(sessionId: string): Promise<{ ok: boolean; error?: string }> {
    const sid = normalizeSessionId(sessionId);
    if (!sid) return { ok: false, error: "无效的会话 ID" };
    const cwd = this.cwdFor(sid);
    const canRebuild = this.createParamsCache.has(sid) || Boolean(locatePersistedSession(sid));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await this.runner.ensureWorker(sid, cwd, this.createParamsCache.get(sid));
        this.installProxy(sid, cwd);
        if (canRebuild) {
          await this.runner.callRpc(sid, "worker_ensure_session", { session_id: sid, cwd }, 35_000);
          this.installProxy(sid, cwd);
        }
        const state = await this.runner.callRpc(sid, "get_session_state", { session_id: sid }, 25_000);
        if (state.ok) {
          this.applyEngineStateToMirror(sid, state.result);
          this.installProxy(sid, cwd);
          return { ok: true };
        }
        if (attempt === 0) { await this.runner.stopWorker(sid, "ensure-retry-after-fail"); continue; }
        this.removeProxy(sid);
        return { ok: false, error: state.error };
      } catch (err) {
        if (attempt === 0) { await this.runner.stopWorker(sid, "ensure-retry-after-error"); continue; }
        this.removeProxy(sid);
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    return { ok: false, error: `Session not found: ${sid}` };
  }

  private applyEngineStateToMirror(sessionId: string, result: unknown): void {
    if (!result || typeof result !== "object") return;
    const state = result as Record<string, unknown>;
    const record = this.sessions.get(sessionId);
    if (!isWorkerSessionProxy(record)) return;
    const mirror = proxyMeta.get(record!)?.mirror;
    if (!mirror) return;
    if (typeof state.is_streaming === "boolean") mirror.isStreaming = state.is_streaming;
    if (typeof state.is_bash_running === "boolean") mirror.isBashRunning = state.is_bash_running;
    if (state.model && typeof state.model === "object" && typeof (state.model as { id?: unknown }).id === "string") {
      mirror.model = (state.model as { id: string }).id;
    } else if (typeof state.model_id === "string") mirror.model = state.model_id;
  }

  /** 统一入口的进程模式 RPC 路由；返回 null 表示该全局方法回退后端本地执行。 */
  async callRpc(method: string, params: Record<string, unknown>): Promise<KernelRpcResult | null> {
    const rawSid = typeof params.session_id === "string" ? params.session_id
      : typeof params.sessionId === "string" ? params.sessionId : undefined;
    const sid = rawSid ? (normalizeSessionId(rawSid) ?? rawSid) : undefined;

    if (method === "create_session") {
      const targetSid = (typeof params.resume_session_id === "string" ? normalizeSessionId(params.resume_session_id) : undefined)
        ?? (typeof params.session_id === "string" ? normalizeSessionId(params.session_id) : undefined)
        ?? randomUUID().replace(/-/g, "");
      const createParams = withAgentWorkspaceDefaults({ ...params, session_id: targetSid });
      const cwd = typeof createParams.cwd === "string" && createParams.cwd ? createParams.cwd : this.cwdFor(targetSid);
      await this.runner.ensureWorker(targetSid, cwd, createParams);
      this.installProxy(targetSid, cwd);
      const result = await this.runner.callRpc(targetSid, "create_session", createParams, 45_000);
      if (!result.ok) {
        this.removeProxy(targetSid);
        return { ok: false, error: result.error };
      }
      this.createParamsCache.set(targetSid, createParams);
      if (this.createParamsCache.size > 256) {
        const oldest = this.createParamsCache.keys().next().value;
        if (oldest !== undefined) this.createParamsCache.delete(oldest);
      }
      const out = result.result && typeof result.result === "object" ? { ...(result.result as Record<string, unknown>), session_id: targetSid } : result.result;
      return { ok: true, result: out };
    }

    // 全局非会话 RPC 保持后端进程内处理（list/delete persisted/packages/import）
    if (method === "list_sessions" || method === "delete_persisted_session" || method === "import_session" || method.startsWith("packages_")) return null;
    if (!sid) return null;

    const cwd = typeof params.cwd === "string" && params.cwd ? params.cwd : this.cwdFor(sid);
    await this.runner.ensureWorker(sid, cwd, this.createParamsCache.get(sid)).catch(() => {});
    if (method === "get_session_state") {
      // 状态查询也确保会话在 Worker 内已恢复
      const ensured = await this.ensureSession(sid);
      if (!ensured.ok) return { ok: false, error: ensured.error ?? `Session not found: ${sid}` };
    } else {
      this.installProxy(sid, cwd);
    }
    let result = await this.runner.callRpc(sid, method, params);
    if (!result.ok && ["WORKER_EXITED", "WORKER_NOT_RUNNING", "WORKER_WRITE_FAILED"].includes(result.code ?? "")) {
      await this.runner.stopWorker(sid, "rpc-retry-after-worker-exit");
      this.installProxy(sid, cwd);
      result = await this.runner.callRpc(sid, method, params);
    }
    if (method === "destroy_session") {
      this.createParamsCache.delete(sid);
      await this.runner.stopWorker(sid, "destroy_session");
      this.removeProxy(sid);
      return result.ok ? { ok: true, result: result.result } : { ok: false, error: result.error };
    }
    if (!result.ok) {
      if (result.code === "WORKER_EXITED" || result.code === "WORKER_NOT_RUNNING" || result.code === "WORKER_RESTART_LIMIT") {
        this.removeProxy(sid);
      }
      return { ok: false, error: result.error };
    }
    this.deps.onStateChanged?.(sid);
    return { ok: true, result: result.result };
  }

  /** 在 Worker 内把 provider_id/model_name 应用到真实会话模型。 */
  async applyPromptModel(record: PiSessionRecord, options: RuntimePromptOptions, thinkingLevel?: string): Promise<{ ok: true } | { ok: false; error: RuntimeError }> {
    const sid = this.sessionIdOfProxy(record);
    if (!sid) return { ok: false, error: { code: "SESSION_NOT_FOUND", message: "会话代理缺少 sessionId", retryable: false } };
    const providerId = options.provider_id?.trim() ?? "";
    const modelName = options.model_name?.trim() ?? "";
    const provider = findProvider(loadProviders(), providerId);
    const pluginProvided = !provider && isPluginProvider(providerId);
    if ((!provider && !pluginProvided) || (provider && provider.enabled === false)) {
      return { ok: false, error: { code: "MODEL_CONFIG_ERROR", message: `所选提供商不可用：${providerId}`, retryable: false } };
    }
    try {
      const tuning = provider ? modelTuning(provider, modelName) : { contextWindow: undefined, reasoning: undefined };
      const apiKey = provider && typeof provider.api_key === "string" ? decryptProviderKey(provider.api_key) : undefined;
      const res = await this.runner.callRpc(sid, "worker_apply_model", {
        session_id: sid,
        provider_id: providerId,
        model_name: modelName,
        ...(provider && typeof provider.base_url === "string" ? { base_url: provider.base_url } : {}),
        ...(apiKey ? { api_key: apiKey } : {}),
        ...(provider && typeof provider.provider_type === "string" ? { provider_type: provider.provider_type } : {}),
        ...(tuning.contextWindow !== undefined ? { context_window: tuning.contextWindow } : {}),
        ...(tuning.reasoning !== undefined ? { reasoning: tuning.reasoning } : {}),
        ...(provider ? { supports_vision: providerModelSupportsVision(provider, modelName) } : {}),
        ...(thinkingLevel ? { thinking_level: thinkingLevel } : {}),
      }, 30_000);
      if (!res.ok) return { ok: false, error: { code: "MODEL_CONFIG_ERROR", message: res.error, retryable: false } };
      const proxy = this.sessions.get(sid);
      const mirror = proxy && isWorkerSessionProxy(proxy) ? proxyMeta.get(proxy)?.mirror : undefined;
      if (mirror) mirror.model = modelName;
      return { ok: true };
    } catch (err) {
      return { ok: false, error: { code: "MODEL_CONFIG_ERROR", message: err instanceof Error ? err.message : String(err), retryable: false } };
    }
  }

  private sessionIdOfProxy(record: PiSessionRecord): string | undefined {
    return proxyMeta.get(record)?.sessionId;
  }
}

export function isProcessWorkerMode(): boolean {
  return sessionWorkerMode() === "process";
}

// ── 全局 broker / 模型钩子（供 client-messages / runtime-entry 无环引用）──
let activeBridge: SessionWorkerProxyBridge | null = null;
export function setActiveWorkerProxyBridge(bridge: SessionWorkerProxyBridge | null): void { activeBridge = bridge; }
export function getActiveWorkerProxyBridge(): SessionWorkerProxyBridge | null { return activeBridge; }

/** WS deck_agent_result / canvas_agent_result 路由回对应会话 Worker；返回 true 表示已接管。 */
export function forwardBrokerResultToWorker(sessionId: string, surface: "deck" | "canvas", payload: unknown): boolean {
  if (sessionWorkerMode() !== "process" || !activeBridge) return false;
  const runner = activeBridge.runner;
  const hasWorker = runner.listWorkers().some((item) => item.sessionId === sessionId && item.status !== "failed" && item.status !== "stopped");
  if (!hasWorker) return false;
  void runner.callRpc(sessionId, surface === "deck" ? "worker_deck_result" : "worker_canvas_result", {
    session_id: sessionId,
    payload: payload && typeof payload === "object" ? payload : {},
  }).catch(() => {});
  return true;
}

/** 供 RuntimeCommandEntry 在 record 为 Worker 代理句柄时应用模型（避免后端 proxy session 空跑 setModel）。 */
export async function applyWorkerProxyPromptModel(
  record: PiSessionRecord,
  options: RuntimePromptOptions,
  thinkingLevel?: string,
): Promise<{ ok: true } | { ok: false; error: RuntimeError }> {
  if (activeBridge) return activeBridge.applyPromptModel(record, options, thinkingLevel);
  return { ok: false, error: { code: "MODEL_CONFIG_ERROR", message: "Worker 代理桥未初始化", retryable: true } };
}
