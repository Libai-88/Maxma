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

import { getWebDistDir, dataDir } from "./app-paths";
import { agentDirDiagnostics } from "../../bun-sidecar/src/kernel/engine-info";
import { buildCorsOrigins } from "./cors-config";
import { loadOrCreateToken } from "./auth";
import { createAuthMiddleware, extractWsToken } from "./middleware/auth";
import {
  handlePiCreateSession,
  handlePiSessionRpc,
  type PiSessionRecord,
  type PiPendingPlan,
} from "../../bun-sidecar/src/kernel/bridge-pi";
import { createRateLimitMiddleware } from "./middleware/rate-limit";
import { requestLogMiddleware } from "./middleware/request-log";
import { createCoreRoutes } from "./routes/core";
import { createNewsRoutes } from "./routes/news";
import { createOnboardingRoutes } from "./routes/onboarding";
import { createMetricsRoutes } from "./routes/metrics-route";
import { createRulesRoutes } from "./routes/rules";
import { createMaxmaBlockerRoutes } from "./routes/maxma-blocker";
import { createSettingsRoutes } from "./routes/settings";
import { createTranscriptsRoutes } from "./routes/transcripts";
import { createMemoryRoutes } from "./routes/memory";
import { createEvolutionRoutes } from "./routes/evolution";
import { createAuditLogRoutes } from "./routes/audit-log";
import { createPersonaRoutes } from "./routes/persona";
import { createSessionsRoutes } from "./routes/sessions";
import { createLegacyStickerCompatRoutes, createStickerRoutes } from "./routes/stickers";
import { createStickerFavoritesRoutes } from "./routes/sticker-favorites";
import { createStickerUploadRoutes } from "./routes/sticker-upload";
import { createSettingsPanelRoutes } from "./routes/settings-panels";
import { createCollabRoutes } from "./routes/collab";
import { createActivityRoutes } from "./routes/activity";
import { createSessionCompressRoutes } from "./routes/session-compress";
import { createProvidersRoutes, migratePlaintextKeysToEncrypted } from "./routes/providers";
import { createMcpRoutes } from "./routes/mcp";
import { createMcpTestRoutes } from "./routes/mcp-test";
import { createToolsRoutes } from "./routes/tools";
import { createExtensionsRoutes } from "./routes/extensions";
import { createExtensionMarketRoutes, listMarketEntriesForAutoUpdate, updateExtensionSilently } from "./routes/extension-market";
import { scheduleAutoUpdate } from "./services/extension-auto-update";
import { createRestartRoutes } from "./routes/restart";
import { createUploadRoutes } from "./routes/upload";
import { createPluginsRoutes } from "./routes/plugins";
import { currentPluginHttpHandlers, ensurePluginBridgeInstalled, disposeDshPluginHost } from "./plugins/dsh";
import { createPluginHttpBridge } from "./plugins/dsh/http-bridge";
import { createFileRoutes } from "./routes/files";
import { createWorkspaceRoutes } from "./routes/workspace";
import { createSecurityRoutes } from "./routes/security";
import { createGitRoutes } from "./routes/git";
import { createCodeIndexRoutes } from "./routes/code-index";
import { createDocIndexRoutes } from "./routes/doc-index";
import { createHardwareRoutes } from "./routes/hardware";
import { createGenUiSpikeRoutes } from "./routes/genui-spike";
import { createDiagnosticsRoutes } from "./routes/diagnostics";
import { createCapabilitiesRoutes } from "./routes/capabilities";
import { createCoworkRoutes } from "./routes/cowork";
import { createCoworkProjectRoutes } from "./routes/cowork-projects";
import { createCoworkScheduleRoutes } from "./routes/cowork-schedules";
import { createCoworkConnectorRoutes } from "./routes/cowork-connectors";
import { CoworkStore } from "./services/cowork-store";
import { CoworkOrchestrator } from "./services/cowork-orchestrator";
import { CoworkScheduler } from "./services/cowork-scheduler";
import { ConnectorRegistry } from "./services/connector-registry";
import { startBackgroundSync, stopBackgroundSync } from "./services/opencode-zen";
import { startKiloBackgroundSync, stopKiloBackgroundSync } from "./services/kilo-free";
import { registerMagpieRoutes, startMagpieBootstrap } from "./services/magpie";
import { initializeDatabase } from "./db/core";
import { getMetrics } from "./metrics";
import { getErrorCollector } from "./error-collector";
import { startLlmUsageRetentionTask } from "./llm-usage-ledger";
import { getApiDataDir } from "./app-paths";
import { record as recordActivity } from "./activity-hub";
import { send as rpcSend, sendError as rpcSendError, sendEvent as rpcSendEvent } from "./rpc";
import type { ServerWebSocket } from "bun";
import {
  handleChatMessage,
  onKernelEvent,
  registerChatConnection,
  unregisterChatConnection,
  startTurnWatchdog,
  stopTurnWatchdog,
  type ChatWsHub,
  type KernelRpcResult,
  type WsData,
} from "./routes/chat-ws";

