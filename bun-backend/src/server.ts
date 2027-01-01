/**
 * server.ts — Bun 后端入口（阶段二 2.0 脚手架）。
 *
 * 职责：Hono 装配（请求日志 → 限流 → 鉴权 → 路由）+ 前端静态托管
 * （WEB-HOST-001 平移）+ WebSocket 升级钩子（业务在阶段 2.3 接入）。
 *
 * 灰度原则：默认端口 8001，与 Python 后端（8000）并存；前端经
 * MAXMA_API_BASE 指向任一后端，任何时刻可秒回 Python。
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { Hono } from "hono";
import { cors } from "hono/cors";

import { mountAppRoutes } from "./app-routes";
import { startEvidenceWatch, stopEvidenceWatch } from "./services/evidence";
import { dataDir } from "./app-paths";
import { appVersion } from "./app-version";
import { serveFrontend } from "./http-static";

export { serveFrontend };
import { agentDirDiagnostics } from "../../bun-sidecar/src/kernel/engine-info";
import { buildCorsOrigins } from "./cors-config";
import { loadOrCreateToken } from "./auth";
import { createPrincipalAuthMiddleware, resolveWsUpgradePrincipal } from "./middleware/auth-principal";
import {
  handlePiCreateSession,
  handlePiPackagesRpc,
  handlePiSessionRpc,
  type PiSessionRecord,
  type PiPendingPlan,
} from "../../bun-sidecar/src/kernel/bridge-pi";
import { createRateLimitMiddleware } from "./middleware/rate-limit";
import { requestLogMiddleware } from "./middleware/request-log";
import { withAgentWorkspaceDefaults } from "./services/agent-workspace";
import { ensureLiveSession } from "./services/session-rehydrate";
import { knownAgentWorkspaceRoots, locatePersistedSession } from "./services/agent-workspace";
import { handleImportSessionRpc } from "../../bun-sidecar/src/kernel/bridge/context-export";
import { handleDeletePersistedSession, handleListPersistedSessions } from "../../bun-sidecar/src/kernel/session-catalog-rpc";
import { migratePlaintextKeysToEncrypted } from "./routes/providers";
import { listMarketEntriesForAutoUpdate, updateExtensionSilently } from "./routes/extension-market";
import { scheduleAutoUpdate } from "./services/extension-auto-update";
import { currentPluginHttpHandlers, ensurePluginBridgeInstalled, disposeDshPluginHost } from "./plugins/dsh";
import { createPluginHttpBridge } from "./plugins/dsh/http-bridge";
import { CoworkStore } from "./services/cowork-store";
import { CoworkOrchestrator } from "./services/cowork-orchestrator";
import { CoworkScheduler } from "./services/cowork-scheduler";
import { ConnectorRegistry } from "./services/connector-registry";
import { startBackgroundSync, stopBackgroundSync } from "./services/opencode-zen";
import { startKiloBackgroundSync, stopKiloBackgroundSync } from "./services/kilo-free";
import { registerMagpieRoutes, startMagpieBootstrap } from "./services/magpie";
import { closeSharedConnections, initializeDatabase } from "./db/core";
import { flushLogSink, flushLogSinkSync } from "../../bun-shared/log-sink";
import { getMetrics } from "./metrics";
import { getErrorCollector } from "./error-collector";
import { startLlmUsageRetentionTask } from "./llm-usage-ledger";
import { getApiDataDir } from "./app-paths";
import { record as recordActivity, startActivityRetentionTask } from "./activity-hub";
import { SessionRuntimeRegistry } from "./services/session-runtime";
import {
  SessionWorkerRunner,
  getExistingSessionWorkerRunner,
  sessionWorkerMode,
  setSharedSessionWorkerRunner,
} from "./services/session-worker-runner";
import { SessionWorkerProxyBridge, setActiveWorkerProxyBridge } from "./services/session-worker-proxy";
import { appendAuditRecord } from "./routes/audit-log";
import { send as rpcSend, sendError as rpcSendError, sendEvent as rpcSendEvent } from "./rpc";
import type { ServerWebSocket } from "bun";
import {
  handleChatMessage,
  notifySessionDeleted,
  onKernelEvent,
  registerChatConnection,
  unregisterChatConnection,
  startTurnWatchdog,
  stopTurnWatchdog,
  type ChatWsHub,
  type KernelRpcResult,
  type WsData,
} from "./routes/chat-ws";

// 2.5d 默认切换：bun-backend 接管 8000（Python 默认端口）。灰度回退：
// MAXMA_BUN_PORT=8001 + 前端 MAXMA_API_BASE 指回 Python。
const PORT = Number(process.env.MAXMA_BUN_PORT ?? 8000);

/** 会话注册表与在途计划（供 sessions REST 门面与 WS 层共用）。 */
const hubSessions = new Map<string, PiSessionRecord>();
const hubPlans = new Map<string, PiPendingPlan>();
/** WS 连接注册表与幂等 id（chat WS 层）。 */
const wsConnections = new Map<string, Set<ServerWebSocket<WsData>>>();
const seenClientMsgIds = new Map<string, string[]>();
const runtimeRegistry = new SessionRuntimeRegistry(hubSessions);

