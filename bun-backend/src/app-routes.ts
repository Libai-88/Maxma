/**
 * app-routes.ts — createApp() 的路由装配表。
 *
 * 从 server.ts 拆出来：那个文件是「进程骨架」（hub、RPC、WS、启动与关闭），
 * 路由挂载则是一张平铺的清单，两者变更节奏完全不同。拆开之后 server.ts 不再
 * 贴着 800 行体量棘轮，路由清单也更容易整块审查（挂载顺序有语义，见下方注释）。
 *
 * ⚠️ 挂载顺序不是随意的：参数路由会抢走更具体的路径（PANEL-ORDER-001、
 * magpie/status 被 /:providerId 抢走）。调整顺序前先读对应注释。
 */
import type { Hono } from "hono";

import { getApiDataDir } from "./app-paths";
import { send as rpcSend, sendError as rpcSendError } from "./rpc";
import type { KernelRpcResult } from "./routes/chat-ws";
import type { PiPendingPlan, PiSessionRecord } from "../../bun-sidecar/src/kernel/bridge-pi";
import type { SessionRuntimeRegistry } from "./services/session-runtime";
import { registerMagpieRoutes } from "./services/magpie";
import type { ConnectorRegistry } from "./services/connector-registry";
import type { CoworkOrchestrator } from "./services/cowork-orchestrator";
import type { CoworkScheduler } from "./services/cowork-scheduler";
import type { CoworkStore } from "./services/cowork-store";
import * as fs from "node:fs";
import * as path from "node:path";

import { createActivityRoutes } from "./routes/activity";
import { createAnnotationRoutes } from "./routes/annotations";
import { appendAuditRecord, createAuditLogRoutes } from "./routes/audit-log";
import { createCapabilitiesRoutes } from "./routes/capabilities";
import { createCapabilityDocsRoutes } from "./routes/capability-docs";
import { createCodeIndexRoutes } from "./routes/code-index";
import { createCollabRoutes } from "./routes/collab";
import { createCoreRoutes } from "./routes/core";
import { createDeckRoutes } from "./routes/decks";
import { createCoworkRoutes } from "./routes/cowork";
import { createCoworkConnectorRoutes } from "./routes/cowork-connectors";
import { createCoworkProjectRoutes } from "./routes/cowork-projects";
import { createCoworkScheduleRoutes } from "./routes/cowork-schedules";
import { createDiagnosticsRoutes } from "./routes/diagnostics";
import { createDocIndexRoutes } from "./routes/doc-index";
import { createDocumentRoutes } from "./routes/docs";
import { createEvolutionRoutes } from "./routes/evolution";
import { createExtensionMarketRoutes } from "./routes/extension-market";
import { createExtensionsRoutes } from "./routes/extensions";
import { createFileRoutes } from "./routes/files";
import { createGenUiSpikeRoutes } from "./routes/genui-spike";
import { createGitRoutes } from "./routes/git";
import { createHardwareRoutes } from "./routes/hardware";
import { createMaxmaBlockerRoutes } from "./routes/maxma-blocker";
import { createMaterialRoutes } from "./routes/materials";
import { createEvidenceRoutes } from "./routes/evidence";
import { createMcpRoutes } from "./routes/mcp";
import { collectMcpTools } from "./routes/mcp/probe";
import { createMcpTestRoutes } from "./routes/mcp-test";
import { createMemoryRoutes } from "./routes/memory";
import { createMetricsRoutes } from "./routes/metrics-route";
import { createNewsRoutes } from "./routes/news";
import { createOnboardingRoutes } from "./routes/onboarding";
import { createObjectRoutes } from "./routes/objects";
import { createPackagesRoutes } from "./routes/packages";
import { createPersonaRoutes } from "./routes/persona";
import { createCapabilityPluginRoutes, createPluginsRoutes } from "./routes/plugins";
import { getDefaultPluginRegistry } from "../../bun-sidecar/src/plugins/plugin-registry";
import { ensureCapabilityPluginServiceReady } from "./services/plugin-registry";
import { createProvidersRoutes } from "./routes/providers";
import { createResearchRoutes } from "./routes/research";
import { createModelAuthRoutes } from "./routes/model-auth";
import { createRestartRoutes } from "./routes/restart";
import { createRuntimeRoutes } from "./routes/runtime";
import { createRulesRoutes } from "./routes/rules";
import { createSecurityRoutes } from "./routes/security";
import { createSessionCompressRoutes } from "./routes/session-compress";
import { createSessionsRoutes } from "./routes/sessions";
import { createSettingsRoutes } from "./routes/settings";
import { createSettingsPanelRoutes } from "./routes/settings-panels";
import { createStickerFavoritesRoutes } from "./routes/sticker-favorites";
import { createStickerUploadRoutes } from "./routes/sticker-upload";
import { createStickerRoutes, createLegacyStickerCompatRoutes } from "./routes/stickers";
import { createToolsRoutes } from "./routes/tools";
import { createTranscriptsRoutes } from "./routes/transcripts";
import { createUiPreferencesRoutes } from "./routes/ui-preferences";
import { createUploadRoutes } from "./routes/upload";
import { createSessionWorkerRoutes } from "./routes/workers";
import { createRemoteAuthRoutes } from "./routes/remote-auth";
import { createWorkspaceRoutes } from "./routes/workspace";

