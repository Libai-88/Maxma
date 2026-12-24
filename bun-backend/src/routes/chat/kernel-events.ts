/**
 * routes/chat/kernel-events.ts — kernel 事件富化层（2.3b）。
 *
 * 从 `routes/chat-ws.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * ## 事件流
 *
 * ```text
 * kernel io.sendEvent
 *   → onKernelEvent          按 sessionId 串行（eventChains）
 *   → processKernelEvent     逐类型富化（turn_id 注入、截断、artifact、记忆、埋点）
 *   → finishTurn             done 结算（answer 补发、幂等登记、memory_* 合成）
 * ```
 *
 * ## 为什么不拆成「事件处理 / 回合结算」两个文件
 *
 * `processKernelEvent` 的 `done` 分支直接调 `finishTurn`，两者共享 `TurnState`
 * 与 `eventChains`。硬拆会制造 6 处跨文件调用，收益为负。
 *
 * `forwardLlmUsage` 也留在这里：它只被 `processKernelEvent` 的 `llm_usage`
 * 分支调用，单独成 36 行的文件只会增加跳转。
 */

import * as crypto from "node:crypto";

import type { PiSessionRecord } from "../../../../bun-sidecar/src/kernel/bridge-pi";
import { record as recordActivity } from "../../activity-hub";
import { getMetrics } from "../../metrics";
import { recordLlmUsageCall, type LlmCacheStatus } from "../../llm-usage-ledger";
import { getErrorCollector } from "../../error-collector";
import { newTurnId, calculateContextUsage } from "../chat-turns";
import { FILE_WRITING_TOOLS, extractFilePathFromOutput, buildArtifactPayload } from "../chat-artifacts";
import type { ChatWsHub } from "../chat-ws";
import {
  deleteEventChain,
  deleteTaskBriefState,
  deleteTurnState,
  getEventChain,
  getTaskBriefState,
  getTaskReviewState,
  getTurnState,
  setEventChain,
  setTaskReviewState,
  setTurnState,
  type TurnState,
} from "./turn-state";

/** PERF-TOOL-OUTPUT-001：工具输出/错误截断（与 Python 版同阈值）。 */
const MAX_TOOL_OUTPUT_LEN = 100_000;
const MAX_TOOL_ERROR_LEN = 20_000;
/** 结构化工具结果的转发上限，与 sidecar 侧保持一致。 */
const MAX_TOOL_DATA_LEN = 200_000;

function sanitizeToolData(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  try {
    const serialized = JSON.stringify(raw);
    if (!serialized || serialized.length > MAX_TOOL_DATA_LEN) return undefined;
  } catch {
    return undefined;
  }
  return raw as Record<string, unknown>;
}

/** MEMORY-EVENTS-001：写类记忆工具（done 后合成 memory_* 事件流）。 */
const MEMORY_WRITE_TOOLS = new Set(["remember_memory"]);



/**
 * kernel 事件统一入口（server.ts broadcastEvent 调用）。
 * 富化 + 副作用经 per-session Promise 链串行，保持事件顺序。
 * 返回本事件在链上的完成 Promise（测试/需要顺序保证的调用方可 await）。
 */
export function onKernelEvent(
  hub: ChatWsHub,
  sessionId: string,
  event: { type: string; payload?: Record<string, unknown> },
): Promise<void> {
  const prev = getEventChain(sessionId) ?? Promise.resolve();
  const next = prev.then(() => processKernelEvent(hub, sessionId, event)).catch((err) => {
    // 绝不吞掉：事件处理里的 throw 会让该帧静默消失（若丢的是 done，看门狗也扫不到，
    // 前端永久转圈）。落诊断后再继续链，方便事后定位是哪一类事件失败。
    getErrorCollector().addError("ERROR", "kernel_event", `事件处理失败：${event.type}`, {
      session_id: sessionId,
      exception: String(err),
      event_type: event.type,
    });
  });
  setEventChain(sessionId, next);
  return next;
}

/**
 * 把 `llm_usage` 转发给前端（落库之后、原样语义、只留 UI 需要的字段）。
 *
 * 此前这两个分支只落库 + 打点就 `return`，客户端永远收不到用量：
 * 对话里看不到每轮 token、走的模型、缓存是否命中，缓存预热更是完全不可见。
 * 落库与展示是两件事——记账不能替代回执。
 */