/**
 * kernel 事件 → WS 广播原始出口（无连接时保留 stdout 便于诊断）。
 *
 * 事件类型与 `ChatWsHub.broadcast` 的声明保持一致（`payload?: unknown`）：
 * 这里只做 JSON 序列化，不解释 payload 形状，所以不该比接口更窄——
 * 之前写成 `payload: Record<string, unknown>` 反而是实现方擅自收窄契约，
 * 导致赋值处 tsc 报不兼容（TS2322），而那本应是接口说了算。
 */
/** STABILITY-005：慢消费者背压记账。Bun `ws.send` 返回 0=消息被丢弃、
 * -1=背压入队、>0=已发字节。丢帧对 token 流意味着前端假死（done 没了
 * 就永远转圈）——主动断开(1013)让前端重连拿干净状态，比静默丢帧诚实。
 * 连续背压达到上限同样断开，防 uWS 侧缓冲无界堆积。 */
const WS_BACKPRESSURE_LIMIT = 32;
const wsBackpressure = new WeakMap<ServerWebSocket<WsData>, number>();

/**
 * WS-SILENT-LOSS-001：把"因为慢消费者被断开"记进诊断库。
 *
 * 这条断线的后果不是丢一帧，而是该会话后续的 token / done / error 全部到不了前端，
 * 界面会一直停在流式。此前只有 console.warn，事后无法回溯"哪次卡死是 1013 造成的"。
 */
function recordWsDrop(sessionId: string, kind: "dropped" | "backpressure", frames: number): void {
  try {
    getErrorCollector().addError(
      "WARN",
      "ws",
      `WS 因${kind === "dropped" ? "发送失败丢帧" : "背压超限"}关闭（1013），该会话后续事件将无法到达前端`,
      { session_id: sessionId, frames },
    );
  } catch {
    /* 诊断器自身故障时不影响关闭流程 */
  }
}

function handleSendStatus(sessionId: string, ws: ServerWebSocket<WsData>, status: number): void {
  if (status > 0) {
    wsBackpressure.delete(ws);
    return;
  }
  if (status === 0) {
    console.warn(`[ws] message dropped for slow consumer ${sessionId.slice(0, 8)} → closing(1013)`);
    // WS-SILENT-LOSS-001：断线后这一帧之后就再也不会有 done，前端会一直转圈。
    // 只写 console 的话事后查不到，落一条诊断记录。
    recordWsDrop(sessionId, "dropped", 0);
    try {
      ws.close(1013, "slow consumer");
    } catch { /* 已断开 */ }
    return;
  }
  const count = (wsBackpressure.get(ws) ?? 0) + 1;
  wsBackpressure.set(ws, count);
  if (count >= WS_BACKPRESSURE_LIMIT) {
    console.warn(
      `[ws] backpressure ${count} frames for ${sessionId.slice(0, 8)} → closing(1013)`,
    );
    recordWsDrop(sessionId, "backpressure", count);
    try {
      ws.close(1013, "slow consumer");
    } catch { /* 已断开 */ }
  }
}

function broadcastEvent(sessionId: string, event: { type: string; payload?: unknown }): void {
  const runtimeEvent = runtimeRegistry.recordEvent(sessionId, event);
  const conns = wsConnections.get(sessionId);
  if (conns && conns.size > 0) {
    const data = JSON.stringify({
      ...event,
      runtime: runtimeEvent
        ? { eventEpoch: runtimeEvent.eventEpoch, seq: runtimeEvent.seq }
        : undefined,
    });
    for (const ws of conns) {
      try {
        handleSendStatus(sessionId, ws, ws.send(data));
      } catch (err) {
        console.warn(`[ws] broadcast failed for ${sessionId.slice(0, 8)}: ${String(err)}`);
      }
    }
  } else {
    // WS-NO-SUBSCRIBER-001：没有前端连接时这条事件只走 RPC 出口，页面收不到。
    // 之前完全静默——实测就出现过"模型换了、界面毫无提示"，事后无从判断
    // 是没发、没连、还是没渲染。这里按类型记一条低噪诊断。
    recordNoSubscriber(sessionId, event.type);
    rpcSendEvent(sessionId, event);
  }
}

