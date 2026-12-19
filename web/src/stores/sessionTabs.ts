/**
 * stores/sessionTabs.ts — 并行会话标签（P3）。
 *
 * 最多 3 个 live tab。切换 tab 不销毁 useChat 通道：后台流式输出继续收，
 * 回来时从同一 channel 读。存储只记 id，标题从 session store 派生。
 */

import { create } from 'zustand'
import { safeGetItem, safeSetItem } from '@/lib/storage'

const STORAGE_KEY = 'maxmahere.session-tabs.v1'
export const MAX_SESSION_TABS = 3

export function parseTabIds(raw: string | null): string[] {
  try {
    const parsed = JSON.parse(raw ?? '[]') as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((value): value is string => typeof value === 'string' && value.length > 0).slice(0, MAX_SESSION_TABS)
  } catch {
    return []
  }
}

export function pushTabId(ids: string[], id: string): string[] {
  if (!id) return ids
  if (ids[0] === id) return ids
  return [id, ...ids.filter((item) => item !== id)].slice(0, MAX_SESSION_TABS)
}

/**
 * 用新会话原地替换旧标签：保留旧标签的位置与其余标签，不触发上限挤占。
 * 旧标签不在列表里时退化为普通打开。
 */
export function replaceTabId(ids: string[], oldId: string, newId: string): string[] {
  if (!newId || oldId === newId) return ids
  const index = ids.indexOf(oldId)
  if (index < 0) return pushTabId(ids, newId)
  const next = [...ids]
  next[index] = newId
  return next.filter((id, i) => next.indexOf(id) === i)
}

/**
 * 会话被删掉之后，标签栏里那一条也得跟着消失。
 *
 * 删会话走的是 store 里的 deleteSession，标签栏只认 id、不认会话是否存在，
 * 于是删掉的会话会留一条「点上去打不开」的死标签——切过去只会得到一块空白，
 * 因为 switchSession 找不到这个 id，什么也恢复不了。
 */
export function dropTabIds(ids: string[], gone: Iterable<string>): string[] {
  const dead = new Set(gone)
  return ids.filter((id) => !dead.has(id))
}

/** 把 source 移到 target 当前占用的位置；无效或原地拖放保持原顺序。 */
export function reorderTabIds(ids: string[], sourceId: string, targetId: string): string[] {
  if (sourceId === targetId) return ids
  const from = ids.indexOf(sourceId)
  const to = ids.indexOf(targetId)
  if (from < 0 || to < 0) return ids
  const next = [...ids]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return next
}

function readInitial(): string[] {
  return parseTabIds(safeGetItem(STORAGE_KEY))
}

function persist(ids: string[]) {
  safeSetItem(STORAGE_KEY, JSON.stringify(ids))
}

interface SessionTabsState {
  ids: string[]
  open: (id: string) => void
  /** 用新会话 id 原地替换旧标签，不触发上限挤占。 */
  replace: (oldId: string, newId: string) => void
  close: (id: string) => void
  reorder: (sourceId: string, targetId: string) => void
  /** 会话被删（含批量删除）时收掉对应标签。 */
  closeMany: (ids: Iterable<string>) => void
  /** 清临时会话后按「还活着的 id」收尾，留下仍在的。 */
  closeMissing: (liveIds: Iterable<string>) => void
}

export const useSessionTabs = create<SessionTabsState>()((set, get) => ({
  ids: readInitial(),
  open: (id) => {
    if (!id) return
    const current = get().ids
    if (current[0] === id) return
    const next = pushTabId(current, id)
    persist(next)
    set({ ids: next })
  },
  replace: (oldId, newId) => {
    const current = get().ids
    const next = replaceTabId(current, oldId, newId)
    if (next === current) return
    persist(next)
    set({ ids: next })
  },
  close: (id) => {
    const next = get().ids.filter((item) => item !== id)
    persist(next)
    set({ ids: next })
  },
  reorder: (sourceId, targetId) => {
    const current = get().ids
    const next = reorderTabIds(current, sourceId, targetId)
    if (next === current || next.every((id, index) => id === current[index])) return
    persist(next)
    set({ ids: next })
  },
  closeMany: (ids) => {
    const next = dropTabIds(get().ids, ids)
    if (next.length === get().ids.length) return
    persist(next)
    set({ ids: next })
  },
  closeMissing: (liveIds) => {
    const live = new Set(liveIds)
    const next = dropTabIds(get().ids, get().ids.filter((id) => !live.has(id)))
    if (next.length === get().ids.length) return
    persist(next)
    set({ ids: next })
  },
}))