function forwardLlmUsage(
  send: (type: string, payload: Record<string, unknown>) => void,
  payload: Record<string, unknown>,
  turnId: string | null,
): void {
  const usage = payload.usage !== null && typeof payload.usage === "object"
    ? payload.usage as Record<string, unknown>
    : null;
  // 缓存观测状态按与落库同一规则派生：payload 里常常不写 cache_status，
  // 只写 cacheRead/cacheWrite 两个数字。直接透传会让前端永远看到 null
  // （"缓存未观测"），而落库那侧同一帧其实是 observed。
  const hasBothCache = usage !== null
    && typeof usage.cacheRead === "number" && Number.isFinite(usage.cacheRead)
    && typeof usage.cacheWrite === "number" && Number.isFinite(usage.cacheWrite);
  const derivedCacheStatus = hasBothCache
    ? "observed"
    : payload.cache_status === "catalog" ? "catalog" : "unknown";
  const out: Record<string, unknown> = {
    kind: payload.kind,
    usage: usage
      ? {
          input: usage.input ?? null,
          output: usage.output ?? null,
          cacheRead: usage.cacheRead ?? null,
          cacheWrite: usage.cacheWrite ?? null,
        }
      : null,
    provider: typeof payload.provider === "string" ? payload.provider : null,
    model: typeof payload.model === "string" ? payload.model : null,
    request_duration_ms: typeof payload.request_duration_ms === "number" ? payload.request_duration_ms : null,
    price_status: typeof payload.price_status === "string" ? payload.price_status : null,
    cache_status: derivedCacheStatus,
  };
  if (turnId) out.turn_id = turnId;
  send("llm_usage", out);
}