const VERSION = "2.0.0-stage2";
// 2.5d 默认切换：bun-backend 接管 8000（Python 默认端口）。灰度回退：
// MAXMA_BUN_PORT=8001 + 前端 MAXMA_API_BASE 指回 Python。
const PORT = Number(process.env.MAXMA_BUN_PORT ?? 8000);

/** 会话注册表与在途计划（供 sessions REST 门面与 WS 层共用）。 */
const hubSessions = new Map<string, PiSessionRecord>();
const hubPlans = new Map<string, PiPendingPlan>();
/** WS 连接注册表与幂等 id（chat WS 层）。 */
const wsConnections = new Map<string, Set<ServerWebSocket<WsData>>>();
const seenClientMsgIds = new Map<string, string[]>();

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

function handleSendStatus(sessionId: string, ws: ServerWebSocket<WsData>, status: number): void {
  if (status > 0) {
    wsBackpressure.delete(ws);
    return;
  }
  if (status === 0) {
    console.warn(`[ws] message dropped for slow consumer ${sessionId.slice(0, 8)} → closing(1013)`);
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
    try {
      ws.close(1013, "slow consumer");
    } catch { /* 已断开 */ }
  }
}

function broadcastEvent(sessionId: string, event: { type: string; payload?: unknown }): void {
  const conns = wsConnections.get(sessionId);
  if (conns && conns.size > 0) {
    const data = JSON.stringify(event);
    for (const ws of conns) {
      try {
        handleSendStatus(sessionId, ws, ws.send(data));
      } catch (err) {
        console.warn(`[ws] broadcast failed for ${sessionId.slice(0, 8)}: ${String(err)}`);
      }
    }
  } else {
    rpcSendEvent(sessionId, event);
  }
}

/** kernel 事件 → 回合富化层（2.3b：turn_id/截断/artifact/memory/deferred/埋点）。 */
function kernelEventSink(sessionId: string, event: { type: string; payload: Record<string, unknown> }): void {
  onKernelEvent(chatHub, sessionId, event);
}

