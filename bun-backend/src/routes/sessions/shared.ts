/**
 * routes/sessions/shared.ts — 会话路由的共享类型、常量与 RPC 辅助（R13 体量拆分）。
 *
 * 原 sessions.ts 的 34-155 行搬来这里：建档时间、首条用户消息标题、
 * 权限档位视图、`callRpc`（kernel io 回调 → Promise）。
 */

import {
  handlePiCreateSession,
  handlePiSessionRpc,
  type PiBridgeIo,
  type PiSessionRecord,
  type PiPendingPlan,
} from "../../../../bun-sidecar/src/kernel/bridge-pi";
import { handleImportSessionRpc } from "../../../../bun-sidecar/src/kernel/bridge/context-export";
import type { MaxmaPermissionMode } from "../../../../bun-sidecar/src/kernel/types";
import { MAXMA_PERMISSION_MODES } from "../../../../bun-sidecar/src/kernel/pi-contract";
import { handleDeletePersistedSession, handleListPersistedSessions } from "../../../../bun-sidecar/src/kernel/session-catalog-rpc";
import {
  knownAgentWorkspaceRoots,
  locatePersistedSession,
  withAgentWorkspaceDefaults,
} from "../../services/agent-workspace";
import { ensureLiveSession } from "../../services/session-rehydrate";
import type { SessionRuntimeRegistry } from "../../services/session-runtime";
import { sessionWorkerMode } from "../../services/session-worker-runner";

/** Bun 后端的会话注册表（kernel 桥经 deps 注入）。 */
export interface SessionHub {
  io: PiBridgeIo;
  sessions: Map<string, PiSessionRecord>;
  pendingPlans: Map<string, PiPendingPlan>;
  runtimeRegistry?: SessionRuntimeRegistry;
  /** 进程模式注入：会话 RPC 经 SessionWorkerRunner 路由到对应 Worker 子进程。 */
  externalCallRpc?: (method: string, params: Record<string, unknown>) => Promise<{ ok: boolean; result?: unknown; error?: string }>;
  externalEnsureSession?: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
}

export interface SessionsDeps {
  hub: SessionHub;
  onSessionDeleted?: (sessionId: string) => void;
  /** 审计记录回调（对齐 Python _audit_record，写入共享 audit_log.json）。 */
  audit?: (type: string, target: string, targetId: string, detail: string) => void;
  version: string;
}

export const ROLE_MAP: Record<string, string> = { user: "human", assistant: "ai", toolResult: "tool" };

/** `callRpc` 的返回形状（单请求作用域的成功/失败二选一）。 */
export type RpcResult<T> = { ok: true; result: T } | { ok: false; error: string };

/** `create_session` 的真实返回载荷（新会话与恢复会话共用）。 */
export interface CreateSessionRpcResult {
  session_id: string;
  resumed?: boolean;
  diagnostics?: Array<{ type: "info" | "warning" | "error"; message: string }>;
  model_fallback?: string | null;
}

/** 会话真实创建时间来自 JSONL header；内存会话没有该字段时回退 now。 */
export function sessionCreatedAt(sid: string): string {
  return locatePersistedSession(sid)?.info.created_at ?? new Date().toISOString();
}

/**
 * 会话标题的兜底：第一条用户消息的纯文本（≤60 字）。
 *
 * 为什么后端自己算：前端 header 只有 session_id，用户在没命名的会话里看到
 * 「会话 e941c2cb」——一串 id 既不像成品，也没法在两个会话之间分辨。
 * 首条用户消息是最天然的标题，且不需要让前端为了标题把整段历史拉下来。
 */
export function firstUserText(messages: ReadonlyArray<Record<string, unknown>> | undefined): string {
  for (const m of messages ?? []) {
    const role = String(m.role ?? "");
    if (role !== "user" && role !== "human") continue;
    const content = m.content;
    const text = typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
          .map((part) => (part && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
          .join("")
        : "";
    const clean = text.replace(/\s+/g, " ").trim();
    if (clean) return clean.slice(0, 60);
  }
  return "";
}

/**
 * GET/PUT 共用的响应形状。字段名即前后端契约：`available_permission_modes`
 * 非空 = 该会话可用权限模式，前端据此决定控件是否可交互、并逐项渲染选项。
 * 没有 feature flag——四档在 kernel 里恒生效（见 dev_docs/permission-modes.md）。
 *
 * 档位清单**不在这里声明**：单源是 `bun-sidecar/src/kernel/pi-contract.ts` 的
 * `MAXMA_PERMISSION_MODES`，本路由运行时 import 它（先例：
 * `routes/capabilities.ts:29` 同样跨 workspace 取 kernel 常量）。
 */
export function permissionModeView(sessionId: string, mode: MaxmaPermissionMode): {
  session_id: string;
  permission_mode: MaxmaPermissionMode;
  available_permission_modes: MaxmaPermissionMode[];
} {
  return {
    session_id: sessionId,
    permission_mode: mode,
    // 展开一份：清单本身是模块级 readonly 常量，不许把它的可变副本交给调用方。
    available_permission_modes: [...MAXMA_PERMISSION_MODES] as MaxmaPermissionMode[],
  };
}

/** RPC 调用 helper：kernel 的 io 回调 → Promise 结果（单请求作用域）。 */
export function callRpc<T>(
  deps: SessionsDeps,
  method: string,
  params: Record<string, unknown>,
): Promise<RpcResult<T>> {
  if (sessionWorkerMode() === "process" && deps.hub.externalCallRpc) {
    return deps.hub.externalCallRpc(method, params).then((r) => r.ok
      ? { ok: true, result: r.result as T }
      : { ok: false, error: r.error ?? "RPC failed" });
  }
  return new Promise((resolve) => {
    const io: PiBridgeIo = {
      send: (id, result) => {
        if (method === "destroy_session" && sid) deps.hub.runtimeRegistry?.clear(sid);
        resolve({ ok: true, result: result as T });
      },
      sendError: (_id, message) => resolve({ ok: false, error: message }),
      sendEvent: (sessionId, event) => deps.hub.io.sendEvent(sessionId, event),
    };
    const sid = params.session_id as string | undefined;
    if (method === "list_sessions") {
      void handleListPersistedSessions({ io }, {
        ...params,
        cwds: Array.isArray(params.cwds) ? params.cwds : knownAgentWorkspaceRoots(),
      }, 0);
      return;
    }
    if (method === "delete_persisted_session") {
      handleDeletePersistedSession({ io }, {
        ...params,
        cwds: Array.isArray(params.cwds) ? params.cwds : knownAgentWorkspaceRoots(),
      }, 0);
      return;
    }
    if (method === "create_session") {
      void handlePiCreateSession({ io, sessions: deps.hub.sessions, pendingPlans: deps.hub.pendingPlans }, withAgentWorkspaceDefaults(params), 0);
      return;
    }
    if (method === "import_session") {
      void handleImportSessionRpc(io, params, 0);
      return;
    }
    if (sid) {
      void ensureLiveSession({ sessions: deps.hub.sessions as never, pendingPlans: deps.hub.pendingPlans as never }, sid).then((r) => {
        if (!r.ok) {
          resolve({ ok: false, error: r.error ?? `Session not found: ${sid}` });
          return;
        }
        void handlePiSessionRpc({ io, sessions: deps.hub.sessions, pendingPlans: deps.hub.pendingPlans }, method, sid, params, 0);
      });
      return;
    }
    resolve({ ok: false, error: `Session not found: ${sid ?? "(missing)"}` });
  });
}
