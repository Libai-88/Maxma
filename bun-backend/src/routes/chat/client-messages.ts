/**
 * routes/chat/client-messages.ts — 客户端消息分发。
 *
 * 从 `routes/chat-ws.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * ## 契约（docs/contracts/ws-events.md）
 *
 * - 白名单外的 type 静默丢弃（`CLIENT_MESSAGE_TYPES`）
 * - `client_msg_id` 幂等去重（IDEMPOTENCY-001）
 * - 同会话单连接持有 turn（CONN-MUTEX-001，其他连接发 chat → BUSY error）
 * - 断开不销毁会话（AG-CONTEXT-001）
 *
 * ## 为什么不按业务域再切
 *
 * 16 个轻量分支平均 15 行，`chat` 起轮分支 233 行。按域切成 4 个文件会让
 * 「加一个消息类型」从改 1 处变成改 3 处（分发 + 域文件 + 导出），而每个
 * 文件都远低于 800 行上限。文件数是手段，不是目标。
 */

import type { ServerWebSocket } from "bun";
import * as crypto from "node:crypto";

import type { PiSessionRecord } from "../../../../bun-sidecar/src/kernel/bridge-pi";
import { canvasCommandBroker } from "../../../../bun-sidecar/src/tools/canvas-broker";
import { deckCommandBroker } from "../../../../bun-sidecar/src/tools/deck-broker";
import { saveDeckSnapshot } from "../../../../bun-sidecar/src/store/agent-store";
import { docSourceMode, docStoreEnabled, loadDeckDocument, loadDocument, saveDocument } from "../../../../bun-sidecar/src/store/doc-store";
import { claimEvent } from "../../../../bun-sidecar/src/store/object-store";
import { applyRequestedThinking, resolvePiModel } from "../../../../bun-sidecar/src/kernel/model";
import { createTaskBrief } from "../../plugins/task-brief";
import { enrichWithEvolutionContext } from "../chat-evolution";

import { record as recordActivity } from "../../activity-hub";
import { modelTuning } from "../../services/magpie";
import { decryptProviderKey, findProvider, loadProviders, providerModelSupportsVision } from "../providers";
import { isPluginProvider } from "../../plugins/dsh";
import { recordLlmUsageCall } from "../../llm-usage-ledger";
import { getErrorCollector } from "../../error-collector";
import { newTurnId } from "../chat-turns";
import { CLIENT_MESSAGE_TYPES } from "../client-message-types";
import { applyLocalModelFallback } from "../chat-model-fallback";
import type { ChatWsHub, KernelRpcResult, WsData } from "../chat-ws";
import { onKernelEvent } from "./kernel-events";
import { getRuntimeEntryForHub } from "../../services/runtime-entry";
import { wsTryConsume } from "./ws-registry";
import { forwardBrokerResultToWorker, getActiveWorkerProxyBridge, isWorkerSessionProxy } from "../../services/session-worker-proxy";
import { sessionWorkerMode } from "../../services/session-worker-runner";
import { principalAllowsWsMessage } from "../../middleware/auth-principal";
import { writeRemoteAudit } from "../../services/remote-auth";
import {
  deleteTaskBriefState,
  deleteTaskReviewState,
  deleteTurnState,
  getTaskBriefState,
  getTaskReviewState,
  getTurnState,
  hasTurnState,
  setTaskBriefState,
  setTaskReviewState,
  setTurnState,
  updateTaskBrief,
  type PendingTaskBrief,
} from "./turn-state";

/** ACTION-FAIL-001：会话级动作 RPC 的失败不再静默。
 *
 * callKernelRpc 永不 throw——失败解析为 `{ ok: false, error }`，所以
 * `.catch(() => {})` 连兜底都算不上，`ok:false` 路径更是完全不可见：
 * 乐观 UI（自动执行开关 / 计划卡 / 检查点）会停在错误值上，用户重试
 * 也毫无反应。这里按 steer/follow_up 的既有模式（collaboration_update）
 * 把失败广播回客户端，由前端 toast 呈现。cancel 类调用有意不走红：
 * 本地记录即真相（浏览器看到的事实不变），见 server.ts 的注释。 */
