import { useChatStore } from '@/stores/chat'

/** 模型参数面板（chat store 的 currentModel 等）。 */
export function ModelSettings() {
  const { currentModel } = useChatStore()
  return (
    <div className="flex flex-col gap-2 border-y border-[var(--nd-rule)] py-3 text-meta">
      <p className="text-muted-foreground">当前模型：{currentModel || '默认'}</p>
      <p className="text-muted-foreground">输出上限 / 温度由模型与 provider 决定（pi 不暴露为 per-prompt 参数）。</p>
      <p className="text-muted-foreground">思考强度在输入框底部直接切换，下一轮消息生效。</p>
    </div>
  )
}

/** 上下文用量取值归一：WS payload 是 snake_case、store 通道是 camelCase，两种都接。 */
export function contextWindowOf(usage: unknown): { used: number; window: number } {
  const u = (usage ?? {}) as Record<string, unknown>
  const num = (a: unknown, b: unknown) => {
    const v = typeof a === 'number' ? a : typeof b === 'number' ? b : 0
    return Number.isFinite(v) ? v : 0
  }
  return {
    used: num(u.estimated_tokens, u.estimatedTokens),
    window: num(u.max_tokens, u.maxTokens),
  }
}