/** 单请求作用域 RPC 调用（kernel in-process）。 */
function callKernelRpc(
  method: string,
  params: Record<string, unknown>,
): Promise<KernelRpcResult> {
  return new Promise((resolve) => {
    const io = {
      send: (id: number | null, result: unknown) => resolve({ ok: true, result }),
      sendError: (_id: number | null, message: string) => resolve({ ok: false, error: message }),
      sendEvent: (sid: string, event: { type: string; payload: Record<string, unknown> }) =>
        kernelEventSink(sid, event),
    };
    const sid = params.session_id as string | undefined;
    if (method === "create_session") {
      void handlePiCreateSession(
        { io, sessions: hubSessions, pendingPlans: hubPlans },
        params,
        0,
      );
      return;
    }
    if (sid && hubSessions.has(sid)) {
      void handlePiSessionRpc({ io, sessions: hubSessions, pendingPlans: hubPlans }, method, sid, params, 0);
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
  app.use("*", createAuthMiddleware(() => token));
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

  // 核心路由（2.0：health / auth token；2.5b：health 四部件完整版）
  app.route(
    "/",
    createCoreRoutes({
      version: VERSION,
      sessionIds: () => [...hubSessions.keys()],
      callRpc: callKernelRpc,
    }),
  );

  // 2.1 只读批：news / onboarding / metrics
  app.route("/", createNewsRoutes());
  app.route("/", createOnboardingRoutes());
  app.route("/", createMetricsRoutes());

  // 2.2 存储批：rules / maxma-blocker / settings / transcripts / memory / audit-log
  // 2.2 存储批：settings-panels 先于 memory 挂载——避免 memory 的
  // :memoryId 参数路由的注册顺序（PANEL-ORDER-001：面板路由必须先于参数路由）
  app.route("/", createSettingsPanelRoutes());
  app.route("/", createRulesRoutes());
  app.route("/", createMaxmaBlockerRoutes());
  app.route("/", createSettingsRoutes());
  app.route("/", createTranscriptsRoutes());
  app.route("/", createMemoryRoutes());
  app.route("/", createEvolutionRoutes());
  app.route("/", createAuditLogRoutes());
  app.route("/", createPersonaRoutes());
  if (process.env.MAXMA_STICKER_ENGINE === "legacy") {
    // 回滚开关：保留旧 YAML/custom 实现和旧 index 形状；图片/分类 shim 只为旧前端补齐。
    app.route("/", createLegacyStickerCompatRoutes());
    app.route("/", createStickerUploadRoutes());
    app.route("/", createStickerFavoritesRoutes());
  } else {
    app.route("/", createStickerRoutes());
  }

  // 2.2h：collab
  app.route("/", createCollabRoutes({ sessions: hubSessions }));

  // 2.3b：activity hub REST+SSE / session-compress
  app.route("/", createActivityRoutes());
  app.route("/", createSessionCompressRoutes({ sessions: hubSessions, callRpc: callKernelRpc }));

  // 2.4：providers / balance
  // ⚠️ 必须在 createProvidersRoutes 之前：它的 /:providerId 会抢走 magpie/status。
  registerMagpieRoutes(app);
  app.route("/", createProvidersRoutes());

  // 2.4b：MCP 系列（servers CRUD / registry / oauth / test-connection）
  app.route("/", createMcpRoutes({ sessions: hubSessions, callRpc: callKernelRpc }));
  app.route("/", createMcpTestRoutes());

  // 2.5a：tools / restart / upload / plugins 桩 / files 桩
  app.route("/", createToolsRoutes());
app.route("/", createExtensionsRoutes());
app.route("/", createExtensionMarketRoutes());
  app.route("/", createRestartRoutes());
  app.route("/", createUploadRoutes());
  app.route("/", createPluginsRoutes());
  app.route("/", createFileRoutes());
  app.route("/", createWorkspaceRoutes());
  app.route("/", createSecurityRoutes());
  app.route("/", createGitRoutes());
  app.route("/", createCodeIndexRoutes());
  app.route("/", createDocIndexRoutes());
  app.route("/", createHardwareRoutes());
  // spike：生成式 UI 验证页的上游转发（只允许本机回环，见文件头）
  app.route("/", createGenUiSpikeRoutes());

  // 2.5b：diagnostics（错误报告 + 前端诊断上报）
  app.route("/", createDiagnosticsRoutes());

  // M1：Cowork 任务域 REST + 任务级 SSE
  // 始终挂载：关闭时 tasks/approvals 返回 503，health 仍可读且不触碰任务库。
  // 这样前端能区分“环境变量关闭”和“路由不存在”，也不会在禁用时多开连接。
  app.route("/", createCoworkRoutes({
    store: ensureCoworkStore,
    orchestrator: ensureCoworkOrchestrator,
    enabled: coworkEnabled,
  }));
  app.route("/", createCoworkProjectRoutes({
    store: ensureCoworkStore,
    enabled: coworkEnabled,
  }));
  app.route("/", createCoworkScheduleRoutes({
    scheduler: ensureCoworkScheduler,
    enabled: coworkEnabled,
  }));
  app.route("/", createCoworkConnectorRoutes({
    registry: ensureConnectorRegistry,
    enabled: coworkEnabled,
  }));

  // 2.5c：capabilities 聚合 + skills/discovered 桩（endpoints 由 app.routes 派生）
  app.route(
    "/",
    createCapabilitiesRoutes({
      sessionCount: () => hubSessions.size,
      endpoints: () =>
        [...new Set(app.routes.filter((r) => r.path.startsWith("/api")).map((r) => r.path))].sort(),
    }),
  );

  // 2.2e 会话门面：REST /api/sessions → kernel（in-process）
  app.route(
    "/",
    createSessionsRoutes({
      hub: {
        // 2.3：事件出口经回合富化层广播（REST 调用经 callKernelRpc 的 Promise 拿结果）
        io: { send: rpcSend, sendError: rpcSendError, sendEvent: kernelEventSink },
        sessions: hubSessions,
        pendingPlans: hubPlans,
      },
      audit: (type, target, targetId, detail) => {
        try {
          const file = path.join(getApiDataDir(), "audit_log.json");
          const records = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as unknown[]) : [];
          const now = new Date();
          const p = (n: number) => String(n).padStart(2, "0");
          const off = -now.getTimezoneOffset();
          const tz = `${off >= 0 ? "+" : "-"}${p(Math.floor(Math.abs(off) / 60))}${p(Math.abs(off) % 60)}`;
          records.push({
            timestamp: `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}T${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}${tz}`,
            epoch: Math.floor(now.getTime() / 1000),
            type,
            target,
            target_id: targetId,
            detail,
            status: "ok",
          });
          fs.writeFileSync(file, JSON.stringify(records, null, 2), "utf8");
        } catch (err) {
          console.warn(`[audit] 写入审计日志失败: ${String(err)}`);
        }
      },
      version: VERSION,
    }),
  );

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
  recordActivity("system", "startup", { message: `MaxmaHere 后端启动完成 (${VERSION})` });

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

/** 静态文件（防目录穿越）；未命中返回 null 交由 SPA fallback 处理。 */
async function serveStaticFile(pathname: string, distDir: string): Promise<Response | null> {
  if (!fs.existsSync(path.join(distDir, "index.html"))) return null;
  const rel = pathname.replace(/^\/+/, "");
  const filePath = path.resolve(distDir, rel);
  if (filePath !== distDir && !filePath.startsWith(distDir + path.sep)) return null;
  try {
    const file = Bun.file(filePath);
    if (await file.exists()) return new Response(file);
  } catch {
    return null;
  }
  return null;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

function withMime(res: Response, filePath: string): Response {
  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext];
  if (!type) return res;
  return new Response(res.body, { status: res.status, headers: { "content-type": type } });
}

/**
 * 非 API 路径的前端服务（静态文件 + SPA fallback）。
 * 独立导出供冒烟测试直测（不依赖端口绑定）；distDir 可注入（测试隔离）。
 */
/**
 * index.html 的 `<base>` 注入缓存（按 mtime 失效）。
 *
 * `vite.config.ts` 的 `base: "./"` 是 Electron 用 `file://` 加载同一份产物所必需的，
 * 但后端以 `http://` 托管时会出事：浏览器把 `./assets/x.js` 按**当前深链目录**解析，
 * 于是硬刷新 `/plugins/<name>/jet-hub`、`/share/<id>` 这类两级以上路径会去取
 * `/plugins/<name>/assets/x.js` → 404 → 白屏卡在「正在连接后端服务」。
 * （SPA 内部导航看不出问题：资源早已加载过。）
 *
 * 修法只在 http 侧生效：给返回的 HTML 插一行 `<base href="/">`，把相对资源锚到站点根。
 * Electron 读的是磁盘文件、不经这里，`file://` 的相对语义保持不变。
 */
let indexHtmlCache: { path: string; mtimeMs: number; html: string } | null = null;

function readIndexWithBase(index: string): string | null {
  try {
    const stat = fs.statSync(index);
    if (indexHtmlCache && indexHtmlCache.path === index && indexHtmlCache.mtimeMs === stat.mtimeMs) {
      return indexHtmlCache.html;
    }
    const raw = fs.readFileSync(index, "utf8");
    // 已有 <base> 就不重复插（用户/构建自己加过的情况）
    const inject = (m: string) => `${m}\n    <base href="/" />`;
    const html = /<base\s/i.test(raw)
      ? raw
      : /<head(\s[^>]*)?>/i.test(raw)
        ? raw.replace(/<head(\s[^>]*)?>/i, inject)
        // 没有 <head> 的极简文档也插得上（测试夹具就是这种）
        : raw.replace(/<html(\s[^>]*)?>/i, inject);
    indexHtmlCache = { path: index, mtimeMs: stat.mtimeMs, html };
    return html;
  } catch {
    return null;
  }
}

/**
 * SPA 外壳（index.html）必须禁缓存。
 *
 * 重建后入口文件名变了（`main-<hash>.js`），但 index.html 自身没有指纹：浏览器按
 * 默认启发式缓存它，就会拿旧壳去请求已删除的懒加载 chunk → 「Failed to fetch
 * dynamically imported module」或卡在启动页，直到缓存过期。对本地工作站这是纯粹的
 * 部署自伤：每次 `npm run build` 都会让所有打开/新开的页面踩一次。
 * 静态资源本身带内容指纹，可长期缓存；只有壳走 no-store。
 */
const HTML_NO_STORE = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store, must-revalidate",
  pragma: "no-cache",
} as const;

export async function serveFrontend(pathname: string, distDir: string = getWebDistDir()): Promise<Response | null> {
  const staticRes = await serveStaticFile(pathname, distDir);
  if (staticRes) return withMime(staticRes, pathname);
  // SPA fallback（history 模式路由 / 根路径）
  const index = path.join(distDir, "index.html");
  if (fs.existsSync(index)) {
    const html = readIndexWithBase(index);
    if (html !== null) return new Response(html, { headers: HTML_NO_STORE });
    return new Response(Bun.file(index), { headers: HTML_NO_STORE });
  }
  return null;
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
  console.info("[shutdown] graceful shutdown done");
}

export function startServer() {
  startLlmUsageRetentionTask();
  initAppCowork(app);
  // 显式带上 WsData 泛型：不写的话 Bun.serve 推导出 `ServerWebSocket<undefined>`，
  // 于是下面 websocket 回调里 `ws.data` 是 undefined、`server.upgrade({data})`
  // 也判为不兼容（实测 5 处 tsc 错误）。泛型是这里唯一的正解——用断言去压会
  // 把"data 形状写错"这类真问题一起盖住。
  const server = Bun.serve<WsData>({
    // STABILITY-004：配合 upgrade idleTimeout
    idleTimeout: 120,
    port: PORT,
    ...(process.env.MAXMA_BUN_HOST ? { hostname: process.env.MAXMA_BUN_HOST } : {}),
    async fetch(req, server) {
      const url = new URL(req.url);

      // ── WebSocket 升级：/ws/chat/{sid}（chat WS）+ 鉴权（X-Maxma-Token 或 subprotocol）──
      if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
        const protocols = (req.headers.get("sec-websocket-protocol") ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const token = extractWsToken(req, protocols);
        if (!token || token !== loadOrCreateToken()) {
          // 与 Python 版一致：鉴权失败关闭码 4001
          return new Response("Unauthorized", { status: 401 });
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
          data: { sessionId } satisfies WsData,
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
