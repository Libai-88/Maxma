/**
 * types/misc.ts - 上下文窗口用量与内置工具清单。
 *
 * 从 `types/index.ts` 抽出(体量棘轮)。**纯类型搬家**,无运行时变化。
 *
 * `ContextUsage` 由 `chat-events.ts` 的 `ContextUsageEvent` 与
 * `hooks/chat/sessionEvents.ts`、`stores/chat.ts` 共同消费。
 */

// === 上下文窗口用量 ===

export interface BreakdownPart {
  key?: string
  label: string
  tokens: number
  count?: number  // 仅 messages 使用
}

export interface BreakdownGroup {
  total: number
  usage_percent: number
  parts: BreakdownPart[]
}

export interface TokenBreakdown {
  system_prompt: BreakdownGroup
  messages: BreakdownGroup
}

export interface ContextUsage {
  estimated_tokens?: number
  max_tokens: number
  percentage?: number
  message_count?: number
  model_name: string
  /** 兼容旧格式：由后端 context_compressed 事件映射 */
  current_tokens?: number
  usage_percent?: number
  breakdown?: TokenBreakdown
}


// === 内置工具 ===

export interface ToolInfo {
  name: string
  label?: string
  description: string
  category?: string
  builtin?: boolean
}

