/**
 * kernel/bridge/subscribe.ts — pi 会话事件流订阅
 *
 * 从 kernel/bridge-pi.ts（902 行）按域搬出（R13 体量棘轮 D3）。逻辑逐字未改，
 * 只把 import 的相对根从 kernel/ 换成 bridge/；对外导出仍由 bridge-pi.ts 门面转出。
 */

import { randomUUID } from "node:crypto";
import {
  AgentSessionRuntime,
  SessionManager,
  getAgentDir,
  type AgentSessionRuntimeDiagnostic,
  type AgentSessionServices,
  type ExtensionCommandContextActions,
} from "@earendil-works/pi-coding-agent";
import type { AgentSession as PiAgentSession } from "@earendil-works/pi-coding-agent";

import { MAXMA_DEFAULT_PI_TOOLS, createMaxmaSession } from "../pi-session";
import { ensureBashOnPath, planFallbackTools } from "../shell-availability";
import { powershellFallbackNote, probeBash, probePowerShell } from "../shell-health";
import { createMaxmaApprovalGate, type MaxmaApprovalGate } from "../approval-gate";
import { createExtensionUiBridge, type ExtensionUiBridge } from "../extension-ui";
import { mapPiAgentEventToMaxma, type PiDoneGuard } from "../events";
import { nonEmptyStringList } from "../path-policy";
import { createRequestFingerprintEpoch, createRequestFingerprintSecret } from "../request-telemetry";

import { resolvePiModel, registerMaxmaModelCatalog, resolveMaxmaModelScope, type MaxmaModelCatalogEntry } from "../model";
import { loadPersonaSystemPrompt } from "../persona-prompt";
import { buildSessionCustomTools } from "../tools";
import { createSubagentTool, type SubagentLimits } from "../subagent";
import { normalizeDisabledExtensionIds } from "../extensions";
import { collectSessionDiagnostics } from "../session-diagnostics";
import { createSubmitPlanTool, rejectPendingPiPlansForSession, type PiPendingPlan } from "../plan";
import { emptyGoalState, restoreGoalState } from "../goal";

/**
 * 再导出：bun-backend 的 server.ts / routes/sessions.ts 需要这个类型来构造
 * hubPlans。此前它们直接 `import { type PiPendingPlan } from ".../bridge-pi"`，
 * 而 bridge-pi 只是**内部 import** 了它 —— 后端 tsc 因此报 TS2459（声明了但未导出）。
 */
export type { PiPendingPlan } from "../plan";
import type { MaxmaPermissionMode, MaxmaSessionOptions } from "../types";
import { MAXMA_PERMISSION_MODES } from "../pi-contract";
import { maxmaProjectRoot } from "../project-paths";
import { findPersistedSession, normalizeSessionId } from "../session-catalog";

// ── 共享类型与常量 ────────────────────────────────────────
// 已抽到 kernel/bridge/shared.ts（体量棘轮）。放在独立文件是为了打断类型环：
// bridge/*.ts 需要 PiSessionRecord，若类型留在这里就会形成
// bridge-pi → bridge/x → bridge-pi。
import { MAX_TOOL_CALLS_PER_TURN } from "./shared";
import type { PiBridgeDeps, PiBridgeIo, PiSessionRecord, RpcContext } from "./shared";
import {
  rpcModelAuthProviders,
  rpcModelAuthStatus,
  rpcModelLogin,
  rpcModelLogout,
} from "./model-auth";

/**
 * 订阅 pi 会话事件流：镜像 OMP 版 subscribeSession 的安全护栏
 * （TOOL-LOOP-GUARD-001 计数终止），映射走 kernel 事件桥。
 * Blocker（MaxmaBlocker 拒止锚）在 pi 引擎上的落点为官方 tool_call 钩子，
 * 于 §6.2 任务 3 接入；本版本 pi 会话暂无拒止锚拦截。
 */
