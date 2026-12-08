/**
 * components/jetHub/format.ts — Jet Hub 的展示格式化函数。
 *
 * 从 `views/JetHubView.tsx` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * 六个纯函数，无状态：时间戳、数字千分位、Cline 订阅额度行、Cline 请求日志行尾、
 * 账号余额文案、账号有效期。`fmtExpiry` 被账号列表用，其余在对应面板内用。
 */

import { creditGroupsOf } from '@/utils/jetHub/badge-model.js'
import { formatUnits } from '@/utils/jetHub/credits-format.js'


export function fmtTs(ts: unknown): string {
  const n = typeof ts === 'number' ? ts : Number(ts)
  if (!Number.isFinite(n) || n <= 0) return '—'
  const at = new Date(n)
  return `${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')} ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}:${String(at.getSeconds()).padStart(2, '0')}`
}

export function fmtNumber(value: unknown): string {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return '0'
  return n.toLocaleString('zh-CN')
}

/** Cline 订阅额度行：真实结构是 { accountId, nickname, ok, windows[], error? }。 */
export function clineQuotaLine(row: Record<string, unknown>): string {
  if (row.error) return String(row.error)
  const windows = Array.isArray(row.windows) ? (row.windows as Array<Record<string, unknown>>) : []
  if (windows.length === 0) return row.ok === false ? '读取失败' : '—'
  return windows
    .map((w) => {
      const label = String(w.label ?? w.type ?? '窗口')
      const percent = typeof w.percentUsed === 'number' ? `${Math.round(w.percentUsed)}%` : '—'
      return `${label} ${percent}`
    })
    .join(' · ')
}

/** Cline 请求日志行尾（token 用量 + 延迟）。 */
export function clineLogTail(row: Record<string, unknown>): string {
  if (row.error) return String(row.error)
  const parts: string[] = []
  if (row.usageReported === false) {
    parts.push('用量未上报')
  } else {
    const inTok = Number(row.inputTokens)
    const outTok = Number(row.outputTokens)
    if (Number.isFinite(inTok) || Number.isFinite(outTok)) parts.push(`↑${fmtNumber(inTok)} ↓${fmtNumber(outTok)}`)
  }
  const ttft = Number(row.ttftMs)
  if (Number.isFinite(ttft) && ttft > 0) parts.push(`首块 ${Math.round(ttft)}ms`)
  const ttfc = Number(row.ttfcMs)
  if (Number.isFinite(ttfc) && ttfc > 0) parts.push(`首字 ${Math.round(ttfc)}ms`)
  return parts.length > 0 ? parts.join(' · ') : '—'
}

/** 一个账号的余额文案：余额在 balance.total，单位在 packages[].unit。 */
export function creditLine(entry: Record<string, unknown>): string {
  const balance = entry?.balance as { total?: unknown; packages?: unknown } | undefined
  if (!balance || typeof balance.total !== 'number' || !Number.isFinite(balance.total)) return '未读取到'
  const { groups } = creditGroupsOf([entry])
  const group = groups[0]
  if (group) {
    if (Array.isArray(group.quotaLines) && group.quotaLines.length > 0) return group.quotaLines.join(' · ')
    return `${formatUnits(group.total, group.unit)}${group.label}`
  }
  return formatUnits(balance.total, '')
}

export function fmtExpiry(account: Record<string, unknown>): string {
  const raw = account.expiresAt
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return '未知'
  const at = new Date(raw)
  const expired = raw <= Date.now()
  const text = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')} ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
  return expired ? `${text}（已过期）` : text
}