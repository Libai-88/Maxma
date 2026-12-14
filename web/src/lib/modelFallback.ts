/**
 * lib/modelFallback.ts — 降级事件（model_fallback）的结构化读取。
 *
 * 事件载荷来自后端广播，字段是 unknown；这里负责校验成 UI 能直接用的三段：
 * 原渠道 / 新渠道 / 原因。缺关键字段就返回 null，调用方退回纯文本通知，
 * 不至于为一条坏数据渲染出空标题的卡。
 */
export interface ChannelRef {
  providerId: string
  model: string
  label: string
}

export interface ModelFallbackData {
  from: ChannelRef
  to: ChannelRef
  reason: string
}

function asChannel(value: unknown): ChannelRef | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const providerId = typeof raw.provider_id === 'string' ? raw.provider_id : ''
  const model = typeof raw.model === 'string' ? raw.model : ''
  if (!providerId || !model) return null
  return {
    providerId,
    model,
    label: typeof raw.label === 'string' && raw.label.trim() ? raw.label : providerId,
  }
}

export function readModelFallback(data: Record<string, unknown> | undefined | null): ModelFallbackData | null {
  if (!data) return null
  const from = asChannel(data.from)
  const to = asChannel(data.to)
  if (!from || !to) return null
  return { from, to, reason: typeof data.reason === 'string' ? data.reason : '' }
}