export function subscribePiSession(
  sessionId: string,
  record: PiSessionRecord,
  io: PiBridgeIo,
): () => void {
  record.io = io;
  return record.session.subscribe((event: unknown) => {
    const out = record.io;
    const incoming = event as {
      type?: string;
      entry?: { type?: string; kind?: string };
      message?: { role?: string };
    };
    const eventType = incoming.type;
    const isAssistantMessage = incoming.message?.role === "assistant";
    const isCustomMessage = incoming.message?.role === "custom";
    const isAssistantEnd = eventType === "message_end" && isAssistantMessage;
    const isVisibleCustomEnd = eventType === "message_end" && isCustomMessage;
    const isCacheWarm = eventType === "entry_appended" && incoming.entry?.type === "usage" && incoming.entry.kind === "cache_warm";

    if (eventType === "message_start" && isAssistantMessage) {
      record.modelRequestStartedAt = performance.now();
      record.latestRequestTelemetry = null;
    }

    // Idle recap calls contribute to usage but must never leak generated content or tool events.
    if (record.suppressEvents) {
      if (!isAssistantEnd && !isCacheWarm) return;
      const durationMs = isAssistantEnd && record.modelRequestStartedAt !== null
        ? Math.max(0, performance.now() - record.modelRequestStartedAt)
        : null;
      const currentModel = record.session.model;
      const entry = incoming.entry as { provider?: string; model?: string } | undefined;
      const usageMetadataMatches = isCacheWarm && entry?.provider === currentModel?.provider && entry?.model === currentModel?.id;
      const mapped = mapPiAgentEventToMaxma(event, record.currentGuard, durationMs, {
        priceStatus: usageMetadataMatches ? record.modelPriceStatus : "unknown",
        cacheStatus: usageMetadataMatches ? record.modelCacheStatus : "unknown",
        requestTelemetry: isAssistantEnd ? record.latestRequestTelemetry : null,
      });
      if (mapped?.type === "answer") {
        out.sendEvent(sessionId, {
          type: "llm_usage",
          payload: {
            kind: "model_request",
            usage_source: "pi_message_end",
            usage: mapped.payload.usage ?? null,
            provider: mapped.payload.provider ?? null,
            model: mapped.payload.model ?? null,
            request_duration_ms: mapped.payload.request_duration_ms ?? null,
            price_status: record.modelPriceStatus,
            cache_status: record.modelCacheStatus,
            request_shape_hash: mapped.payload.request_shape_hash ?? null,
            prefix_fingerprint: mapped.payload.prefix_fingerprint ?? null,
            fingerprint_epoch: mapped.payload.fingerprint_epoch ?? null,
          },
        });
      } else if (mapped?.type === "llm_usage") {
        out.sendEvent(sessionId, mapped);
      }
      if (isAssistantEnd) {
        record.modelRequestStartedAt = null;
        record.latestRequestTelemetry = null;
      }
      return;
    }

    if (eventType === "message_end" && !isAssistantMessage && !isVisibleCustomEnd) return;
    if (eventType === "tool_execution_start") {
      record.toolCallCount += 1;
      if (record.toolCallCount > MAX_TOOL_CALLS_PER_TURN) {
        const guard = record.currentGuard;
        if (guard && !guard.done) {
          guard.done = true;
          out.sendEvent(sessionId, {
            type: "error",
            payload: {
              code: "TOOL_LOOP_LIMIT",
              message: `工具调用次数超过上限（${MAX_TOOL_CALLS_PER_TURN}），已终止本轮`,
            },
          });
          out.sendEvent(sessionId, { type: "done", payload: {} });
          void record.session.abort().catch(() => {});
        }
        return;
      }
    }
    const durationMs = isAssistantEnd && record.modelRequestStartedAt !== null
      ? Math.max(0, performance.now() - record.modelRequestStartedAt)
      : null;
    const currentModel = record.session.model;
    const entry = incoming.entry as { provider?: string; model?: string } | undefined;
    const usageMetadataMatches = isCacheWarm && entry?.provider === currentModel?.provider && entry?.model === currentModel?.id;
    const mapped = mapPiAgentEventToMaxma(event, record.currentGuard, durationMs, {
      priceStatus: usageMetadataMatches ? record.modelPriceStatus : "unknown",
      cacheStatus: usageMetadataMatches ? record.modelCacheStatus : "unknown",
      requestTelemetry: isAssistantEnd ? record.latestRequestTelemetry : null,
    });
    if (mapped) out.sendEvent(sessionId, mapped);
    if (isAssistantEnd) {
      record.modelRequestStartedAt = null;
      record.latestRequestTelemetry = null;
    }
  });
}
