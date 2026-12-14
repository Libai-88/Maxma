/**
 * types/chat/usage.ts — 用量与上下文事件（R13 体量拆分，纯搬家）。
 *
 * 引擎用量（PiUsage / llm_usage）、单轮用量汇总（TurnUsage）、
 * 限流细节与上下文压缩事件都在这里。字段名与 pi 官方 usage 逐字对齐，
 * 不要按 OpenAI 的 `prompt_tokens` 那套猜。
 */

import type { ContextUsage } from '../misc'

/**
 * pi 的 Usage 形状（官方 message.usage）。字段名与引擎逐字对齐：
 * `input` / `output` / `cacheRead` / `cacheWrite`，不要按 OpenAI 的
 * `prompt_tokens` 那套猜。后端 llm-usage-ledger 也按同一组键落库。
 */
export interface PiUsage {
  input?: number
  output?: number
  cacheRead?: number
  cacheWrite?: number
  total?: number
  cost?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; total?: number }
}

/**
 * 引擎派生用量事件（`MAXMA_ENGINE_WS_EVENTS` 里的 `llm_usage`）。
 *
 * 两种 kind：
 *   - `model_request`：一次真实模型请求结束（bridge 从 message_end 派生），
 *     带 provider/model/时长/缓存与价格状态；
 *   - `cache_warm`：pi 的 usage entry（kind=cache_warm），不进对话上下文，
 *     但确实施了缓存读取 token。
 *
 * 此前它既不在 `ServerEvent` 联合、也不在 `SERVER_EVENT_HANDLER_TYPES`，
 * 前端入口守卫只在控制台 warn 一句就丢掉——于是「每轮用了多少 token、
 * 走的哪个模型、缓存命没命中」在对话里完全不可见（只有指标页的聚合）。
 */
export interface LlmUsageEvent {
  type: 'llm_usage'
  payload: {
    kind: 'model_request' | 'cache_warm'
    usage_source?: string
    usage_entry_id?: string | null
    occurred_at?: string | null
    usage?: PiUsage | null
    provider?: string | null
    model?: string | null
    request_duration_ms?: number | null
    price_status?: 'catalog_estimate' | 'unknown' | string | null
    cache_status?: 'observed' | 'unknown' | string | null
    request_shape_hash?: string | null
    prefix_fingerprint?: string | null
    fingerprint_epoch?: number | null
  }
}

/** 单轮对话的用量（由 llm_usage / answer 事件累加得出）。 */
export interface TurnUsage {
  provider: string | null
  model: string | null
  inputTokens: number | null
  outputTokens: number | null
  cacheReadTokens: number | null
  cacheWriteTokens: number | null
  /** 最后一次请求的耗时；多请求轮次取最后一次（它是产出最终回答的那次）。 */
  durationMs: number | null
  cacheStatus: 'observed' | 'unknown' | null
  priceStatus: 'catalog_estimate' | 'unknown' | null
  /** 本轮内真实模型请求数（fallback / 多步会产生多次）。 */
  requests: number
  /** 本轮内缓存预热次数与它们的缓存读取 token，单独计数（不进命中率）。 */
  warmCalls: number
}

export interface RateLimitDetails {
  retry_after: number
  limit: number
  remaining: number
}

/** UNIMPLEMENTED (B4): 独立 context_usage WS 事件无发射端 —— 用量只通过
 * done.payload.context_usage 内嵌 + REST GET 达前端。useChat 有处理分支但永不触发。 */
export interface ContextUsageEvent {
  type: 'context_usage'
  payload: ContextUsage
}

/** 会话上下文压缩事件。
 * A3 接通：sidecar auto_compaction_end → context_compressed（auto 压缩时实时推送）。
 * 手动压缩经 REST 返回，不产此 WS 事件。payload 部分字段（removed_count/after_tokens）
 * auto_compaction_end 未携带 → undefined；前端已防御。 */
export interface ContextCompressedEvent {
  type: 'context_compressed'
  payload: {
    compressed: boolean
    removed_count?: number
    summary_preview?: string
    before_tokens?: number
    after_tokens?: number
    /** 压缩前/后上下文占比（0-1 浮点数） */
    context_usage_before?: number
    context_usage_after?: number
  }
}

/** 压缩触发原因。
 * 'manual' 来自 pi 的 compaction_start 事件（见
 * bun-backend/node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.d.ts:61
 * `reason: "manual" | "threshold" | "overflow"`）。
 * 注：sidecar 的 kernel/events.ts 目前把未知取值钳成 'threshold'，所以 'manual'
 * 暂时不会真的到达前端；类型先补齐，避免钳位放开后前端按 undefined 渲染文案。
 * 'idle' / 'incomplete' 为上一代引擎（OMP）取值，保留以兼容历史转录。 */
export type CompactionReason = 'manual' | 'threshold' | 'overflow' | 'idle' | 'incomplete'
export type CompactionAction = 'context-full' | 'handoff' | 'shake' | 'snapcompact'

export interface ContextCompressingEvent {
  type: 'context_compressing'
  payload: { reason: CompactionReason; action: CompactionAction }
}
