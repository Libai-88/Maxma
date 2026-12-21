/**
 * workspaceDraftCache.ts — 工作区文件面板的根级快照缓存。
 *
 * FilesPane 会因切会话或离开对话页而卸载；打开的 tab、编辑状态与未保存草稿
 * 按工作区根缓存，重新挂载或刷新后恢复，保存、丢弃或切换根时清理。
 */
import type { EditorDraft, PreviewTab } from './FilePreview'

export interface WorkspaceFileSnapshot {
  tabs: PreviewTab[]
  activePath: string
  editingPath: string
  drafts: Record<string, EditorDraft>
}

const STORAGE_PREFIX = 'maxmahere.workspace-files.v1.'
const SNAPSHOT_VERSION = 1
const memory = new Map<string, WorkspaceFileSnapshot>()

function getStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseTab(raw: unknown): PreviewTab | null {
  if (!isRecord(raw)) return null
  const { path, name, size, mtime, type } = raw
  if (typeof path !== 'string' || !path || typeof name !== 'string' || !name) return null
  if (typeof size !== 'number' || !Number.isFinite(size) || typeof mtime !== 'number' || !Number.isFinite(mtime)) return null
  if (type !== 'file' && type !== 'dir' && type !== 'symlink' && type !== 'other') return null
  return { path, name, size, mtime, type }
}

function parseDraft(raw: unknown): EditorDraft | null {
  if (!isRecord(raw)) return null
  const { content, original, baseHash, dirty, error, conflict } = raw
  if (typeof content !== 'string' || typeof original !== 'string' || typeof baseHash !== 'string') return null
  if (typeof dirty !== 'boolean' || typeof conflict !== 'boolean' || typeof error !== 'string') return null
  return {
    content,
    original,
    baseHash,
    dirty,
    saving: false,
    error,
    conflict,
  }
}

function cloneSnapshot(snapshot: WorkspaceFileSnapshot): WorkspaceFileSnapshot {
  return {
    tabs: snapshot.tabs.map((tab) => ({ ...tab })),
    activePath: snapshot.activePath,
    editingPath: snapshot.editingPath,
    drafts: Object.fromEntries(
      Object.entries(snapshot.drafts).map(([path, draft]) => [path, { ...draft }]),
    ),
  }
}

export function serializeWorkspaceSnapshot(snapshot: WorkspaceFileSnapshot): string {
  return JSON.stringify({
    version: SNAPSHOT_VERSION,
    tabs: snapshot.tabs,
    activePath: snapshot.activePath,
    editingPath: snapshot.editingPath,
    drafts: snapshot.drafts,
  })
}

export function parseWorkspaceSnapshot(raw: string): WorkspaceFileSnapshot | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || parsed.version !== SNAPSHOT_VERSION || !Array.isArray(parsed.tabs)) return null
    const tabs: PreviewTab[] = []
    const seen = new Set<string>()
    for (const rawTab of parsed.tabs) {
      const tab = parseTab(rawTab)
      if (!tab || seen.has(tab.path)) continue
      seen.add(tab.path)
      tabs.push(tab)
    }
    const drafts: Record<string, EditorDraft> = {}
    if (isRecord(parsed.drafts)) {
      for (const [path, rawDraft] of Object.entries(parsed.drafts)) {
        if (!seen.has(path)) continue
        const draft = parseDraft(rawDraft)
        if (draft) drafts[path] = draft
      }
    }
    const activePath = typeof parsed.activePath === 'string' && seen.has(parsed.activePath)
      ? parsed.activePath
      : tabs[tabs.length - 1]?.path ?? ''
    const editingPath = typeof parsed.editingPath === 'string' && seen.has(parsed.editingPath)
      ? parsed.editingPath
      : ''
    return { tabs, activePath, editingPath, drafts }
  } catch {
    return null
  }
}

export function loadWorkspaceSnapshot(rootId: string): WorkspaceFileSnapshot | null {
  if (!rootId) return null
  const cached = memory.get(rootId)
  if (cached) return cloneSnapshot(cached)
  const storage = getStorage()
  if (!storage) return null
  const raw = storage.getItem(STORAGE_PREFIX + rootId)
  if (!raw) return null
  const parsed = parseWorkspaceSnapshot(raw)
  if (!parsed) {
    try { storage.removeItem(STORAGE_PREFIX + rootId) } catch { /* ignore */ }
    return null
  }
  memory.set(rootId, cloneSnapshot(parsed))
  return parsed
}

export function saveWorkspaceSnapshot(rootId: string, snapshot: WorkspaceFileSnapshot): void {
  if (!rootId) return
  if (snapshot.tabs.length === 0 && Object.keys(snapshot.drafts).length === 0) {
    clearWorkspaceSnapshot(rootId)
    return
  }
  const copy = cloneSnapshot(snapshot)
  memory.set(rootId, copy)
  try {
    getStorage()?.setItem(STORAGE_PREFIX + rootId, serializeWorkspaceSnapshot(copy))
  } catch {
    // 配额不足或存储不可用时保留内存副本，切换会话/路由仍能恢复草稿。
  }
}

export function clearWorkspaceSnapshot(rootId: string): void {
  if (!rootId) return
  memory.delete(rootId)
  try {
    getStorage()?.removeItem(STORAGE_PREFIX + rootId)
  } catch {
    // 存储不可用时只需清掉内存副本。
  }
}