/** WS 无订阅者时的事件去向记录（同一会话同一类型 60s 内只记一次，避免刷爆诊断库）。 */
const noSubscriberLogged = new Map<string, number>();
function recordNoSubscriber(sessionId: string, type: string): void {
  const key = `${sessionId}\0${type}`;
  const now = Date.now();
  const last = noSubscriberLogged.get(key) ?? 0;
  if (now - last < 60_000) return;
  noSubscriberLogged.set(key, now);
  try {
    getErrorCollector().addError(
      "WARN",
      "ws",
      `事件 ${type} 广播时该会话没有前端连接，页面不会收到`,
      { session_id: sessionId, event_type: type },
    );
  } catch {
    /* 诊断器故障不影响事件分发 */
  }
}

/** kernel 事件 → 回合富化层（2.3b：turn_id/截断/artifact/memory/deferred/埋点）。 */
function kernelEventSink(sessionId: string, event: { type: string; payload: Record<string, unknown> }): void {
  if (event.type === "session_replaced") {
    const previous = event.payload.previous_session_id;
    if (typeof previous === "string") runtimeRegistry.clear(previous);
  }
  onKernelEvent(chatHub, sessionId, event);
}

let workerBridgeRuntime: { runner: SessionWorkerRunner; bridge: SessionWorkerProxyBridge } | null = null;
let lastAuditedWorkerMode: string | null = null;

function auditWorkerModeIfChanged(): void {
  const mode = sessionWorkerMode();
  if (lastAuditedWorkerMode === mode) return;
  lastAuditedWorkerMode = mode;
  try {
    const now = new Date();
    const iso = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString();
    appendAuditRecord({
      timestamp: iso.replace("Z", "") + "+00:00",
      epoch: Math.floor(Date.now() / 1000),
      type: "session",
      target: "session-worker-mode",
      target_id: mode,
      detail: `会话执行传输模式：${mode}${mode === "process" ? "（会话级独立 Worker 子进程）" : "（后端进程内）"}`,
      status: "ok",
    });
  } catch { /* 审计写入失败不阻断会话调用 */ }
}

function getWorkerBridgeRuntime(): { runner: SessionWorkerRunner; bridge: SessionWorkerProxyBridge } {
  if (workerBridgeRuntime) return workerBridgeRuntime;
  const bridgeRef: { current?: SessionWorkerProxyBridge } = {};
  const runner = getExistingSessionWorkerRunner() ?? new SessionWorkerRunner({
    cwdForSession: (sid) => locatePersistedSession(sid)?.root,
    onKernelEvent: (sid, ev) => kernelEventSink(sid, ev),
    onMirror: (sid, mirror, info) => bridgeRef.current?.handleMirror(sid, mirror, info),
    onWorkerExit: (sid, info, reason) => bridgeRef.current?.handleWorkerExit(sid, info.pid, reason),
  });
  setSharedSessionWorkerRunner(runner);
  const bridge = new SessionWorkerProxyBridge({
    sessions: hubSessions,
    runner,
    onStateChanged: (sid) => runtimeRegistry.touch(sid, true),
  });
  bridgeRef.current = bridge;
  setActiveWorkerProxyBridge(bridge);
  workerBridgeRuntime = { runner, bridge };
  return workerBridgeRuntime;
}

/** 单请求作用域 RPC 调用：inprocess 直连 kernel；process 模式经 SessionWorkerRunner 走子进程。 */
function callKernelRpc(
  method: string,
  params: Record<string, unknown>,
): Promise<KernelRpcResult> {
  auditWorkerModeIfChanged();
  return new Promise((resolve) => {
    const sid = (params.session_id as string | undefined) ?? (params.sessionId as string | undefined);
    if (sessionWorkerMode() === "process") {
      void getWorkerBridgeRuntime().bridge.callRpc(method, params).then(async (routed) => {
        if (!routed) {
          if (method === "delete_persisted_session" && sid) {
            await getWorkerBridgeRuntime().runner.stopWorker(sid, "delete-persisted");
            getWorkerBridgeRuntime().bridge.removeProxy(sid);
          }
          resolve(await runInProcessRpc(method, params));
          return;
        }
        if (routed.ok && sid) runtimeRegistry.touch(sid, true);
        if (method === "destroy_session" && sid) runtimeRegistry.clear(sid);
        resolve(routed);
      }).catch((err) => resolve({ ok: false, error: String(err) }));
      return;
    }
    void runInProcessRpc(method, params).then(resolve);
  });
}