async function callRpcStrict(
  hub: ChatWsHub,
  sessionId: string,
  method: string,
  params: Record<string, unknown>,
  actionLabel: string,
): Promise<void> {
  let result: KernelRpcResult;
  try {
    result = await hub.callRpc(method, params);
  } catch (error) {
    hub.broadcast(sessionId, {
      type: "action_failed",
      payload: { action: actionLabel, message: String(error) },
    });
    return;
  }
  if (!result.ok) {
    hub.broadcast(sessionId, {
      type: "action_failed",
      payload: { action: actionLabel, message: result.error },
    });
  }
}

/** 处理一条 client 消息（server.ts websocket.message 调用）。 */
export function handleChatMessage(hub: ChatWsHub, ws: ServerWebSocket<WsData>, raw: string | Buffer, opts?: { ensuredRetry?: boolean }): void {
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(String(raw)) as Record<string, unknown>;
  } catch {
    return;
  }
  if (!msg || typeof msg !== "object") return;

  const sessionId = ws.data.sessionId;
  const msgType = String(msg.type ?? "");
  const record = hub.sessions.get(sessionId);

  // ── ping（SESSION-ACTIVE-001：刷新活跃）──
  if (msgType === "ping") {
    ws.send(JSON.stringify({ type: "pong" }));
    return;
  }

  // 白名单外静默丢弃
  if (!CLIENT_MESSAGE_TYPES.has(msgType)) return;

  if (!principalAllowsWsMessage(ws.data?.principal, msgType)) {
    if (ws.data?.principal?.kind === "remote") writeRemoteAudit("remote_scope_denied", ws.data.principal.deviceId, `WS 消息缺少 runtime:write：${msgType}`, "error");
    try { ws.send(JSON.stringify({ type: "error", payload: { code: "SCOPE_FORBIDDEN", message: "远程连接缺少 runtime:write 权限" } })); } catch { /* socket closed */ }
    return;
  }

  const payload = (msg.payload ?? {}) as Record<string, unknown>;

  // ── cancel（统一经运行时入口；内部保持 AG-IDEMPOTENCY-001 半句补发与顺序）──
  if (msgType === "cancel") {
    void getRuntimeEntryForHub(hub).execute({ kind: "cancel", sessionId });
    return;
  }

  if (msgType === "task_brief_answer") {
    const pending = getTaskBriefState(sessionId);
    const answer = String(payload.answer ?? "").trim().slice(0, 4000);
    if (!pending || pending.busy || pending.result?.status !== "clarify" || !answer) return;
    pending.answers.push(answer);
    pending.rounds += 1;
    if (pending.rounds > 4) {
      pending.result = null;
      hub.broadcast(sessionId, { type: "task_brief_update", payload: { turn_id: pending.turnId, status: "fallback", error: "澄清轮次已达上限，可使用原始请求执行。" } });
      return;
    }
    void updateTaskBrief(hub, sessionId, pending);
    return;
  }

  if (msgType === "task_brief_execute") {
    const pending = getTaskBriefState(sessionId);
    if (!pending || pending.busy) return;
    if (payload.use_original !== true && pending.result?.status !== "ready") return;
    const message = payload.use_original === true
      ? pending.originalRequest
      : typeof payload.execution_prompt === "string" ? payload.execution_prompt.trim().slice(0, 20_000) : "";
    if (!message) return;
    deleteTaskBriefState(sessionId);
    const enrichedMessage = enrichWithEvolutionContext(message, sessionId, pending.turnId);
    void getRuntimeEntryForHub(hub).execute({ kind: "prompt", sessionId, message: enrichedMessage, turnId: pending.turnId, options: pending.promptOptions }).then((result) => {
      if (!result.ok) {
        void onKernelEvent(hub, sessionId, { type: "error", payload: { code: "TASK_BRIEF_EXECUTE_ERROR", message: result.error?.message ?? "prompt failed" } });
        void onKernelEvent(hub, sessionId, { type: "done", payload: { turn_id: pending.turnId } });
      }
    }).catch((error) => {
      void onKernelEvent(hub, sessionId, { type: "error", payload: { code: "TASK_BRIEF_EXECUTE_ERROR", message: String(error) } });
      void onKernelEvent(hub, sessionId, { type: "done", payload: { turn_id: pending.turnId } });
    });
    return;
  }

  if (msgType === "task_brief_cancel") {
    const pending = getTaskBriefState(sessionId);
    if (pending) {
      deleteTaskBriefState(sessionId);
      void onKernelEvent(hub, sessionId, { type: "done", payload: { turn_id: pending.turnId, cancelled: true } });
    }
    return;
  }

  if (msgType === "task_review") {
    const review = getTaskReviewState(sessionId);
    if (!review || hasTurnState(sessionId) || record?.currentGuard) return;
    const action = payload.action === "accept" ? "accept" : payload.action === "revise" ? "revise" : "";
    if (!action) return;
    if (action === "accept") {
      deleteTaskReviewState(sessionId);
      hub.broadcast(sessionId, { type: "task_review_update", payload: { status: "accepted", turn_id: review.turnId } });
      return;
    }
    const feedback = String(payload.feedback ?? "").trim().slice(0, 4000);
    if (!feedback) return;
    deleteTaskReviewState(sessionId);
    const turnId = newTurnId();
    const revisionMessage = `请根据用户对上一轮结果的反馈进行修订，并直接完成修订后的任务。\n用户反馈：${feedback}`;
    hub.broadcast(sessionId, { type: "task_review_update", payload: { status: "revising", turn_id: turnId, message: revisionMessage } });
    handleChatMessage(hub, ws, JSON.stringify({
      type: "chat",
      payload: { message: revisionMessage, turn_id: turnId, client_msg_id: `review-${turnId}` },
    }));
    return;
  }

  if (msgType === "steer" || msgType === "follow_up") {
    // 统一入口内部对 INVALID_INPUT / NOT_RUNNING 静默（保持旧 WS 语义），其余回执广播 collaboration_update。
    void getRuntimeEntryForHub(hub).execute({
      kind: "steer", sessionId, mode: msgType === "steer" ? "steer" : "follow_up", message: String(payload.message ?? ""),
    });
    return;
  }

  // ── user_response（ask_user 应答）──
  if (msgType === "user_response") {
    void callRpcStrict(hub, sessionId, "user_response", { session_id: sessionId, ...payload }, "应答");
    return;
  }

  // ── extension_ui_response（扩展对话框应答，EXT-UI-001）──
  if (msgType === "extension_ui_response") {
    void callRpcStrict(hub, sessionId, "extension_ui_response", { session_id: sessionId, ...payload }, "扩展对话框应答");
    return;
  }

  // ── update_auto_approve ──
  if (msgType === "update_auto_approve") {
    const autoApprove = Boolean(payload.auto_approve);
    void callRpcStrict(hub, sessionId, "set_auto_approve", { session_id: sessionId, auto_approve: autoApprove }, "自动执行开关");
    return;
  }

  // ── plan_response → plan_action ──
  if (msgType === "plan_response") {
    const planPayload: Record<string, unknown> = {
      session_id: sessionId,
      plan_id: String(payload.plan_id ?? ""),
      action: String(payload.action ?? ""),
    };
    if (payload.modified_plan) planPayload.modified_plan = payload.modified_plan;
    void callRpcStrict(hub, sessionId, "plan_action", planPayload, "计划操作");
    return;
  }

  // ── set_plan_mode ──
  if (msgType === "set_plan_mode") {
    void callRpcStrict(hub, sessionId, "set_plan_mode", { session_id: sessionId, enabled: Boolean(payload.enabled) }, "计划模式");
    return;
  }

  // ── checkpoint_action ──
  if (msgType === "checkpoint_action") {
    const checkpointPayload: Record<string, unknown> = {
      session_id: sessionId,
      action: String(payload.action ?? ""),
    };
    if (payload.goal) checkpointPayload.goal = payload.goal;
    void callRpcStrict(hub, sessionId, "checkpoint_action", checkpointPayload, "检查点操作");
    return;
  }

  // ── goal_action（回执带最新 goal 状态）──
  if (msgType === "goal_action") {
    const goalPayload: Record<string, unknown> = {
      session_id: sessionId,
      action: String(payload.action ?? ""),
    };
    if (payload.objective) goalPayload.objective = payload.objective;
    if (payload.token_budget !== undefined && payload.token_budget !== null) {
      goalPayload.token_budget = payload.token_budget;
    }
    void hub
      .callRpc("goal_action", goalPayload)
      .then((result) => {
        if (result.ok) {
          const state = (result.result as { state?: unknown }).state;
          if (state) {
            const goalState = state as { goal?: unknown };
            hub.broadcast(sessionId, { type: "goal_updated", payload: { goal: goalState.goal, state } });
          }
        }
      })
      .catch(() => {});
    return;
  }

