import type { RealtimePerfEntry } from '@/api/realtimePerfTypes'

export function formatMs(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${Math.round(value)} ms` : '—'
}

export function formatCacheUsage(entry: RealtimePerfEntry | null | undefined): string {
  const cached = entry?.cachedTokens
  if (cached === null || cached === undefined || !Number.isFinite(cached)) return '渠道未返回'
  const prompt = entry?.promptTokens
  if (typeof prompt === 'number' && prompt > 0) {
    return `${Math.round(cached)} / ${Math.round(prompt)} tokens（${Math.round((cached / prompt) * 100)}%）`
  }
  return `${Math.round(cached)} tokens`
}

export function formatCount(value: number | null | undefined, unit = '次'): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${value} ${unit}` : '—'
}