async function processKernelEvent(
  hub: ChatWsHub,
  sessionId: string,
  event: { type: string; payload?: Record<string, unknown> },
): Promise<void> {
  const state = getTurnState(sessionId);
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  const send = (type: string, pl: Record<string, unknown>) => hub.broadcast(sessionId, { type, payload: pl });

  switch (event.type) {
    case "token": {
      if (state) send("token", { token: String(payload.token ?? ""), turn_id: state.turnId });
      else send("token", payload);
      return;
    }

    case "tool_start": {
      const toolName = String(payload.tool_name ?? "");
      const toolCallId = typeof payload.tool_call_id === "string"
        ? payload.tool_call_id
        : typeof payload.call_id === "string"
          ? payload.call_id
          : undefined;
      recordActivity("tool", "tool_start", {
        session_id: sessionId,
        turn_id: state?.turnId,
        tool_name: toolName,
        message: "调用工具",
        ...(toolCallId ? { payload: { tool_call_id: toolCallId } } : {}),
      });
      try {
        getMetrics().recordToolCall(toolName);
      } catch {
        /* 指标失败不影响转发 */
      }
      if (state && MEMORY_WRITE_TOOLS.has(toolName)) {
        state.memoryActivity.push({ kind: "start", tool_name: toolName, input: payload.input ?? "" });
      }
      if (state) {
        send("tool_start", {
          turn_id: state.turnId,
          tool_name: toolName,
          ...(toolCallId ? { tool_call_id: toolCallId } : {}),
          ...(typeof payload.run_id === "string" ? { run_id: payload.run_id } : {}),
          input: payload.input ?? "",
        });
      } else send("tool_start", payload);
      return;
    }

    case "tool_end": {
      const toolName = String(payload.tool_name ?? "");
      const toolCallId = typeof payload.tool_call_id === "string"
        ? payload.tool_call_id
        : typeof payload.call_id === "string"
          ? payload.call_id
          : undefined;
      recordActivity("tool", "tool_end", {
        session_id: sessionId,
        turn_id: state?.turnId,
        tool_name: toolName,
        message: "工具执行完成",
        ...(toolCallId ? { payload: { tool_call_id: toolCallId } } : {}),
      });
      if (state && MEMORY_WRITE_TOOLS.has(toolName)) {
        state.memoryActivity.push({
          kind: "end",
          tool_name: toolName,
          output: payload.output ?? "",
          elapsed: payload.elapsed ?? 0,
        });
      }
      try {
        getMetrics().recordToolCall(toolName, Number(payload.elapsed ?? 0) * 1000, false);
      } catch {
        /* noop */
      }
      // PERF-TOOL-OUTPUT-001：截断超大工具输出
      let rawOutput = String(payload.output ?? "");
      let truncated = false;
      if (rawOutput.length > MAX_TOOL_OUTPUT_LEN) {
        rawOutput = rawOutput.slice(0, MAX_TOOL_OUTPUT_LEN) + "\n…（输出过长，已截断）";
        truncated = true;
      }
      const toolData = sanitizeToolData(payload.tool_data);
      send("tool_end", {
        ...(state ? { turn_id: state.turnId } : {}),
        tool_name: toolName,
        ...(typeof payload.tool_call_id === "string" ? { tool_call_id: payload.tool_call_id } : {}),
        ...(typeof payload.run_id === "string" ? { run_id: payload.run_id } : {}),
        output: rawOutput,
        elapsed: payload.elapsed ?? 0,
        truncated,
        ...(toolData ? { tool_data: toolData } : {}),
      });
      // Phase 2.2：写类工具输出 → 合成 artifact 事件（用未截断原文提取路径）
      if (FILE_WRITING_TOOLS.has(toolName)) {
        const filePath = extractFilePathFromOutput(String(payload.output ?? ""));
        if (filePath) {
          const artifact = buildArtifactPayload(filePath);
          if (artifact) send("artifact", artifact);
        }
      }
      return;
    }

    case "tool_error": {
      const toolName = String(payload.tool_name ?? "");
      const toolCallId = typeof payload.tool_call_id === "string"
        ? payload.tool_call_id
        : typeof payload.call_id === "string"
          ? payload.call_id
          : undefined;
      recordActivity("tool", "tool_error", {
        session_id: sessionId,
        turn_id: state?.turnId,
        tool_name: toolName,
        level: "error",
        message: String(payload.error ?? "") || "工具执行出错",
        ...(toolCallId ? { payload: { tool_call_id: toolCallId } } : {}),
      });
      // DIAG-WIRE-001：工具执行错误写入收集器（诊断报告可定位到工具）
      try {
        getErrorCollector().addError("ERROR", "tool", `[${toolName}] ${String(payload.error ?? "").slice(0, 500)}`, {
          session_id: sessionId,
          logger_name: "sidecar.tool",
          tool_name: toolName,
        });
      } catch {
        /* 收集器故障不影响主流程 */
      }
      if (state && MEMORY_WRITE_TOOLS.has(toolName)) {
        state.memoryActivity.push({ kind: "error", tool_name: toolName, error: payload.error ?? "" });
      }
      try {
        getMetrics().recordToolCall(toolName, undefined, true);
      } catch {
        /* noop */
      }
      let rawError = String(payload.error ?? "");
      if (rawError.length > MAX_TOOL_ERROR_LEN) {
        rawError = rawError.slice(0, MAX_TOOL_ERROR_LEN) + "\n…（错误详情过长，已截断）";
      }
      send("tool_error", {
        ...(state ? { turn_id: state.turnId } : {}),
        tool_name: toolName,
        ...(typeof payload.tool_call_id === "string" ? { tool_call_id: payload.tool_call_id } : {}),
        ...(typeof payload.run_id === "string" ? { run_id: payload.run_id } : {}),
        error: rawError,
      });
      return;
    }

    case "error": {
      // A2：sidecar 只给 code+message，补 trace_id 并按 code 映射 category
      const errorCode = String(payload.code ?? "SIDECAR_ERROR");
      const errorMessage = String(payload.message ?? "") || "Sidecar error";
      const traceId = crypto.randomUUID().replace(/-/g, "");
      const systemErrorCodes = new Set([
        "AGENT_ERROR",
        "SIDECAR_ERROR",
        "PROMPT_ERROR",
        "PROMPT_TIMEOUT",
        "SIDECAR_UNAVAILABLE",
        "MODEL_CONFIG_ERROR",
      ]);
      const category = systemErrorCodes.has(errorCode) ? "system_error" : "tool_error";
      const diagnostic = payload.diagnostic && typeof payload.diagnostic === "object"
        ? payload.diagnostic as Record<string, unknown>
        : {};
      const diagnosticContext = {
        ...diagnostic,
        stage: diagnostic.stage ?? "agent_runtime",
        error_code: errorCode,
        turn_id: state?.turnId ?? null,
        provider_id: state?.providerId ?? null,
        model_name: state?.modelName ?? null,
        max_tokens: state?.maxTokens ?? null,
        input_chars: state?.userMessage.length ?? null,
        elapsed_ms: state ? Math.round(performance.now() - state.startedAt) : null,
      };
      // DIAG-WIRE-001：sidecar 错误同步写入收集器（带 trace_id/session_id）
      try {
        getErrorCollector().addError("ERROR", "agent", `[${errorCode}] ${errorMessage}`, {
          trace_id: traceId,
          session_id: sessionId,
          request_id: state?.turnId ?? null,
          logger_name: "sidecar",
          ...diagnosticContext,
        });
      } catch {
        /* 收集器故障不影响主流程 */
      }
      recordActivity("turn", "error", {
        session_id: sessionId,
        turn_id: state?.turnId,
        level: "error",
        message: errorMessage,
      });
      send("error", {
        ...(state ? { turn_id: state.turnId } : {}),
        code: errorCode,
        message: errorMessage,
        trace_id: traceId,
        category,
        diagnostic: diagnosticContext,
        // MOD-1：降级后仍失败（如免费池 429）时，error 是这一轮最后一条事件，
        // done 永远不会来——降级摘要必须跟着 error 一起发，否则"为什么换成
        // 这个模型"在界面上彻底不可见。
        ...(state?.modelFallback ? { model_fallback: state.modelFallback } : {}),
      });
      return;
    }

    case "ask_user": {
      // 审批风暴保护：模型被拒后原样重试同一次调用，会让用户面对几十张一样的
      // 审批卡（实测「查询工作区在哪里」可连发十几张）。这里按两个维度刹车：
      //   1) 同一 (tool + input) 的审批 ≥3 次 → 判定为循环，直接停轮；
      //   2) 单轮审批总数 >8 → 停轮。
      // 普通询问（qa / *_choice）不计数，也不受影响。
      if (payload.mode === "approval" && state) {
        const signature = `${String(payload.tool_name ?? "")}:${JSON.stringify(payload.tool_input ?? {})}`;
        const seen = (state.approvalSignatures.get(signature) ?? 0) + 1;
        state.approvalSignatures.set(signature, seen);
        state.approvalCount += 1;
        if (seen >= 3 || state.approvalCount > 8) {
          recordActivity("turn", "approval_loop", {
            session_id: sessionId,
            turn_id: state.turnId,
            level: "error",
            message: `审批循环：${String(payload.tool_name ?? "工具")} 重复请求 ${seen} 次`,
          });
          send("error", {
            turn_id: state.turnId,
            code: "APPROVAL_LOOP",
            message: seen >= 3
              ? `Agent 反复请求同一个工具调用（${String(payload.tool_name ?? "工具")}），已停止本轮。可切换权限模式后重试。`
              : "本轮审批请求过多，已停止本轮。可切换权限模式后重试。",
            trace_id: crypto.randomUUID().replace(/-/g, ""),
            category: "agent",
            diagnostic: { tool_name: payload.tool_name ?? null, repeats: seen, approval_count: state.approvalCount },
          });
          void hub.callRpc("cancel", { session_id: sessionId });
          return;
        }
      }
      send("ask_user", payload);
      return;
    }

    case "answer": {
      if (state) state.finalAnswer = String(payload.content ?? "");
      const usage = payload.usage !== null && typeof payload.usage === "object"
        ? payload.usage as Record<string, unknown>
        : null;
      const requestIndex = state ? ++state.requestCount : null;
      const requestModel = String(payload.model ?? state?.modelName ?? "") || null;
      const requestProvider = String(payload.provider ?? state?.providerId ?? "") || null;
      const durationMs = typeof payload.request_duration_ms === "number" && Number.isFinite(payload.request_duration_ms)
        ? Math.max(0, payload.request_duration_ms)
        : null;
      const reportedCache = usage && typeof usage.cacheRead === "number" && Number.isFinite(usage.cacheRead) && usage.cacheRead >= 0 && typeof usage.cacheWrite === "number" && Number.isFinite(usage.cacheWrite) && usage.cacheWrite >= 0;
      const cacheStatus: LlmCacheStatus = reportedCache
        ? "observed"
        : state?.cacheStatus ?? "unknown";
      if (state) state.modelUsageRequests.push({ usage, durationMs, cacheStatus });
      try {
        const recorded = recordLlmUsageCall({
          sessionId,
          turnId: state?.turnId ?? null,
          requestIndex,
          kind: "model_request",
          usageSource: "pi_message_end",
          provider: requestProvider,
          model: requestModel,
          usage,
          priceStatus: state?.priceStatus ?? "unknown",
          cacheStatus,
          requestShapeHash: typeof payload.request_shape_hash === "string" ? payload.request_shape_hash : null,
          prefixFingerprint: typeof payload.prefix_fingerprint === "string" ? payload.prefix_fingerprint : null,
          fingerprintEpoch: typeof payload.fingerprint_epoch === "string" ? payload.fingerprint_epoch : null,
          durationMs,
        });
        if (recorded.inserted) getMetrics().recordLlmUsageRequest(requestModel ?? "unknown", usage, durationMs, {
          kind: "model_request",
          cacheStatus,
        });
      } catch (error) {
        console.warn(`[llm-usage] failed to record model request: ${String(error)}`);
      }
      return;
    }

    case "llm_usage": {
      const usage = payload.usage !== null && typeof payload.usage === "object"
        ? payload.usage as Record<string, unknown>
        : null;
      if (payload.kind === "model_request") {
        const reportedCache = usage && typeof usage.cacheRead === "number" && Number.isFinite(usage.cacheRead) && usage.cacheRead >= 0 && typeof usage.cacheWrite === "number" && Number.isFinite(usage.cacheWrite) && usage.cacheWrite >= 0;
        const cacheStatus: LlmCacheStatus = reportedCache ? "observed" : payload.cache_status === "catalog" ? "catalog" : "unknown";
        const durationMs = typeof payload.request_duration_ms === "number" && Number.isFinite(payload.request_duration_ms)
          ? Math.max(0, payload.request_duration_ms)
          : null;
        const provider = typeof payload.provider === "string" ? payload.provider : null;
        const model = typeof payload.model === "string" ? payload.model : null;
        try {
          const recorded = recordLlmUsageCall({
            sessionId,
            turnId: null,
            kind: "model_request",
            usageSource: "pi_message_end",
            provider,
            model,
            usage,
            priceStatus: payload.price_status === "catalog_estimate" ? "catalog_estimate" : "unknown",
            cacheStatus,
            requestShapeHash: typeof payload.request_shape_hash === "string" ? payload.request_shape_hash : null,
            prefixFingerprint: typeof payload.prefix_fingerprint === "string" ? payload.prefix_fingerprint : null,
            fingerprintEpoch: typeof payload.fingerprint_epoch === "string" ? payload.fingerprint_epoch : null,
            durationMs,
          });
          if (recorded.inserted) getMetrics().recordLlmUsageRequest(model ?? "unknown", usage, durationMs, {
            kind: "model_request",
            cacheStatus,
          });
        } catch (error) {
          console.warn(`[llm-usage] failed to record hidden model request: ${String(error)}`);
        }
        forwardLlmUsage(send, payload, state?.turnId ?? null);
        return;
      }
      if (payload.kind !== "cache_warm") return;
      const reportedCache = usage && typeof usage.cacheRead === "number" && Number.isFinite(usage.cacheRead) && usage.cacheRead >= 0 && typeof usage.cacheWrite === "number" && Number.isFinite(usage.cacheWrite) && usage.cacheWrite >= 0;
      const cacheStatus: LlmCacheStatus = reportedCache ? "observed" : payload.cache_status === "catalog" ? "catalog" : "unknown";
      const occurredAt = typeof payload.occurred_at === "string" && Number.isFinite(Date.parse(payload.occurred_at))
        ? new Date(payload.occurred_at)
        : undefined;
      try {
        const recorded = recordLlmUsageCall({
          sessionId,
          sourceEntryId: typeof payload.usage_entry_id === "string" ? `${sessionId}:${payload.usage_entry_id}` : null,
          turnId: state?.turnId ?? null,
          kind: "cache_warm",
          usageSource: "pi_usage_entry",
          provider: typeof payload.provider === "string" ? payload.provider : null,
          model: typeof payload.model === "string" ? payload.model : null,
          usage,
          priceStatus: payload.price_status === "catalog_estimate" ? "catalog_estimate" : "unknown",
          cacheStatus,
          occurredAt,
        });
        if (recorded.inserted) getMetrics().recordLlmUsageRequest(String(payload.model ?? "unknown"), usage, null, {
          kind: "cache_warm",
          cacheStatus,
        });
      } catch (error) {
        console.warn(`[llm-usage] failed to record cache warm usage: ${String(error)}`);
      }
      forwardLlmUsage(send, payload, null);
      return;
    }

    case "done": {
      if (!state) return; // 无活跃回合：吞掉（兼容补发的 idle done 不下发前端）
      await finishTurn(hub, sessionId, state);
      return;
    }

    default: {
      // 其余事件透传（ask_user/context_*/thinking_*/retry_*/notice/plan_*/goal_updated…）
      send(event.type, payload);
    }
  }
}