function runInProcessRpc(
  method: string,
  params: Record<string, unknown>,
): Promise<KernelRpcResult> {
  return new Promise((resolve) => {
    const sid = params.session_id as string | undefined;
    const io = {
      send: (_id: number | null, result: unknown) => {
        if (method === "destroy_session" && sid) runtimeRegistry.clear(sid);
        else if (sid) runtimeRegistry.touch(sid, true);
        resolve({ ok: true, result });
      },
      // kernel sendError 表示业务失败（缺参、审批拒绝、资源不存在等），不能把
      // 健康会话误标成 failed；不可捕获的异常在下方 catch 分支单独记录。
      sendError: (_id: number | null, message: string) => resolve({ ok: false, error: message }),
      sendEvent: (eventSid: string, event: { type: string; payload: Record<string, unknown> }) =>
        kernelEventSink(eventSid, event),
    };
    if (method === "create_session") {
      void handlePiCreateSession(
        { io, sessions: hubSessions, pendingPlans: hubPlans },
        withAgentWorkspaceDefaults(params),
        0,
      ).catch((error) => {
        if (sid) runtimeRegistry.markError(sid, { code: "CREATE_FAILED", message: String(error), retryable: true });
        resolve({ ok: false, error: String(error) });
      });
      return;
    }
    // R6：包管理不依赖活会话，只依赖工作区与 pi settings。放在 session 查表
    // 之前，应用刚启动、还没有任何聊天会话时也能安装/更新 pi 包。
    if (method.startsWith("packages_")) {
      void handlePiPackagesRpc({ io, sessions: hubSessions, pendingPlans: hubPlans }, method, params, 0)
        .catch((error) => resolve({ ok: false, error: String(error) }));
      return;
    }
    if (method === "list_sessions") {
      void handleListPersistedSessions({ io }, { ...params, cwds: Array.isArray(params.cwds) ? params.cwds : knownAgentWorkspaceRoots() }, 0);
      return;
    }
    if (method === "delete_persisted_session") {
      handleDeletePersistedSession({ io }, { ...params, cwds: Array.isArray(params.cwds) ? params.cwds : knownAgentWorkspaceRoots() }, 0);
      return;
    }
    if (method === "import_session") {
      void handleImportSessionRpc(io, params, 0).catch((error) => resolve({ ok: false, error: String(error) }));
      return;
    }
    if (sid) {
      // WS 重连后内存会话表是空的；磁盘 JSONL 还在就自动恢复，再派发原 RPC。
      void ensureLiveSession({ sessions: hubSessions as never, pendingPlans: hubPlans as never }, sid).then((r) => {
        if (!r.ok) {
          resolve({ ok: false, error: r.error ?? `Session not found: ${sid}` });
          return;
        }
        void handlePiSessionRpc({ io, sessions: hubSessions, pendingPlans: hubPlans }, method, sid, params, 0)
          .catch((error) => {
            runtimeRegistry.markError(sid, { code: "RPC_FAILED", message: String(error), retryable: true });
            resolve({ ok: false, error: String(error) });
          });
      }).catch((error) => {
        runtimeRegistry.markError(sid, { code: "RECOVER_FAILED", message: String(error), retryable: true });
        resolve({ ok: false, error: String(error) });
      });
      return;
    }
    resolve({ ok: false, error: `Session not found: ${sid ?? "(missing)"}` });
  });
}

/** chat WS hub（message 分发 + 广播）。 */
const chatHub: ChatWsHub = {
  sessions: hubSessions,
  pendingPlans: hubPlans,
  connections: wsConnections,
  seenClientMsgIds,
  callRpc: callKernelRpc,
  broadcast: broadcastEvent,
  runtimeRegistry,
};


/** 测试用：关闭某个 app 实例懒加载出来的 Cowork 连接与定时器。 */
const coworkDisposers = new WeakMap<Hono, () => void>();
const coworkInitializers = new WeakMap<Hono, () => void>();