/**
 * 校验窗口上报的"应用后的整张项目"。
 *
 * 只做形状与体积校验：project 是对象、artboard 对象 + elements 数组，序列化后 ≤ 512KB。
 * 不合格就丢弃（不广播）——多窗口同步是锦上添花，不能让它拖垮回执或撑爆 WS。
 */
function validCanvasProject(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== "object") return null;
  const project = (payload as { project?: unknown }).project;
  if (!project || typeof project !== "object" || Array.isArray(project)) return null;
  const candidate = project as { artboard?: unknown; elements?: unknown };
  if (!candidate.artboard || typeof candidate.artboard !== "object") return null;
  if (!Array.isArray(candidate.elements)) return null;
  try {
    if (JSON.stringify(project).length > 512 * 1024) return null;
  } catch {
    return null;
  }
  return project as Record<string, unknown>;
}

function validDeckDoc(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== "object") return null;
  const deck = (payload as { deck?: unknown }).deck;
  if (!deck || typeof deck !== "object" || Array.isArray(deck)) return null;
  const candidate = deck as { version?: unknown; title?: unknown; slides?: unknown };
  if (candidate.version !== 1 || typeof candidate.title !== "string" || !Array.isArray(candidate.slides)) return null;
  if (candidate.slides.length === 0 || candidate.slides.length > 80) return null;
  try {
    if (JSON.stringify(deck).length > 2_500_000) return null;
  } catch {
    return null;
  }
  return deck as Record<string, unknown>;
}

  // ── canvas_agent_result（回执唤醒 canvas 工具，不进聊天事件流）──
  if (msgType === "canvas_agent_result") {
    if (!forwardBrokerResultToWorker(sessionId, "canvas", payload)) canvasCommandBroker.resolve(sessionId, payload);
    return;
  }

  // ── deck_agent_result（回执唤醒演示工具，不进聊天事件流）──
  if (msgType === "deck_agent_result") {
    if (!forwardBrokerResultToWorker(sessionId, "deck", payload)) deckCommandBroker.resolve(sessionId, payload);
    return;
  }

  if (msgType === "canvas_project_patch" || msgType === "deck_project_patch") {
    const kind = msgType === "deck_project_patch" ? "deck" : "canvas";
    const patch = kind === "deck" ? validDeckDoc(payload) : validCanvasProject(payload);
    if (!patch) return;
    const requestId = String(payload.request_id ?? "");
    const runId = typeof payload.runId === "string" ? payload.runId : typeof payload.run_id === "string" ? payload.run_id : requestId || `run_${crypto.randomUUID()}`;
    const base = payload.base_updated_at;
    const baseUpdatedAt = typeof base === "number" && Number.isFinite(base) ? base : null;
    const requested = kind === "deck" ? patch.revision ?? payload.revision : payload.revision;
    let revision = typeof requested === "number" && Number.isFinite(requested) ? Math.max(0, Math.floor(requested)) : undefined;
    let objectId = `${kind}:${sessionId}`;
    const conflict = (currentRevision: number, reason: "stale_revision" | "conflict") => {
      const conflictPayload = { request_id: requestId, runId, current_revision: currentRevision, reason };
      if (kind === "deck") ws.send(JSON.stringify({ type: "deck_sync_conflict", payload: conflictPayload }));
      else ws.send(JSON.stringify({ type: "canvas_sync_conflict", payload: conflictPayload }));
    };
    if (docStoreEnabled()) {
      const current = kind === "deck" ? loadDeckDocument(sessionId) : loadDocument(sessionId, kind);
      const encoded = JSON.stringify(patch);
      if (current && (revision === undefined || current.revision === revision) && JSON.stringify(current.payload) === encoded) return;
      if (current && (kind === "deck" || baseUpdatedAt !== null) && baseUpdatedAt !== current.updatedAt) {
        conflict(current.revision, "conflict");
        return;
      }
      const dedupKey = /^[A-Za-z0-9_.:-]{1,200}$/.test(requestId)
        ? `doc-patch:${crypto.createHash("sha256").update(JSON.stringify([sessionId, kind, requestId, revision, baseUpdatedAt, encoded])).digest("hex")}`
        : null;
      const saved = saveDocument({ sessionId, kind, payload: patch, revision,
        baseRevision: kind === "deck" ? current?.revision ?? null : baseUpdatedAt !== null ? current?.revision : undefined });
      if (!saved.saved) {
        conflict(saved.currentRevision ?? current?.revision ?? 0, saved.reason === "stale_revision" ? "stale_revision" : "conflict");
        return;
      }
      if (saved.changed === false || (dedupKey !== null && !claimEvent(dedupKey, sessionId))) return;
      revision = saved.document?.revision ?? current?.revision ?? revision;
      objectId = saved.document?.id ?? current?.id ?? objectId;
      if (kind === "deck" && docSourceMode() === "dual") saveDeckSnapshot(sessionId, saved.document?.payload ?? patch);
    } else if (kind === "deck" && !saveDeckSnapshot(sessionId, patch).saved) return;
    const patchPayload = {
      request_id: requestId, runId, objectId, [kind === "deck" ? "deck" : "project"]: patch, revision: revision ?? 0,
      ...(baseUpdatedAt !== null ? { base_updated_at: baseUpdatedAt } : {}),
    };
    if (kind === "deck") hub.broadcast(sessionId, { type: "deck_project_patch", payload: patchPayload });
    else hub.broadcast(sessionId, { type: "canvas_project_patch", payload: patchPayload });
    return;
  }

  // ── artifact_action（token=base64(路径) → 读文件 → artifact_result）──
  if (msgType === "artifact_action") {
    const artifactId = String(payload.artifact_id ?? "");
    const actionId = String(payload.action_id ?? "");
    const token = String(payload.token ?? "");
    let fileContent: string | null = null;
    let fileError: string | null = null;
    if (token) {
      try {
        const filePath = Buffer.from(token, "base64").toString("utf8");
        const fsMod = require("node:fs") as typeof import("node:fs");
        if (fsMod.existsSync(filePath) && fsMod.statSync(filePath).isFile()) {
          fileContent = fsMod.readFileSync(filePath, "utf8");
        } else {
          fileError = "File not found";
        }
      } catch (err) {
        fileError = String(err);
      }
    }
    ws.send(
      JSON.stringify({
        type: "artifact_result",
        payload: {
          artifact_id: artifactId,
          action_id: actionId,
          status: fileContent !== null ? "completed" : "error",
          content: fileContent,
          error: fileError,
        },
      }),
    );
    return;
  }

  // ── chat（发起 turn）──
  if (msgType === "chat") {
    const userMessage = String(payload.message ?? "").trim();
    if (!userMessage) return;
    // 进程模式空闲回收/崩溃退出会移除后端代理句柄：WS chat 先在 Worker 内从 JSONL 懒唤醒会话再重入分发。
    if (sessionWorkerMode() === "process" && !hub.sessions.has(sessionId) && !opts?.ensuredRetry) {
      const bridge = getActiveWorkerProxyBridge();
      if (bridge) {
        void bridge.ensureSession(sessionId).then((res) => {
          if (res.ok && hub.sessions.has(sessionId)) handleChatMessage(hub, ws, raw, { ensuredRetry: true });
          else ws.send(JSON.stringify({ type: "error", payload: { code: "SESSION_NOT_FOUND", message: res.error ?? `会话不存在：${sessionId}`, category: "system_error" } }));
        });
        return;
      }
    }
    deleteTaskReviewState(sessionId);

    // IDEMPOTENCY-001：client_msg_id 幂等去重
    const clientMsgId = payload.client_msg_id;
    const seenIds = hub.seenClientMsgIds.get(sessionId) ?? [];
    if (typeof clientMsgId === "string" && clientMsgId) {
      if (seenIds.includes(clientMsgId)) {
        console.info(`[ws] 重复 client_msg_id=${clientMsgId.slice(0, 12)} 已忽略（幂等去重）`);
        return;
      }
    }

    // CONN-MUTEX-001：运行中拒绝新 turn。turnStates 在 chat 接受时同步登记、
    // done 时清除——比 kernel currentGuard（异步置位）更早，消除竞态窗口。
    // CONN-MUTEX-001：运行中拒绝新 turn。turnStates 在 chat 接受时同步登记、
    // done 时清除——比 kernel currentGuard（异步置位）更早，消除竞态窗口。
    //
    // ⚠️ 只回**本连接**，不能 broadcast：跨窗口时另一窗口正跑着这一轮，
    // 广播过去会被它当成自己那一轮的错误，把正在生成的回答就地终结
    // （2026-12-10 真机复现：窗口 B 点发送 → 窗口 A 的流式回复被杀）。
    if (record?.currentGuard || hasTurnState(sessionId)) {
      ws.send(JSON.stringify({
        type: "error",
        payload: {
          code: "BUSY",
          message: "上一条消息仍在处理中，请稍后",
          category: "system_error",
          trace_id: crypto.randomUUID().replace(/-/g, ""),
        },
      }));
      return;
    }

    // WS per-session 限流（超限 → error{RATE_LIMITED} 仅回本连接）
    const rl = wsTryConsume(sessionId);
    if (!rl.allowed) {
      ws.send(JSON.stringify({ type: "error", payload: rl.errorPayload }));
      return;
    }

    // 回合状态登记（done 到达时闭合）
    const turnId = newTurnId(payload.turn_id);
    setTurnState(sessionId, {
      turnId,
      userMessage,
      clientMsgId: typeof clientMsgId === "string" ? clientMsgId : "",
      modelName: String(payload.model_name ?? ""),
      providerId: String(payload.provider_id ?? ""),
      maxTokens: 256_000,
      startedAt: performance.now(),
      approvalCount: 0,
      approvalSignatures: new Map(),
      priceStatus: "unknown",
      cacheStatus: "unknown",
      modelUsageRequests: [],
      requestCount: 0,
      finalAnswer: "",
      memoryActivity: [],
      cancelled: false,
    });

    recordActivity("turn", "turn_start", { session_id: sessionId, turn_id: turnId, message: userMessage });

    void (async () => {
      try {
        const requestedThinkingLevel = typeof payload.thinking === "string" && payload.thinking
          ? payload.thinking
          : typeof payload.thinking === "boolean"
            ? payload.thinking ? "high" : "off"
            : undefined;
        let providerId = typeof payload.provider_id === "string" ? payload.provider_id : "";
        let modelName = typeof payload.model_name === "string" ? payload.model_name : "";
        let selectedModel = record?.session.model;
        const workerProxyRecord = isWorkerSessionProxy(record);
        if (workerProxyRecord) {
          if (providerId && modelName) {
            const provider = findProvider(loadProviders(), providerId);
            if ((!provider && !isPluginProvider(providerId)) || provider?.enabled === false) {
              throw new Error(`所选提供商不可用：${providerId}`);
            }
            selectedModel = { id: modelName, provider: providerId } as NonNullable<typeof selectedModel>;
          }
        } else if (providerId && modelName) {
          let provider = findProvider(loadProviders(), providerId);
          // 插件提供的渠道**不在 providers.yaml 里**（凭据与端点在插件自己的适配器里），
          // 所以「查不到就报错」会把插件模型整条链路挡在门外
          //（pi 侧其实已经能解析 —— 见 kernel/model.ts 的 registerPluginProviderOn）。
          const pluginProvided = !provider && isPluginProvider(providerId);
          if (!provider && !pluginProvided) {
            throw new Error(`所选提供商不可用：${providerId}`);
          }
          if (provider && provider.enabled === false) {
            throw new Error(`所选提供商不可用：${providerId}`);
          }
          let resolved = await resolvePiModel(
            {
              model: modelName,
              provider: providerId,
              // 插件渠道没有 base_url / api_key / provider_type 可传：
              // 这些都由插件适配器自己决定，传空值反而会覆盖它的配置。
              ...(provider
                ? {
                    baseUrl: typeof provider.base_url === "string" ? provider.base_url : undefined,
                    apiKey: decryptProviderKey(provider.api_key),
                    providerType: typeof provider.provider_type === "string" ? provider.provider_type : undefined,
                    ...modelTuning(provider, modelName),
                    supportsVision: providerModelSupportsVision(provider, modelName),
                  }
                : {}),
              maxTokens: Number(payload.max_tokens) || undefined,
            },
            record?.session.modelRuntime,
          );
          if (!record) throw new Error(`会话不存在：${sessionId}`);

          // MOD-1：本地模型不可达时，先换到排序后的下一个候选，再开始本轮。
          // 只做一次短路回退，且只对 providers.yaml 里的本机渠道预检。
          if (provider) {
            const switched = await applyLocalModelFallback({
              provider,
              providerId,
              modelName,
              maxTokens: Number(payload.max_tokens) || undefined,
              modelRuntime: record.session.modelRuntime,
              sessionId,
              turnId,
              broadcast: (id, event) => hub.broadcast(id, event),
            });
            if (switched) {
              ({ providerId, modelName, resolved } = switched);
            }
          }

          resolved = { ...resolved, model: applyRequestedThinking(resolved.model, requestedThinkingLevel) };
          selectedModel = resolved.model;
          record.modelPriceStatus = resolved.priceStatus;
          record.modelCacheStatus = resolved.cacheStatus;
          const activeTurn = getTurnState(sessionId);
          if (activeTurn?.turnId === turnId) {
            activeTurn.priceStatus = resolved.priceStatus;
            activeTurn.cacheStatus = resolved.cacheStatus;
            activeTurn.providerId = providerId;
            activeTurn.modelName = modelName;
          }
          await record.session.setModel(resolved.model);
        } else if (record?.session.model && !workerProxyRecord) {
          const adapted = applyRequestedThinking(record.session.model, requestedThinkingLevel);
          if (adapted !== record.session.model) {
            await record.session.setModel(adapted);
            selectedModel = adapted;
          }
        }
        // pi 的 PromptOptions 只有 images / streamingBehavior / source，没有
        // temperature/max_tokens；temperature 由模型/provider 决定，max_tokens
        // 由模型目录决定。此前把这两个塞进 prompt 只是被引擎忽略的假参数，
        // 会让用户以为调了有效。思考档位走 pi 的 session.setThinkingLevel。
        // 图片只传路径，真正读盘/转 base64 在 sidecar（PromptOptions.images）。
        // 不接受前端塞 base64：WS 帧会被大图撑爆，图片数据也会多复制两遍。
        const imagePaths = Array.isArray(payload.images)
          ? [...new Set(payload.images.filter((p): p is string => typeof p === "string" && p.trim().length > 0))]
          : [];
        const promptOptions = {
          ...(imagePaths.length > 0 ? { images: imagePaths } : {}),
          ...(requestedThinkingLevel ? { thinking_level: requestedThinkingLevel } : {}),
          ...(providerId ? { provider_id: providerId } : {}),
          ...(modelName ? { model_name: modelName } : {}),
        };
        if (payload.task_brief === true && !workerProxyRecord) {
          if (!record || !selectedModel) throw new Error("当前会话没有可用模型，无法进行需求对齐");
          const pending: PendingTaskBrief = {
            turnId,
            originalRequest: userMessage,
            answers: [],
            model: selectedModel,
            runtime: record.session.modelRuntime,
            result: null,
            busy: false,
            rounds: 0,
            promptOptions,
          };
          setTaskBriefState(sessionId, pending);
          await updateTaskBrief(hub, sessionId, pending);
          return { ok: true as const, result: null };
        }
        // SLASH-PASSTHROUGH-001：斜杠命令**不做行为偏好富化**。
        //
        // `enrichWithEvolutionContext` 会在消息**尾部追加**注入文本。而 pi 只把
        // 「整条消息以 /name 开头且不含其他内容」识别为命令（`session.prompt` 的
        // expandPromptTemplates）。一旦尾部被追加，命令就退化成普通文本发给模型——
        // 实测症状：扩展的 /probe-confirm 变成了"（发生错误，回复未完成）"，
        // 因为模型收到了 `/probe-confirm\n\n[Maxma 行为偏好…]`。
        // 扩展命令与 prompt templates 是 pi 的能力面，不能被我们的富化挡掉。
        const isSlashCommand = /^\/[a-z][\w-]*(\s[\s\S]*)?$/i.test(userMessage);
        const enrichedMessage = isSlashCommand
          ? userMessage
          : enrichWithEvolutionContext(userMessage, sessionId, turnId);
        const receipt = await getRuntimeEntryForHub(hub).execute({
          kind: "prompt", sessionId, message: enrichedMessage, turnId,
          clientMsgId: typeof clientMsgId === "string" ? clientMsgId : undefined,
          // 上方已完成模型解析与 setModel，这里只传思考档位与图片避免入口重复 setModel。
          options: {
            ...(promptOptions.images ? { images: promptOptions.images } : {}),
            ...(promptOptions.thinking_level ? { thinking_level: promptOptions.thinking_level } : {}),
            ...(workerProxyRecord && providerId ? { provider_id: providerId } : {}),
            ...(workerProxyRecord && modelName ? { model_name: modelName } : {}),
          },
        });
        return receipt.ok
          ? { ok: true as const, result: receipt.result ?? null }
          : { ok: false as const, error: receipt.error?.message ?? "prompt failed" };
      } catch (error) {
        await onKernelEvent(hub, sessionId, {
          type: "error",
          payload: {
            code: "MODEL_CONFIG_ERROR",
            message: error instanceof Error ? error.message : String(error),
            diagnostic: {
              name: error instanceof Error ? error.name : typeof error,
              stack: error instanceof Error ? error.stack ?? null : null,
              stage: "model_resolution",
            },
          },
        });
        await onKernelEvent(hub, sessionId, { type: "done", payload: {} });
        return { ok: true as const, result: null };
      }
    })()
      .then((result) => {
        if (!result.ok) {
          deleteTurnState(sessionId);
          // DIAG-WIRE-001：turn 级失败写入收集器（带 trace_id/session_id，
          // 对齐 Python chat.py turn-task except 分支）
          try {
            getErrorCollector().addError("ERROR", "agent", `[SIDECAR_UNAVAILABLE] ${result.error}`, {
              trace_id: crypto.randomUUID().replace(/-/g, ""),
              session_id: sessionId,
              logger_name: "chat.turn",
            });
          } catch {
            /* 收集器故障不影响主流程 */
          }
          hub.broadcast(sessionId, {
            type: "error",
            payload: { message: result.error, category: "system_error" },
          });
        }
      })
      .catch((err) => {
        deleteTurnState(sessionId);
        try {
          getErrorCollector().addError("ERROR", "agent", `[SIDECAR_UNAVAILABLE] ${String(err)}`, {
            trace_id: crypto.randomUUID().replace(/-/g, ""),
            session_id: sessionId,
            logger_name: "chat.turn",
          });
        } catch {
          /* 收集器故障不影响主流程 */
        }
        hub.broadcast(sessionId, {
          type: "error",
          payload: { message: String(err), category: "system_error" },
        });
      });
    return;
  }
}