/** done 到达 → 闭合回合（Python _handle_turn_result 成功/取消路径直译）。 */
async function finishTurn(hub: ChatWsHub, sessionId: string, state: TurnState): Promise<void> {
  deleteTurnState(sessionId);
  deleteTaskBriefState(sessionId);

  if (state.cancelled) {
    hub.broadcast(sessionId, { type: "done", payload: { turn_id: state.turnId, cancelled: true } });
    recordActivity("turn", "turn_cancelled", {
      session_id: sessionId,
      turn_id: state.turnId,
      message: "对话轮次被取消",
    });
    return;
  }

  if (state.finalAnswer) {
    hub.broadcast(sessionId, {
      type: "answer",
      payload: {
        turn_id: state.turnId,
        content: state.finalAnswer,
        // 实际产出这句话的模型（fallback 池里可能不是会话默认模型）。
        // 此前只发 content，客户端无从得知"是谁回的"，用量脚注只能猜。
        ...(state.modelName ? { model: state.modelName } : {}),
        ...(state.providerId ? { provider: state.providerId } : {}),
      },
    });
    // IDEMPOTENCY-001：turn 成功后才登记幂等 id（失败轮次可重试）
    if (state.clientMsgId) {
      const ids = hub.seenClientMsgIds.get(sessionId) ?? [];
      if (!ids.includes(state.clientMsgId)) {
        ids.push(state.clientMsgId);
        // STABILITY-008：环形上限，防长会话无界增长（幂等窗口 200 条足够）
        if (ids.length > 200) ids.splice(0, ids.length - 200);
        hub.seenClientMsgIds.set(sessionId, ids);
      }
    }
  }

  // ── 上下文用量（CTX-USAGE-001）──
  //
  // **优先用引擎的权威值**（`session.getContextUsage()` → RPC get_context_usage），
  // 只在引擎返回"不可知"时回落到字符估算。
  //
  // 此前只有估算：后端拿 get_messages 自己按"字符数/2"算——中文场景下这个比例
  // 与真实分词差得很远，用户看到的上下文环与"快满了会压缩"的提示其实不是
  // 引擎认为的数字。回落路径保留，因为压缩后到下一次 assistant 响应前，
  // 引擎有意返回 null（官方语义）。
  let contextUsage: ReturnType<typeof calculateContextUsage> | null = null;
  try {
    const engineUsage = await hub.callRpc("get_context_usage", { session_id: sessionId });
    if (engineUsage.ok) {
      const payload = engineUsage.result as {
        usage?: { tokens?: number | null; contextWindow?: number | null; percent?: number | null } | null;
        known?: boolean;
      };
      const u = payload.usage;
      if (payload.known && u && typeof u.tokens === "number") {
        const window = typeof u.contextWindow === "number" && u.contextWindow > 0
          ? u.contextWindow
          : (state.maxTokens ?? 0);
        contextUsage = calculateContextUsage([], "", {
          maxTokens: window,
          modelName: state.modelName,
        });
        // 用引擎的 tokens 覆盖估算值，其余字段沿用同一形状（前端只认这个形状）。
        contextUsage.estimated_tokens = Math.round(u.tokens);
        contextUsage.percentage = window > 0 ? Math.min(100, Math.round((u.tokens / window) * 1000) / 10) : 0;
      }
    }
  } catch {
    /* 引擎不可知时走下面的估算 */
  }
  if (!contextUsage) {
    let messages: Array<Record<string, unknown>> = [];
    try {
      const result = await hub.callRpc("get_messages", { session_id: sessionId, limit: 200 });
      if (result.ok) messages = (result.result as { messages?: Array<Record<string, unknown>> }).messages ?? [];
    } catch {
      /* 用量估算失败不阻断 done */
    }
    contextUsage = calculateContextUsage(messages, "", {
      maxTokens: state.maxTokens,
      modelName: state.modelName,
    });
  }
  const modelRequests = state.modelUsageRequests;
  if (modelRequests.length > 0) {
    const number = (usage: Record<string, unknown> | null, key: string): number | null => {
      const value = usage?.[key];
      return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
    };
    const allTokensReported = modelRequests.every((request) =>
      number(request.usage, "input") !== null && number(request.usage, "output") !== null,
    );
    const allCacheObserved = modelRequests.every((request) =>
      request.cacheStatus !== "unknown" && number(request.usage, "input") !== null && number(request.usage, "cacheRead") !== null && number(request.usage, "cacheWrite") !== null,
    );
    const inputTokens = modelRequests.reduce((sum, request) => sum + (number(request.usage, "input") ?? 0), 0);
    const outputTokens = modelRequests.reduce((sum, request) => sum + (number(request.usage, "output") ?? 0), 0);
    const cacheReadTokens = modelRequests.reduce((sum, request) => sum + (number(request.usage, "cacheRead") ?? 0), 0);
    const cacheWriteTokens = modelRequests.reduce((sum, request) => sum + (number(request.usage, "cacheWrite") ?? 0), 0);
    const hasAnyTokenUsage = modelRequests.some((request) => request.usage !== null);
    const turnDurationMs = Math.max(0, performance.now() - state.startedAt);
    Object.assign(contextUsage as unknown as Record<string, unknown>, {
      model_request_count: modelRequests.length,
      usage_status: allTokensReported ? "reported" : hasAnyTokenUsage ? "partial" : "missing",
      input_tokens: allTokensReported ? inputTokens : null,
      output_tokens: allTokensReported ? outputTokens : null,
      cache_read_tokens: allCacheObserved ? cacheReadTokens : null,
      cache_write_tokens: allCacheObserved ? cacheWriteTokens : null,
      cache_hit_rate: allCacheObserved && inputTokens + cacheReadTokens > 0
        ? cacheReadTokens / (inputTokens + cacheReadTokens)
        : null,
      latency_ms: turnDurationMs,
      output_speed: allTokensReported ? outputTokens / Math.max(0.1, turnDurationMs / 1000) : null,
    });
  }

  hub.broadcast(sessionId, {
    type: "done",
    payload: {
      turn_id: state.turnId,
      context_usage: contextUsage,
      // UX-EMPTY-001：空回复标记
      empty: !state.finalAnswer,
      // MOD-1：开轮时的降级广播可能落在断线窗口里，结算时补一次，
      // 让前端无论如何都能说明"这条回复用的是哪个渠道"。
      ...(state.modelFallback ? { model_fallback: state.modelFallback } : {}),
    },
  });

  if (state.finalAnswer) {
    setTaskReviewState(sessionId, { turnId: state.turnId, answer: state.finalAnswer });
    hub.broadcast(sessionId, {
      type: "task_review_update",
      payload: { status: "available", turn_id: state.turnId, answer: state.finalAnswer.slice(0, 1200) },
    });
  }

  // MEMORY-EVENTS-001：done 之后批量合成 memory 事件流（顺序契约）
  if (state.memoryActivity.length > 0) {
    const doneTurnId = state.turnId;
    hub.broadcast(sessionId, { type: "memory_start", payload: { turn_id: doneTurnId } });
    for (const act of state.memoryActivity) {
      if (act.kind === "start") {
        hub.broadcast(sessionId, {
          type: "memory_tool_start",
          payload: { turn_id: doneTurnId, tool_name: act.tool_name ?? "", input: act.input ?? "" },
        });
      } else if (act.kind === "end") {
        hub.broadcast(sessionId, {
          type: "memory_tool_end",
          payload: { turn_id: doneTurnId, tool_name: act.tool_name ?? "", output: act.output ?? "", elapsed: act.elapsed ?? 0 },
        });
      } else if (act.kind === "error") {
        hub.broadcast(sessionId, {
          type: "memory_tool_error",
          payload: { turn_id: doneTurnId, tool_name: act.tool_name ?? "", error: act.error ?? "" },
        });
      }
    }
    hub.broadcast(sessionId, { type: "memory_done", payload: { turn_id: doneTurnId } });
  }

  recordActivity("turn", "turn_end", {
    session_id: sessionId,
    turn_id: state.turnId,
    // PERF-ACTIVITY-001：完整回复只保留摘要
    message: (state.finalAnswer || "(本轮无最终回复)").slice(0, 500),
    payload: { context_usage: contextUsage },
  });
}