export function disposeAppCowork(app: Hono): void {
  const dispose = coworkDisposers.get(app);
  if (!dispose) return;
  coworkDisposers.delete(app);
  dispose();
}

/** 真实服务启动时主动打开任务库并执行重启恢复；测试仍走懒加载，避免临时目录 EBUSY。 */
export function initAppCowork(app: Hono): void {
  coworkInitializers.get(app)?.();
}

export function createApp(): Hono {
  const version = appVersion();
  const token = loadOrCreateToken();
  // 数据库迁移（对齐 Python db/core.py import 时自动初始化：v1-v7 schema）
  initializeDatabase();
  // Cowork 任务库懒加载：页面未启用/从未访问任务时，不额外占用一个 SQLite 连接
  // （测试会反复创建/删除临时数据目录，常驻连接会让清理报 EBUSY）。
  let coworkStore: CoworkStore | null = null;
  let coworkOrchestrator: CoworkOrchestrator | null = null;
  let coworkScheduler: CoworkScheduler | null = null;
  let connectorRegistry: ConnectorRegistry | null = null;
  const ensureCoworkStore = (): CoworkStore => {
    if (!coworkStore) {
      coworkStore = new CoworkStore();
      const recovered = coworkStore.recoverInterruptedTasks();
      if (recovered > 0) console.info(`[cowork] recovered ${recovered} interrupted task(s) as paused`);
    }
    return coworkStore;
  };
  const ensureCoworkOrchestrator = (): CoworkOrchestrator => {
    if (!coworkOrchestrator) {
      coworkOrchestrator = new CoworkOrchestrator({
        store: ensureCoworkStore(),
        sessions: hubSessions,
        pendingPlans: hubPlans,
      });
    }
    return coworkOrchestrator;
  };
  const ensureCoworkScheduler = (): CoworkScheduler => {
    if (!coworkScheduler) {
      coworkScheduler = new CoworkScheduler({
        store: ensureCoworkStore,
        orchestrator: ensureCoworkOrchestrator,
      });
    }
    return coworkScheduler;
  };
  const ensureConnectorRegistry = (): ConnectorRegistry => {
    if (!connectorRegistry) connectorRegistry = new ConnectorRegistry({ store: ensureCoworkStore });
    return connectorRegistry;
  };
  const coworkEnabled = () => process.env.MAXMA_COWORK !== "0";
  const app = new Hono();
  coworkInitializers.set(app, () => {
    if (coworkEnabled()) {
      ensureCoworkStore();
      ensureCoworkScheduler().start();
    }
  });

  // STABILITY-009：全局错误边界。路由抛出走 Bun 默认 = 形状不归一、
  // 不进 error-collector、与 request-log 的 trace_id 断关联。
  app.onError((err, c) => {
    getErrorCollector().addError(
      "ERROR",
      "http",
      `${c.req.method} ${c.req.path} → 500: ${err instanceof Error ? err.message : String(err)}`,
      { exception: err instanceof Error ? (err.stack ?? null) : null },
    );
    return c.json({ detail: "内部错误，已记录（详见诊断页）" }, 500);
  });

  // 中间件顺序与 Python 版一致：RequestLog -> RateLimit -> Auth -> CORS -> 路由
  // （Python add_middleware LIFO：后 add 先执行；CORS 最先 add → 最内层。
  // Auth 放行 OPTIONS，预检由 CORS 层返回 204。）
  app.use("*", requestLogMiddleware);
  app.use("*", createRateLimitMiddleware());
  app.use("*", createPrincipalAuthMiddleware(() => token));
  const corsOrigins = new Set(buildCorsOrigins());
  app.use(
    "*",
    cors({
      origin: (o) => (o && corsOrigins.has(o) ? o : null),
      credentials: true,
      allowMethods: ["GET", "HEAD", "PUT", "POST", "DELETE", "PATCH", "OPTIONS"],
      // allowHeaders 空 → hono 回显 Access-Control-Request-Headers（对齐
      // Starlette allow_headers=["*"] + credentials 的反射行为）
      allowHeaders: [],
    }),
  );

  // 插件端点转发（PLUGIN-001 / P2）：插件（如 Jet Hub）通过 `connection.fetch.register`
  // 把自己的 HTTP 端点交给宿主。这里按「路径 + 方法」查表转发，查不到就 next()。
  // ⚠️ 必须放在鉴权与 CORS 之后：插件端点多管账号凭据，不能无鉴权暴露。
  app.use("*", createPluginHttpBridge({ handlers: currentPluginHttpHandlers }));

  // 路由装配整块在 app-routes.ts（挂载顺序有语义，注释都在那边）。
  mountAppRoutes({
    app,
    version,
    hubSessions,
    hubPlans,
    callKernelRpc,
    kernelEventSink,
    broadcastEvent: (sid: string, event: { type: string; payload: Record<string, unknown> }) => chatHub.broadcast(sid, event),
    runtimeRegistry,
    seenClientMsgIds,
    onSessionDeleted: (sid) => notifySessionDeleted(chatHub, sid),
    ensureLiveSession: (sid) => sessionWorkerMode() === "process"
      ? getWorkerBridgeRuntime().bridge.ensureSession(sid)
      : ensureLiveSession({ sessions: hubSessions as never, pendingPlans: hubPlans as never }, sid),
    ensureCoworkStore,
    ensureCoworkOrchestrator,
    ensureCoworkScheduler,
    ensureConnectorRegistry,
    coworkEnabled,
  });

  // 指标后台 flush（对齐 Python start_flush_task，60s）
  getMetrics().startFlushTask(60);

  // 2.4 启动迁移（对齐 Python lifespan B-009：明文 api_key 就地加密，幂等）
  try {
    const n = migratePlaintextKeysToEncrypted();
    if (n > 0) console.info(`[providers] startup migration: encrypted ${n} plaintext api_key(s)`);
  } catch (err) {
    console.warn(`[providers] startup migration failed (non-fatal): ${String(err)}`);
  }

  // 三条内置渠道的启动注入都是 3s 定时器；`unref()` 不阻止触发，`bun test`
  // 同进程跑完所有文件时它会在后续文件里 fire 并探测真实服务（见 tests/preload.ts）。
  if (!process.env.MAXMA_TEST_NO_BOOTSTRAP) {
    startBackgroundSync(); // 内置免费供应商 + 后台周期同步
    startKiloBackgroundSync(); // Kilo 免费池
    startMagpieBootstrap(); // Magpie 网关：探测到才注入
  }

  // 扩展自动更新：默认全关（更新权在用户手上）。测试期关掉（会打网络、可能替换代码）。
  if (!process.env.MAXMA_TEST_NO_BOOTSTRAP) {
    scheduleAutoUpdate({ list: listMarketEntriesForAutoUpdate, update: updateExtensionSilently });
  }
  // 启动事件（对齐 Python server.py record_activity("system","startup")）
  recordActivity("system", "startup", { message: `Maxma 后端启动完成 (${version})` });

  coworkDisposers.set(app, () => {
    coworkScheduler?.close();
    coworkScheduler = null;
    connectorRegistry = null;
    coworkOrchestrator?.stop();
    coworkOrchestrator = null;
    coworkStore?.close();
    coworkStore = null;
  });

  return app;
}


