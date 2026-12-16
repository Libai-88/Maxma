/**
 * lib/datetime.ts — 统一的 zh-CN / 24 小时制时间展示。
 *
 * 各页面此前各写一份 toLocale*String，locale 与 hour12 口径不一；这里集中收口。
 */

const LOCALE = 'zh-CN'

const DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
}

const TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
}

function toDate(value: string | number | Date): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}

/** 完整日期 + 时间；无效值返回 fallback。 */
export function formatDate(value: string | number | Date, fallback = ''): string {
  const d = toDate(value)
  return d ? d.toLocaleString(LOCALE, DATE_TIME_OPTIONS) : fallback
}

/** 仅 24 小时制时间；无效值返回 fallback。 */
export function formatTime(value: string | number | Date, fallback = ''): string {
  const d = toDate(value)
  return d ? d.toLocaleTimeString(LOCALE, TIME_OPTIONS) : fallback
}

/** 耗时：毫秒以下按毫秒，秒级保留一位小数，分钟级用 m:ss。 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`
  const totalSeconds = Math.round(ms / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}
