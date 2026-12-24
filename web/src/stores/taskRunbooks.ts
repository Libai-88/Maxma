/**
 * 演示 / 画布运行中的 runbook 快照。
 *
 * 创作文档本身仍存在各自的 IndexedDB 与内存控制器里；这里只保存统一面板需要的
 * 摘要，面板卸载时清掉，不复制第二套执行状态。
 */
import { create } from 'zustand'

import type { RunbookSummary } from '@/lib/runbook'
import { normalizeDecisionSession, type TaskRunbookSurface } from '@/lib/taskCenter'

export interface TaskRunbookEntry {
  surface: TaskRunbookSurface
  sessionKey: string
  title: string
  summary: RunbookSummary
  updatedAt: number
}

interface TaskRunbooksState {
  entries: Record<string, TaskRunbookEntry>
  register: (entry: { surface: TaskRunbookSurface; sessionKey: string; title: string; summary: RunbookSummary; updatedAt: number }) => void
  clear: (surface: TaskRunbookSurface, sessionKey: string) => void
}

function entryKey(surface: TaskRunbookSurface, sessionKey: string): string {
  return `${surface}:${sessionKey}`
}

function sameSnapshot(a: TaskRunbookEntry, b: TaskRunbookEntry): boolean {
  return a.title === b.title
    && a.summary.stage === b.summary.stage
    && a.summary.mode === b.summary.mode
    && a.summary.researchCount === b.summary.researchCount
    && a.summary.researchMaterialIds.join('|') === b.summary.researchMaterialIds.join('|')
    && a.summary.researchRecords.map((item) => `${item.question}|${item.finding}|${item.source}|${item.researchId ?? ''}|${item.runId ?? ''}`).join('||')
      === b.summary.researchRecords.map((item) => `${item.question}|${item.finding}|${item.source}|${item.researchId ?? ''}|${item.runId ?? ''}`).join('||')
    && a.summary.researchIds.join('|') === b.summary.researchIds.join('|')
    && a.summary.runIds.join('|') === b.summary.runIds.join('|')
    && a.summary.planCount === b.summary.planCount
    && a.summary.planApproved === b.summary.planApproved
    && a.summary.reviewedRevision === b.summary.reviewedRevision
    && a.summary.brief.goal === b.summary.brief.goal
    && a.summary.lessons.join('|') === b.summary.lessons.join('|')
    && a.summary.blockers.map((item) => item.code).join('|') === b.summary.blockers.map((item) => item.code).join('|')
}

export const useTaskRunbooksStore = create<TaskRunbooksState>()((set, get) => ({
  entries: {},

  register: (entry) => {
    const sessionKey = normalizeDecisionSession(entry.sessionKey)
    const key = entryKey(entry.surface, sessionKey)
    const next: TaskRunbookEntry = {
      ...entry,
      sessionKey,
      updatedAt: entry.updatedAt,
    }
    const existing = get().entries[key]
    if (existing && sameSnapshot(existing, next)) return
    set({ entries: { ...get().entries, [key]: next } })
  },

  clear: (surface, sessionKey) => {
    const key = entryKey(surface, normalizeDecisionSession(sessionKey))
    if (!(key in get().entries)) return
    const next = { ...get().entries }
    delete next[key]
    set({ entries: next })
  },
}))