const app = createApp();

/** 启动 HTTP/WS 监听（仅直接运行时调用；测试只 import createApp/serveFrontend）。 */
// ── 进程级健壮性（STABILITY-001/002/010）──
// 此前全仓无 uncaughtException/unhandledRejection/SIGINT/SIGTERM 兜底：
// 逃逸的 rejection 直接崩掉进程；restart.ts process.exit(0) 硬退出，
// 不停 flush、不卸插件宿主、不广播 WS close，遗留孤儿子进程。

/** 逃逸错误统一出口：进 error-collector（持久诊断）+ stderr，不静默。 */
export function reportEscapedError(kind: string, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[${kind}] ${message}`, err instanceof Error ? err.stack : "");
  try {
    getErrorCollector().addError("ERROR", "process", `[${kind}] ${message}`, {
      exception: err instanceof Error ? (err.stack ?? null) : null,
    });
  } catch {
    /* 诊断器自身故障时只留 stderr */
  }
}

/** 注册逃逸错误兜底（uncaughtException 保持进程存活：记录优先，让上层决定重启）。 */
export function registerProcessGuards(): void {
  process.on("unhandledRejection", (reason) => reportEscapedError("unhandledRejection", reason));
  process.on("uncaughtException", (err) => reportEscapedError("uncaughtException", err));
  // 日志是异步批量写：事件循环收尾时必须同步兜底，否则崩溃瞬间丢最后一批。
  process.on("exit", () => flushLogSinkSync());
}

let activeServer: ReturnType<typeof Bun.serve> | null = null;

/** 供 restart 路由先释放端口再 spawn 子进程（否则新进程 EADDRINUSE）。 */
export function getActiveServer(): ReturnType<typeof Bun.serve> | null {
  return activeServer;
}

/** 优雅关闭：WS 全部广播 close(1001) → 停后台任务 → 卸插件宿主 → flush 指标。 */
export async function gracefulShutdown(reason: string): Promise<void> {
  console.info(`[shutdown] graceful shutdown start (${reason})`);
  try {
    for (const [sessionId, conns] of wsConnections) {
      for (const ws of conns) {
        try {
          ws.close(1001, "server shutting down");
        } catch { /* 已断开 */ }
      }
      void sessionId;
    }
    wsConnections.clear();
  } catch (err) {
    console.warn(`[shutdown] ws close failed: ${String(err)}`);
  }
  stopBackgroundSync();
  stopKiloBackgroundSync();
  stopTurnWatchdog();
  await stopEvidenceWatch();
  if (workerBridgeRuntime) {
    try { await workerBridgeRuntime.runner.dispose(); } catch { /* best effort */ }
    workerBridgeRuntime = null;
    setActiveWorkerProxyBridge(null);
  }
  try {
    await Promise.race([
      disposeDshPluginHost(),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
  } catch (err) {
    console.warn(`[shutdown] plugin host dispose failed: ${String(err)}`);
  }
  try {
    getMetrics().stopFlushTask();
  } catch (err) {
    console.warn(`[shutdown] metrics flush failed: ${String(err)}`);
  }
  await flushLogSink();
  closeSharedConnections();
  console.info("[shutdown] graceful shutdown done");
}

export function startServer() {
  startLlmUsageRetentionTask();
  startActivityRetentionTask();
  initAppCowork(app);
  // 显式带上 WsData 泛型：不写的话 Bun.serve 推导出 `ServerWebSocket<undefined>`，
  // 于是下面 websocket 回调里 `ws.data` 是 undefined、`server.upgrade({data})`
  // 也判为不兼容（实测 5 处 tsc 错误）。泛型是这里唯一的正解——用断言去压会
  // 把"data 形状写错"这类真问题一起盖住。
  const server = Bun.serve<WsData>({
    // STABILITY-004：配合 upgrade idleTimeout
    idleTimeout: 120,
    port: PORT,
    hostname: process.env.MAXMA_BUN_HOST || "127.0.0.1",
    async fetch(req, server) {
      const url = new URL(req.url);

      // ── WebSocket 升级：/ws/chat/{sid}（chat WS）+ 鉴权（X-Maxma-Token 或 subprotocol）──
      if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
        const protocols = (req.headers.get("sec-websocket-protocol") ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const peerAddress = server.requestIP(req)?.address;
        const wsAuth = resolveWsUpgradePrincipal(req, protocols, peerAddress, loadOrCreateToken());
        if (!wsAuth.ok) {
          return new Response("Unauthorized", { status: wsAuth.status });
        }
        // 从路径提取 sessionId（Python 版路由 /ws/chat/{session_id}）
        const match = url.pathname.match(/^\/ws\/chat\/([^/]+)$/);
        if (!match) {
          return new Response("Unknown WS endpoint", { status: 404 });
        }
        const sessionId = decodeURIComponent(match[1]!);
        // 不传 headers：Bun 自动协商回显客户端请求的 subprotocol（token），
        // 与 Python 版 auth 中间件在 accept 时注入 subprotocol 同语义；
        // 传空对象 {} 会触发 Bun 的 upgrade headers 校验异常。
        const upgraded = server.upgrade(req, {
          data: { sessionId, principal: wsAuth.principal } satisfies WsData,
          // STABILITY-004：半开连接检测由 serve 顶层的 idleTimeout(120s) 承担——
          // 此 Bun 版本的 upgrade 选项不接受 idleTimeout（TS2353 已验证）。
          // 前端 useChat 有自动重连，超时断开可自愈。
        });
        if (!upgraded) return new Response("WebSocket upgrade failed", { status: 400 });
        return undefined as unknown as Response;
      }

      // ── 前端静态资源（WEB-HOST-001 平移）──
      if (!url.pathname.startsWith("/api/") && !url.pathname.startsWith("/ws/")) {
        const frontendRes = await serveFrontend(url.pathname);
        if (frontendRes) return frontendRes;
      }

      return app.fetch(req, { server });
    },
    websocket: {
      // ── chat WS 生命周期（2.3：kernel in-process 事件直连）──
      open(ws) {
        const data = ws.data as WsData;
        registerChatConnection(chatHub, data.sessionId, ws);
        console.info(`[ws] connected session=${data.sessionId.slice(0, 8)}`);
      },
      message(ws, raw) {
        const data = ws.data as WsData;
        // 消息分发（白名单 + 事件广播经 chatHub）
        handleChatMessage(chatHub, ws as unknown as ServerWebSocket<WsData>, raw);
        void data;
      },
      close(ws) {
        const data = ws.data as WsData;
        unregisterChatConnection(chatHub, data.sessionId, ws as unknown as ServerWebSocket<WsData>);
        console.info(`[ws] disconnected session=${data.sessionId.slice(0, 8)}`);
      },
    },
  });

  activeServer = server;
  startTurnWatchdog(chatHub);
  startEvidenceWatch();
  return server;
}

if (import.meta.main || process.env.MAXMA_BACKEND_COMPILED === "1") {
  // 开发模式下的引擎数据落点：便携包/桌面壳由启动器注入 PI_CODING_AGENT_DIR，
  // 源码直跑时没人注入，pi 就按自己的默认写进用户主目录（~/.pi/agent）——
  // 会话/凭据与 Maxma 的库分居两处，备份与"数据都在 app 目录里"的承诺都不成立。
  // 这里补一个与打包形态一致的默认值：<Maxma 数据根>/api/data/pi。
  // 显式注入的环境变量优先（便携包、自定义部署）；已有主目录数据时不搬动，
  // 只提示用户可以用环境变量继续指向旧目录。
  if (!process.env.PI_CODING_AGENT_DIR) {
    const devAgentDir = path.join(dataDir(), "api", "data", "pi");
    process.env.PI_CODING_AGENT_DIR = devAgentDir;
    const legacyAgentDir = path.join(os.homedir(), ".pi", "agent");
    try {
      const legacyHasData = fs.existsSync(path.join(legacyAgentDir, "sessions"))
        && fs.readdirSync(path.join(legacyAgentDir, "sessions")).length > 0;
      const nextHasData = fs.existsSync(path.join(devAgentDir, "sessions"))
        && fs.readdirSync(path.join(devAgentDir, "sessions")).length > 0;
      if (legacyHasData && !nextHasData) {
        console.warn(
          `[engine] 检测到主目录里已有引擎会话：${legacyAgentDir}\n` +
            `  本次起开发模式默认写到 ${devAgentDir}；要沿用旧数据，请显式设置 PI_CODING_AGENT_DIR=${legacyAgentDir}。`,
        );
      }
    } catch {
      /* 仅提示，读不到不影响启动 */
    }
  }
  registerProcessGuards();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      void gracefulShutdown(signal).finally(() => process.exit(0));
    });
  }
  const server = startServer();
  console.log(`[bun-backend] listening on http://127.0.0.1:${server.port} (engine=bun-backend)`);

  // 引擎配置目录落点自检（见 bun-sidecar/src/kernel/engine-info.ts）。
  // 便携包/桌面壳靠注入 PI_CODING_AGENT_DIR 把 pi 的数据搬进包内；那个变量名是
  // 引擎自己拼出来的，改名后注入会**静默失效**，pi 会直接把会话/设置/凭据写进
  // 用户主目录。与其等用户发现数据"没迁移"，启动时就把它喊出来。
  const agentDirCheck = agentDirDiagnostics(dataDir());
  if (agentDirCheck.agent_dir_inside_expected === false) {
    console.error(
      `[engine] 引擎配置目录没落在 Maxma 数据目录内：agentDir=${agentDirCheck.agent_dir} ` +
        `expected=${agentDirCheck.expected_root}\n` +
        "  便携/桌面形态下这意味着 PI_CODING_AGENT_DIR 注入未生效，引擎正在写用户主目录，" +
        "会话与凭据不会随包携带。请检查启动器的环境变量注入，或设置 MAXMA_DATA_DIR。",
    );
  } else if (agentDirCheck.agent_dir_inside_expected) {
    console.log(`[engine] 配置目录=${agentDirCheck.agent_dir}（在 Maxma 数据目录内）`);
  }

  // PLUGIN-001：装配插件宿主并把插件模型接进 pi。
  // fire-and-forget —— 插件起不来（未登录/缺依赖）不该拦住 Maxma 启动，
  // 只是插件提供的模型暂不可用。
  void ensurePluginBridgeInstalled();
}
