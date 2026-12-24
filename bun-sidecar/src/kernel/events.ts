/**
 * kernel/events.ts — pi AgentSessionEvent → Maxma WS 事件映射（阶段一 §6.2 任务 1）。
 *
 * 词表严格对齐 docs/contracts/ws-events.md §3.1；pi 侧事件形状来自官方类型：
 *   - core:  @earendil-works/pi-agent-core AgentEvent（message_update / tool_execution 系列 / message_end…）
 *   - 扩展:  pi-coding-agent AgentSessionEvent（agent_settled / compaction 系列 / auto_retry 系列 / queue_update…）
 *
 * 与 OMP 版（src/events.ts）的三处语义差异（均为官方语义，非自创）：
 *   1. done 改由 agent_settled 触发——官方文档：agent_end 后自动重试/排队任务
 *      仍可能继续，agent_settled 才是"不会再继续"的终态。
 *   2. 压缩事件名：pi 为 compaction_start/compaction_end（OMP 为 auto_compaction_*）；
 *      pi 无 action/skipped 字段，按契约默认值填充。
 *   3. OMP 专有事件（goal_updated/todo_reminder/irc_message/sub_session_created 等）
 *      在 pi 中不存在，不映射（显式 null）。
 *   auto_retry_start/end 与 OMP 同名同字段，直接映射。
 */

import { MAXMA_COMPACTION_REASONS_WS } from "./pi-contract";

/** 与 src/state.ts DoneGuard 结构等价（kernel 不依赖 OMP state）。 */
export interface PiDoneGuard {
  done: boolean;
}

/** Maxma WS 事件的最小形状（kernel 不依赖 rpc-types）。 */
export interface MaxmaEventLike {
  type: string;
  payload: Record<string, unknown>;
}

/**
 * 工具执行耗时测算（与 OMP 版 toolStartTimestamps 同语义，kernel 自持）。
 *
 * 这个 map 是**模块级**的，只在 tool_execution_end 里按 id 删除。以下路径会让条目永久滞留：
 * 工具中途崩溃、会话被中断/切走、上游丢了一个 end 事件。侧车进程长驻并连续服务多个会话，
 * 于是它成了一个只增不减的跨会话增长点——同一进程里跑多个测试文件时，残留时间戳
 * 甚至会把后一个会话的 elapsed 算成"从上次 start 到现在"（实测快照 0 → 8）。
 * 正常路径（start → end 配对）仍然精确；这里只加一个容量上限兜底，保证内存有界。
 */
const TOOL_START_LIMIT = 512;
const toolStartTimestamps = new Map<string, number>();

/** 结构化工具结果的体积上限：超出时省略 `tool_data`，由前端回退到文本输出。 */
const MAX_TOOL_DATA_JSON_LEN = 200_000;

/**
 * 提取工具结果里的 `details` 供前端结构化展示（仅普通对象）。
 * 不可序列化或体积超限时返回 undefined，避免超大对象进入事件流。
 */
function extractToolData(result: unknown): Record<string, unknown> | undefined {
  if (!result || typeof result !== "object") return undefined;
  const details = (result as { details?: unknown }).details;
  if (!details || typeof details !== "object" || Array.isArray(details)) return undefined;
  try {
    const serialized = JSON.stringify(details);
    if (!serialized || serialized.length > MAX_TOOL_DATA_JSON_LEN) return undefined;
  } catch {
    return undefined;
  }
  return details as Record<string, unknown>;
}

interface PiMessageLike {
  role?: string;
  content?: string | Array<{ type?: string; text?: string }>;
  provider?: string;
  model?: string;
  stopReason?: string;
  errorMessage?: string;
  message?: string;
  /** pi.Extension 的自定义消息：customType + display 控制是否进入 UI。 */
  customType?: string;
  display?: boolean;
  details?: unknown;
}

