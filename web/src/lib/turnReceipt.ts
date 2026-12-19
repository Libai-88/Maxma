import type { TurnUsage } from '@/types'

export interface TurnReceiptRow {
  label: string
  value: string
}

export interface TurnReceiptSummary {
  model: string
  headline: string[]
  rows: TurnReceiptRow[]
  note: string | null
  tokensReported: boolean
  ariaLabel: string
}

/** Token 数按阅读习惯压缩，明细里仍保留完整单位。 */
export function formatTokenCount(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—'
  if (value < 1_000) return String(value)
  if (value < 1_000_000) return `${(value / 1_000).toFixed(1)}K`
  return `${(value / 1_000_000).toFixed(2)}M`
}

/** 单轮耗时的三种粒度：毫秒、秒、分秒。 */
export function formatTurnDuration(value: number | null | undefined): string | null {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) return null
  if (value < 1_000) return `${Math.round(value)}ms`
  if (value < 60_000) return `${(value / 1_000).toFixed(1)}s`
  const totalSeconds = Math.round(value / 1_000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`
}

/** 摘要只认模型短名；完整 provider / model 留在收据明细。 */
export function turnModelLabel(usage: Pick<TurnUsage, 'provider' | 'model'>): string {
  const model = usage.model?.trim()
  if (model) {
    const parts = model.split('/').filter(Boolean)
    return parts[parts.length - 1] || model
  }
  return usage.provider?.trim() || '本轮'
}

export function buildTurnReceipt(usage: TurnUsage): TurnReceiptSummary {
  const inputTokens = usage.inputTokens ?? null
  const outputTokens = usage.outputTokens ?? null
  const tokensReported = (inputTokens ?? 0) > 0 || (outputTokens ?? 0) > 0
  const duration = formatTurnDuration(usage.durationMs)
  const model = turnModelLabel(usage)
  const headline = [model]
  if (duration) headline.push(duration)
  if (tokensReported) {
    headline.push(`入 ${formatTokenCount(inputTokens)}`, `出 ${formatTokenCount(outputTokens)}`)
  }

  const rows: TurnReceiptRow[] = []
  const fullModel = [usage.provider?.trim(), usage.model?.trim()].filter(Boolean).join(' / ')
  if (fullModel) rows.push({ label: '模型', value: fullModel })
  if (usage.requests > 0) rows.push({ label: '请求', value: `${usage.requests} 次` })
  if (tokensReported) {
    rows.push({ label: '输入', value: `${formatTokenCount(inputTokens)} tokens` })
    rows.push({ label: '输出', value: `${formatTokenCount(outputTokens)} tokens` })
  }
  if ((usage.cacheReadTokens ?? 0) > 0) {
    rows.push({ label: '缓存读', value: `${formatTokenCount(usage.cacheReadTokens)} tokens` })
  }
  if ((usage.cacheWriteTokens ?? 0) > 0) {
    rows.push({ label: '缓存写', value: `${formatTokenCount(usage.cacheWriteTokens)} tokens` })
  }
  if (usage.warmCalls > 0) {
    rows.push({ label: '预热', value: `${usage.warmCalls} 次` })
  }
  if (duration) {
    rows.push({ label: usage.requests > 1 ? '末次耗时' : '耗时', value: duration })
  }

  const note = !tokensReported
    ? '该渠道未上报 token 用量。'
    : usage.cacheStatus === 'unknown'
      ? '缓存命中情况未观测。'
      : null
  const ariaLabel = `本轮落款：${rows.map((row) => `${row.label} ${row.value}`).join('，')}。点击查看明细`

  return { model, headline, rows, note, tokensReported, ariaLabel }
}
