export const MAX_MODIFIED_PLAN_CHARS = 20_000
export const MAX_PLAN_REASON_CHARS = 1_000
export const URGENT_PLAN_REMAINING_MS = 2 * 60 * 1000

export type PlanDecisionAction = 'approve' | 'reject' | 'modify'

export interface PlanDecisionResult {
  ok: boolean
  error?: string
}

export type PlanDiffKind = 'same' | 'added' | 'removed'

export interface PlanDiffLine {
  kind: PlanDiffKind
  text: string
  oldLine: number | null
  newLine: number | null
}

export interface PlanDiffModel {
  lines: PlanDiffLine[]
  added: number
  removed: number
  omittedBefore: number
  omittedAfter: number
}

function splitPlanLines(value: string): string[] {
  return value.replace(/\r\n/g, '\n').split('\n')
}

/**
 * 计划修订以完整原文为准。差异只取首个与末个变化区，前后各保留两行上下文，
 * 足够核对修改，也避免长计划在编辑时制造一份第二次全文副本。
 */
export function buildPlanDiff(before: string, after: string): PlanDiffModel {
  const oldLines = splitPlanLines(before)
  const newLines = splitPlanLines(after)
  let prefix = 0
  while (
    prefix < oldLines.length
    && prefix < newLines.length
    && oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1
  }

  let suffix = 0
  while (
    suffix < oldLines.length - prefix
    && suffix < newLines.length - prefix
    && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const oldChangeEnd = oldLines.length - suffix
  const newChangeEnd = newLines.length - suffix
  if (prefix === oldChangeEnd && prefix === newChangeEnd) {
    return { lines: [], added: 0, removed: 0, omittedBefore: 0, omittedAfter: 0 }
  }

  const contextBefore = Math.max(0, prefix - 2)
  const contextAfterEnd = Math.min(oldLines.length, oldChangeEnd + 2)
  const lineShift = newLines.length - oldLines.length
  const lines: PlanDiffLine[] = []

  for (let index = contextBefore; index < prefix; index += 1) {
    lines.push({
      kind: 'same',
      text: oldLines[index] ?? '',
      oldLine: index + 1,
      newLine: index + 1,
    })
  }
  for (let index = prefix; index < oldChangeEnd; index += 1) {
    lines.push({
      kind: 'removed',
      text: oldLines[index] ?? '',
      oldLine: index + 1,
      newLine: null,
    })
  }
  for (let index = prefix; index < newChangeEnd; index += 1) {
    lines.push({
      kind: 'added',
      text: newLines[index] ?? '',
      oldLine: null,
      newLine: index + 1,
    })
  }
  for (let index = oldChangeEnd; index < contextAfterEnd; index += 1) {
    lines.push({
      kind: 'same',
      text: oldLines[index] ?? '',
      oldLine: index + 1,
      newLine: index + lineShift + 1,
    })
  }

  return {
    lines,
    added: newChangeEnd - prefix,
    removed: oldChangeEnd - prefix,
    omittedBefore: contextBefore,
    omittedAfter: Math.max(0, oldLines.length - contextAfterEnd),
  }
}

export function remainingMs(expiresAt: string | null, now: number): number | null {
  if (!expiresAt) return null
  const expires = Date.parse(expiresAt)
  if (!Number.isFinite(expires)) return null
  return Math.max(0, expires - now)
}

export function remainingFraction(
  createdAt: string,
  expiresAt: string | null,
  remaining: number | null,
): number {
  if (!expiresAt || remaining === null) return 0
  const starts = Date.parse(createdAt)
  const expires = Date.parse(expiresAt)
  if (!Number.isFinite(starts) || !Number.isFinite(expires) || expires <= starts) {
    return remaining > 0 ? 1 : 0
  }
  return Math.max(0, Math.min(1, remaining / (expires - starts)))
}

export function formatRemainingDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

export function planTimeTone(remaining: number | null): 'neutral' | 'normal' | 'urgent' | 'expired' {
  if (remaining === null) return 'neutral'
  if (remaining <= 0) return 'expired'
  if (remaining <= URGENT_PLAN_REMAINING_MS) return 'urgent'
  return 'normal'
}

/** 步骤标题只承担导航，不重复展示 Markdown 标记；原文仍保留在完整计划里。 */
export function plainPlanStepText(value: string): string {
  return value
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .trim()
}