/** 从消息 content 提取纯文本（与 OMP 版 message_end 处理一致）。 */
function extractText(msg?: PiMessageLike): string {
  if (!msg?.content) return "";
  if (typeof msg.content === "string") return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content
      .filter((b): b is { type: string; text: string } => b?.type === "text")
      .map((b) => b.text)
      .join("");
  }
  return "";
}

/**
 * WS 契约的 compaction reason 取值域——唯一来源是 `pi-contract.ts`。
 *
 * 此前这里手抄了一份 `["threshold","overflow","idle","incomplete"]`，**漏了 pi 会发的
 * `manual`**：未知值一律被下面的 `?? "threshold"` 兜住，于是「用户手动压缩」在 UI 上
 * 被静默误报成「阈值触发」。引擎加一个 reason 就复现一次，所以清单不许在此处重抄。
 */
const COMPACTION_REASONS: readonly string[] = MAXMA_COMPACTION_REASONS_WS;

export function mapPiAgentEventToMaxma(
  event: unknown,
  guard?: PiDoneGuard | null,
  requestDurationMs?: number | null,
  accounting?: {
    priceStatus: "catalog_estimate" | "unknown";
    cacheStatus: "catalog" | "unknown";
    requestTelemetry?: { requestShapeHash: string | null; prefixFingerprint: string | null; fingerprintEpoch: string } | null;
  },
): MaxmaEventLike | null {
  const e = event as { type?: string } & Record<string, any>;
  const type = e?.type;
  if (!type) return null;

  // ── 流式输出（message_update.assistantMessageEvent，官方 AssistantMessageEvent）──
  if (type === "message_update") {
    const ae = e.assistantMessageEvent as
      | { type?: string; delta?: string; content?: string; error?: PiMessageLike }
      | undefined;
    if (!ae?.type) return null;

    if (ae.type === "text_delta") {
      return { type: "token", payload: { token: ae.delta ?? "" } };
    }
    if (ae.type === "thinking_start") {
      return { type: "thinking_start", payload: {} };
    }
    if (ae.type === "thinking_delta") {
      return { type: "thinking_delta", payload: { delta: ae.delta ?? "" } };
    }
    if (ae.type === "thinking_end") {
      return { type: "thinking_end", payload: { content: ae.content ?? "" } };
    }
    // 官方 error 事件：error 字段为 AssistantMessage，文本在 content blocks 中
    if (ae.type === "error") {
      return {
        type: "error",
        payload: {
          code: "AGENT_ERROR",
          message: ae.error?.errorMessage || ae.error?.message || extractText(ae.error) || "Unknown agent error",
        },
      };
    }
    // start/text_start/text_end/toolcall_* /done：执行数据由 tool_execution_* 事件
    // 承载（与 OMP 版相同——跳过预执行 toolcall 事件避免重复/空名事件）
    return null;
  }

  // ── 工具执行 ──
  if (type === "tool_execution_start") {
    if (e.toolCallId) {
      toolStartTimestamps.set(e.toolCallId, Date.now());
      // 超限时淘汰最早插入的一条（Map 保留插入顺序）——见 TOOL_START_LIMIT 的说明。
      while (toolStartTimestamps.size > TOOL_START_LIMIT) {
        const oldest = toolStartTimestamps.keys().next();
        if (oldest.done) break;
        toolStartTimestamps.delete(oldest.value);
      }
    }
    return {
      type: "tool_start",
      payload: {
        tool_name: e.toolName ?? "",
        // 工具调用的唯一标识：前端据此把 ask_user 审批挂到**具体那一次**调用上。
        // 只按工具名匹配时，同一轮里两次 bash 的审批会互相覆盖（见 useChat 注释）。
        ...(typeof e.toolCallId === "string" && e.toolCallId ? { tool_call_id: e.toolCallId, run_id: e.toolCallId } : {}),
        // NEST-001：工具通过 `ctx.executeTool()` 发起的子调用带 parentToolCallId。
        // 不透传的话前端只渲染顶层工具，子调用完全不可见（pi 的 codemode / 复合工具
        // 都会走这条路径）。
        ...(typeof e.parentToolCallId === "string" && e.parentToolCallId ? { parent_tool_call_id: e.parentToolCallId } : {}),
        input: JSON.stringify(e.args ?? {}),
      },
    };
  }

  if (type === "tool_execution_update") {
    return {
      type: "tool_update",
      payload: {
        tool_name: e.toolName ?? "",
        ...(typeof e.toolCallId === "string" && e.toolCallId ? { tool_call_id: e.toolCallId, run_id: e.toolCallId } : {}),
        ...(typeof e.parentToolCallId === "string" && e.parentToolCallId ? { parent_tool_call_id: e.parentToolCallId } : {}),
        partial_result: typeof e.partialResult === "string"
          ? e.partialResult
          : JSON.stringify(e.partialResult ?? ""),
      },
    };
  }

  if (type === "tool_execution_end") {
    const startMs = e.toolCallId ? toolStartTimestamps.get(e.toolCallId) : undefined;
    if (e.toolCallId) toolStartTimestamps.delete(e.toolCallId);
    const elapsed = startMs !== undefined ? Math.round((Date.now() - startMs) / 1000) : 0;
    if (e.isError === true) {
      return {
        type: "tool_error",
        payload: {
          tool_name: e.toolName ?? "",
          ...(typeof e.toolCallId === "string" && e.toolCallId ? { tool_call_id: e.toolCallId, run_id: e.toolCallId } : {}),
          ...(typeof e.parentToolCallId === "string" && e.parentToolCallId ? { parent_tool_call_id: e.parentToolCallId } : {}),
          error: JSON.stringify(e.result ?? {}),
          elapsed,
        },
      };
    }
    const toolData = extractToolData(e.result);
    return {
      type: "tool_end",
      payload: {
        tool_name: e.toolName ?? "",
        ...(typeof e.toolCallId === "string" && e.toolCallId ? { tool_call_id: e.toolCallId, run_id: e.toolCallId } : {}),
        ...(typeof e.parentToolCallId === "string" && e.parentToolCallId ? { parent_tool_call_id: e.parentToolCallId } : {}),
        output: JSON.stringify(e.result ?? {}),
        elapsed,
        ...(toolData ? { tool_data: toolData } : {}),
      },
    };
  }

  // ── 回答（message_end 携带权威完成消息）──
  if (type === "message_end") {
    const message = e.message as PiMessageLike & { usage?: Record<string, unknown> };
    // 扩展自定义消息：participates in LLM context，但只有 display:true 才应进入 UI。
    // 单独映射，不能当成 assistant answer（否则会把扩展文本伪装成模型回答）。
    if (message?.role === "custom") {
      if (message.display === false) return null;
      return {
        type: "custom_message",
        payload: {
          custom_type: message.customType ?? "extension",
          content: extractText(message),
        },
      };
    }
    if (message?.role && message.role !== "assistant") return null;
    if (message?.stopReason === "error") {
      return {
        type: "error",
        payload: {
          code: "AGENT_ERROR",
          message: message.errorMessage || message.message || extractText(message) || "Unknown agent error",
        },
      };
    }
    const usage = message?.usage;
    return {
      type: "answer",
      payload: {
        content: extractText(message),
        usage: usage && typeof usage === "object" ? usage : null,
        provider: message?.provider ?? null,
        model: message?.model ?? null,
        request_duration_ms: requestDurationMs ?? null,
        request_shape_hash: accounting?.requestTelemetry?.requestShapeHash ?? null,
        prefix_fingerprint: accounting?.requestTelemetry?.prefixFingerprint ?? null,
        fingerprint_epoch: accounting?.requestTelemetry?.fingerprintEpoch ?? null,
      },
    };
  }

  // Pi 将缓存预热记为不进入对话上下文的 UsageEntry；作为独立用量写入账本。
  if (type === "entry_appended") {
    const entry = e.entry as Record<string, any> | undefined;
    if (entry?.type === "usage" && entry.kind === "cache_warm") {
      return {
        type: "llm_usage",
        payload: {
          kind: "cache_warm",
          usage_source: "pi_usage_entry",
          usage_entry_id: entry.id ?? null,
          occurred_at: entry.timestamp ?? null,
          provider: entry.provider ?? null,
          model: entry.model ?? null,
          usage: entry.usage ?? null,
          price_status: accounting?.priceStatus ?? "unknown",
          cache_status: accounting?.cacheStatus ?? "unknown",
        },
      };
    }
  }

  // ── 回合终态：agent_settled（官方：不会再自动继续）→ done ──
  if (type === "agent_settled") {
    if (guard?.done) return null; // DONE-DUP-001：cancel/超时已发过 done
    if (guard) guard.done = true;
    return { type: "done", payload: {} };
  }

  // agent_end（pi 语义：单次底层运行结束，重试/排队后可能继续）→ 不发 done
  if (type === "agent_end") {
    return null;
  }

  // ── 压缩（pi: compaction_start/compaction_end）──
  if (type === "compaction_start") {
    const reason = e.reason ?? "threshold";
    return {
      type: "context_compressing",
      payload: {
        reason: (COMPACTION_REASONS.includes(reason) ? reason : "threshold") as string,
        action: "context-full",
      },
    };
  }

  if (type === "compaction_end") {
    const result = e.result as { summary?: string; tokensBefore?: number; estimatedTokensAfter?: number } | undefined;
    return {
      type: "context_compressed",
      payload: {
        summary_preview: (result?.summary ?? "").slice(0, 200),
        before_tokens: result?.tokensBefore,
        after_tokens: result?.estimatedTokensAfter,
        action: "context-full",
        skipped: false,
        aborted: e.aborted ?? false,
        will_retry: e.willRetry ?? false,
        error_message: e.errorMessage,
      },
    };
  }

  // ── 自动重试（与 OMP 同名同字段，直接映射）──
  if (type === "auto_retry_start") {
    return {
      type: "retry_start",
      payload: {
        attempt: e.attempt ?? 0,
        max_attempts: e.maxAttempts ?? 0,
        delay_ms: e.delayMs ?? 0,
        error_message: e.errorMessage ?? "",
      },
    };
  }

  if (type === "auto_retry_end") {
    return {
      type: "retry_end",
      payload: {
        success: e.success ?? false,
        attempt: e.attempt ?? 0,
        final_error: e.finalError,
      },
    };
  }

  // ── 排队中的消息（QUEUE-001）──
  //
  // pi 允许运行中继续发消息：`steer` 在下一次 LLM 调用前插入，`followUp` 等本轮
  // 全部做完再投递。两者都排队，`queue_update` 每次给**完整快照**。
  //
  // 此前 Maxma 完全不消费它——用户连发几条「立即调整」后，界面上看不到排队中
  // 还有几条、内容是什么，只能等它们依次生效，像"消息丢了"。
  if (type === "queue_update") {
    const textOf = (items: unknown): string[] =>
      Array.isArray(items)
        ? items.map((it) => {
            if (typeof it === "string") return it;
            const obj = it as { text?: unknown; message?: unknown } | null;
            const raw = obj?.text ?? obj?.message;
            return typeof raw === "string" ? raw : "";
          }).filter((s) => s.length > 0)
        : [];
    return {
      type: "queue_update",
      payload: {
        steering: textOf((e as { steering?: unknown }).steering),
        follow_up: textOf((e as { followUp?: unknown }).followUp),
      },
    };
  }

  // 其余 pi 事件（turn_*/message_start/entry_appended/session_info_changed/
  // thinking_level_changed/summarization_retry_scheduled…）
  // 无 Maxma 等价事件，显式忽略。
  return null;
}