/** 装配路由表所需的会话与上电路径（都由 server.ts 的进程骨架提供）。 */
export interface AppRouteDeps {
  app: Hono;
  version: string;
  hubSessions: Map<string, PiSessionRecord>;
  hubPlans: Map<string, PiPendingPlan>;
  callKernelRpc: (method: string, params: Record<string, unknown>) => Promise<KernelRpcResult>;
  kernelEventSink: (sessionId: string, event: { type: string; payload: Record<string, unknown> }) => void;
  broadcastEvent: (sessionId: string, event: { type: string; payload: Record<string, unknown> }) => void;
  runtimeRegistry: SessionRuntimeRegistry;
  seenClientMsgIds?: Map<string, string[]>;
  onSessionDeleted: (sessionId: string) => void;
  ensureLiveSession: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
  ensureCoworkStore: () => CoworkStore;
  ensureCoworkOrchestrator: () => CoworkOrchestrator;
  ensureCoworkScheduler: () => CoworkScheduler;
  ensureConnectorRegistry: () => ConnectorRegistry;
  coworkEnabled: () => boolean;
}

export function mountAppRoutes(deps: AppRouteDeps): void {
  const { app, version, hubSessions, hubPlans, callKernelRpc, kernelEventSink, runtimeRegistry, ensureLiveSession } = deps;
  const { ensureCoworkStore, ensureCoworkOrchestrator, ensureCoworkScheduler, ensureConnectorRegistry, coworkEnabled } = deps;
  // 同步注册内置插件与能力 overlay（保证 /api/capabilities 首请求即可见），后台加载受信任目录插件。
  getDefaultPluginRegistry();
  void ensureCapabilityPluginServiceReady();
  // 核心路由（2.0：health / auth token；2.5b：health 四部件完整版）
  app.route(
    "/",
    createCoreRoutes({
      version,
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
  app.route("/", createUiPreferencesRoutes());
  app.route("/", createAnnotationRoutes());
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

  // 2.2h：collab（快照恢复要挪会话树的叶子，因此需要内核 RPC；分享需复活离线会话）
  app.route("/", createCollabRoutes({ sessions: hubSessions, pendingPlans: hubPlans, callRpc: callKernelRpc }));

  // 2.3b：activity hub REST+SSE / session-compress
  app.route("/", createActivityRoutes());
  app.route("/", createSessionCompressRoutes({ sessions: hubSessions, callRpc: callKernelRpc }));

  // 2.4：providers / balance
  // ⚠️ 必须在 createProvidersRoutes 之前：它的 /:providerId 会抢走 magpie/status。
  registerMagpieRoutes(app);
  app.route("/", createProvidersRoutes());
  // M3：pi 原生模型 OAuth 登录面（登录/登出/状态）
  app.route("/", createModelAuthRoutes({ callRpc: callKernelRpc }));

  // 2.4b：MCP 系列（servers CRUD / registry / oauth / test-connection）
  app.route("/", createMcpRoutes({ sessions: hubSessions, callRpc: callKernelRpc }));
  app.route("/", createMcpTestRoutes());

  // 2.5a：tools / restart / upload / plugins 桩 / files 桩
  app.route("/", createToolsRoutes());
app.route("/", createExtensionsRoutes());
app.route("/", createExtensionMarketRoutes());
  app.route("/", createRestartRoutes());
  app.route("/", createRuntimeRoutes({
    sessions: hubSessions,
    registry: runtimeRegistry,
    ensureLiveSession,
    seenClientMsgIds: deps.seenClientMsgIds,
    callRpc: callKernelRpc,
    broadcast: (sid, event) => deps.broadcastEvent(sid, { type: event.type, payload: (event.payload ?? {}) as Record<string, unknown> }),
    emitKernelEvent: (sid, event) => kernelEventSink(sid, { type: event.type, payload: event.payload ?? {} }),
  }));
  app.route("/", createUploadRoutes());
  app.route("/", createPluginsRoutes());
  app.route("/", createCapabilityPluginRoutes({ sessionCount: () => hubSessions.size }));
  app.route("/", createSessionWorkerRoutes());
  app.route("/", createRemoteAuthRoutes());
  app.route("/", createFileRoutes());
  app.route("/", createWorkspaceRoutes());
  app.route("/", createDeckRoutes());
  app.route("/", createMaterialRoutes({ hasLiveSession: (sessionId) => hubSessions.has(sessionId) }));
  app.route("/", createEvidenceRoutes((sessionId) => hubSessions.has(sessionId)));
  app.route("/", createResearchRoutes({ hasLiveSession: (sessionId) => hubSessions.has(sessionId) }));
  app.route("/", createDocumentRoutes({
    hasLiveSession: (sessionId) => hubSessions.has(sessionId),
    onDocumentSaved: (sessionId, kind, payload) => {
      if (kind === "deck") deps.broadcastEvent(sessionId, { type: "deck_project_patch", payload });
      else deps.broadcastEvent(sessionId, { type: "canvas_project_patch", payload });
    },
  }));
  app.route("/", createObjectRoutes({ hasLiveSession: (sessionId) => hubSessions.has(sessionId) }));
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
    deckSourceSession: (sessionId) => hubSessions.get(sessionId),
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
  app.route("/", createCapabilityDocsRoutes({ permissionModeOf: (sessionId) => hubSessions.get(sessionId)?.permissionMode }));
  app.route(
    "/",
    createCapabilitiesRoutes({
      sessionCount: () => hubSessions.size,
      endpoints: () =>
        [...new Set(app.routes.filter((r) => r.path.startsWith("/api")).map((r) => r.path))].sort(),
      mcpTools: () => collectMcpTools({ sessions: hubSessions, callRpc: callKernelRpc }),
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
        runtimeRegistry,
        externalCallRpc: callKernelRpc,
        externalEnsureSession: (sid) => deps.ensureLiveSession(sid),
      },
      onSessionDeleted: deps.onSessionDeleted,
      audit: (type, target, targetId, detail, status: string = "ok") => {
        try {
          const now = new Date();
          const p = (n: number) => String(n).padStart(2, "0");
          const off = -now.getTimezoneOffset();
          const tz = `${off >= 0 ? "+" : "-"}${p(Math.floor(Math.abs(off) / 60))}${p(Math.abs(off) % 60)}`;
          appendAuditRecord({
            timestamp: `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}T${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}${tz}`,
            epoch: Math.floor(now.getTime() / 1000),
            type,
            target,
            target_id: targetId,
            detail,
            status,
          });
        } catch (err) {
          console.warn(`[audit] 写入审计日志失败: ${String(err)}`);
        }
      },
      version,
    }),
  );

  // R6：pi packages 管理（全局，不要求活会话）
  app.route(
    "/",
    createPackagesRoutes({
      callRpc: callKernelRpc,
      audit: (type, target, targetId, detail) => {
        try {
          const now = new Date();
          const p = (n: number) => String(n).padStart(2, "0");
          const off = -now.getTimezoneOffset();
          const tz = `${off >= 0 ? "+" : "-"}${p(Math.floor(Math.abs(off) / 60))}${p(Math.abs(off) % 60)}`;
          appendAuditRecord({
            timestamp: `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}T${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}${tz}`,
            epoch: Math.floor(now.getTime() / 1000),
            type,
            target,
            target_id: targetId,
            detail,
            status: "ok",
          });
        } catch (err) {
          console.warn(`[audit] 写入审计日志失败: ${String(err)}`);
        }
      },
    }),
  );

}
