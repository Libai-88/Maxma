/**
 * FilesPane — 工作区文件面板（P1）。
 *
 * 树 + 预览的只读闭环。根目录由桌面壳显式选择；Web 形态不渲染本 Pane。
 * 所有文件内容来自后端 workspace API，预览组件不直接读取本地路径。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { FolderOpen, FolderPlus, X } from 'lucide-react'

import { extOf } from '@/lib/fileMeta'
import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { DocIndexRootStatus, DocSearchHit, WorkspaceRoot, WorkspaceTreeEntry } from '@/types/workspace'
import type { WorkbenchPaneProps } from './paneProps'
import { FilePreview, type EditorDraft, type PreviewData, type PreviewTab } from './FilePreview'
import type { OfficeFormat } from './OfficePreview'
import { FileTree } from './FileTree'
import { FilesToolbar } from './FilesToolbar'
import { confirmAction } from '@/components/common/ConfirmDialog'
import {
  IMAGE_EXT,
  OFFICE_EXT,
  disposePreview,
  emitFileContext,
  isBinaryMessage,
  isConflictMessage,
  joinAbsolute,
  textPreviewOf,
} from './workspaceFiles'

interface ContextMenuState {
  entry: WorkspaceTreeEntry
  x: number
  y: number
}

export function FilesPane({ sessionId }: WorkbenchPaneProps) {
  const bridge = window.maxmaDesktop
  const [roots, setRoots] = useState<WorkspaceRoot[]>([])
  const [rootId, setRootId] = useState('')
  const [showIgnored, setShowIgnored] = useState(false)
  const [filter, setFilter] = useState('')
  const [refreshToken, setRefreshToken] = useState(0)
  const [tabs, setTabs] = useState<PreviewTab[]>([])
  const [activePath, setActivePath] = useState('')
  const [previews, setPreviews] = useState<Record<string, PreviewData>>({})
  const [drafts, setDrafts] = useState<Record<string, EditorDraft>>({})
  const [statPatch, setStatPatch] = useState<{ path: string; size: number; mtime: number; token: number } | null>(null)
  const [editingPath, setEditingPath] = useState('')
  const [removingRoot, setRemovingRoot] = useState(false)
  const [loadingRoots, setLoadingRoots] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const [menu, setMenu] = useState<ContextMenuState | null>(null)
  const [revealPath, setRevealPath] = useState<{ path: string; token: number } | null>(null)
  const [indexing, setIndexing] = useState(false)
  const [docIndexing, setDocIndexing] = useState(false)
  const [docStatus, setDocStatus] = useState<DocIndexRootStatus | null>(null)
  const [docSearchOpen, setDocSearchOpen] = useState(false)
  const [docQuery, setDocQuery] = useState('')
  const [docHits, setDocHits] = useState<DocSearchHit[]>([])
  const [docSearching, setDocSearching] = useState(false)
  const previewsRef = useRef<Record<string, PreviewData>>({})
  const draftsRef = useRef<Record<string, EditorDraft>>({})
  const editingPathRef = useRef('')
  const rootEpochRef = useRef(0)
  const refreshRef = useRef<(payload: unknown) => void>(() => {})
  const previewSeqRef = useRef<Record<string, number>>({})

  const activeRoot = useMemo(() => roots.find((root) => root.id === rootId) ?? roots[0] ?? null, [roots, rootId])
  const activeTab = tabs.find((tab) => tab.path === activePath) ?? null

  useEffect(() => { draftsRef.current = drafts }, [drafts])
  useEffect(() => { editingPathRef.current = editingPath }, [editingPath])
  const activePreview = activeTab ? previews[activeTab.path] ?? { kind: 'loading' as const } : null
  const activeDraft = activeTab ? drafts[activeTab.path] ?? null : null
  const dirtyPaths = useMemo(
    () => new Set(tabs.filter((tab) => drafts[tab.path]?.dirty).map((tab) => tab.path)),
    [drafts, tabs],
  )

  useEffect(() => {
    previewsRef.current = previews
  }, [previews])

  useEffect(() => {
    const rootId = activeRoot?.id
    if (!rootId) {
      setDocStatus(null)
      return
    }
    let alive = true
    setDocStatus(null)
    setDocHits([])
    setDocQuery('')
    void api.docIndexStatus(rootId)
      .then((result) => {
        if (!alive) return
        setDocStatus(result.roots[0] ?? null)
      })
      .catch(() => {
        if (alive) setDocStatus(null)
      })
    return () => { alive = false }
  }, [activeRoot?.id])

  // 关闭当前 tab 后自动落到最后一个 tab；用副作用收敛状态，
  // 不再在关闭回调里读渲染期的 tabs 闭包（快速连点会互相覆盖）。
  useEffect(() => {
    if (editingPath && !tabs.some((tab) => tab.path === editingPath)) setEditingPath('')
    if (tabs.some((tab) => tab.path === activePath)) return
    setActivePath(tabs[tabs.length - 1]?.path ?? '')
  }, [tabs, activePath, editingPath])

  useEffect(() => {
    return () => {
      for (const preview of Object.values(previewsRef.current)) disposePreview(preview)
    }
  }, [])

  useEffect(() => {
    let alive = true
    void api.listWorkspaceRoots()
      .then((result) => {
        if (!alive) return
        applyRoots(result.roots)
      })
      .catch((e) => { if (alive) setError(e instanceof Error ? e.message : String(e)) })
      .finally(() => { if (alive) setLoadingRoots(false) })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') close() }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', key)
    }
  }, [menu])

  function applyRoots(next: WorkspaceRoot[]) {
    const sorted = [...next].sort((a, b) => Number(b.available !== false) - Number(a.available !== false) || b.last_used_at - a.last_used_at)
    setRoots(sorted)
    setRootId((current) => sorted.some((root) => root.id === current) ? current : sorted[0]?.id ?? '')
  }

  function hasDirtyFiles(): boolean {
    return Object.values(drafts).some((draft) => draft.dirty)
  }

  async function confirmDiscardDirty(): Promise<boolean> {
    if (!hasDirtyFiles()) return true
    return await confirmAction({ message: '有未保存的文件修改。继续操作会丢弃这些修改，确定？', danger: true, confirmText: '丢弃' })
  }

  function resetFiles() {
    rootEpochRef.current += 1
    for (const preview of Object.values(previewsRef.current)) disposePreview(preview)
    previewsRef.current = {}
    setPreviews({})
    setDrafts({})
    setEditingPath('')
    setTabs([])
    setActivePath('')
    setFilter('')
    setRevealPath(null)
    setDocIndexing(false)
    setDocStatus(null)
    setRefreshToken((token) => token + 1)
  }

  async function switchRoot(nextId: string) {
    if (nextId === rootId) return
    if (!(await confirmDiscardDirty())) return
    resetFiles()
    setRootId(nextId)
    setRoots((current) => current.map((root) => root.id === nextId ? { ...root, last_used_at: Date.now() } : root))
  }

  async function chooseRoot() {
    if (!(await confirmDiscardDirty())) return
    setError('')
    try {
      if (!bridge?.pickPath) {
        setError('原生文件夹选择只在 Maxma 桌面端可用。')
        return
      }
      const picked = await bridge.pickPath('folder')
      if (!picked.path) return
      const result = await api.addWorkspaceRoot(picked.path)
      applyRoots([...roots.filter((root) => root.id !== result.root.id), result.root])
      resetFiles()
      setRootId(result.root.id)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  async function removeRoot() {
    if (!activeRoot || removingRoot) return
    if (!(await confirmDiscardDirty())) return
    if (!(await confirmAction({ message: `移除工作区「${activeRoot.label}」？只撤销读取授权，不会删除磁盘文件。`, danger: true, confirmText: '移除' }))) return
    setRemovingRoot(true)
    try {
      await api.removeWorkspaceRoot(activeRoot.id)
      applyRoots(roots.filter((root) => root.id !== activeRoot.id))
      resetFiles()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setRemovingRoot(false)
    }
  }

  function beginRename() {
    if (!activeRoot) return
    setRenameValue(activeRoot.label)
    setRenaming(true)
  }

  async function commitRename() {
    if (!activeRoot) return
    const label = renameValue.trim()
    if (!label) { setRenaming(false); return }
    try {
      const result = await api.renameWorkspaceRoot(activeRoot.id, label)
      applyRoots(roots.map((root) => root.id === result.root.id ? result.root : root))
      setRenaming(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  async function loadPreview(entry: WorkspaceTreeEntry, force = false) {
    if (!force && previewsRef.current[entry.path]) return
    const root = activeRoot
    if (!root) return
    const epoch = rootEpochRef.current
    const seq = (previewSeqRef.current[entry.path] ?? 0) + 1
    previewSeqRef.current[entry.path] = seq
    const stale = () => epoch !== rootEpochRef.current || seq !== previewSeqRef.current[entry.path]
    const ext = extOf(entry.name)
    if (force) disposePreview(previewsRef.current[entry.path])
    const loading: PreviewData = { kind: 'loading' }
    previewsRef.current = { ...previewsRef.current, [entry.path]: loading }
    setPreviews(previewsRef.current)
    try {
      if (IMAGE_EXT.has(ext) || ext === 'pdf') {
        const blob = await api.workspaceBlob(root.id, entry.path)
        const url = URL.createObjectURL(blob)
        if (stale()) {
          URL.revokeObjectURL(url)
          return
        }
        const preview: PreviewData = ext === 'pdf'
          ? { kind: 'pdf', url, size: blob.size }
          : { kind: 'image', url, size: blob.size, mime: blob.type }
        previewsRef.current = { ...previewsRef.current, [entry.path]: preview }
        setPreviews(previewsRef.current)
        return
      }
      if (OFFICE_EXT.has(ext)) {
        const blob = await api.workspaceBlob(root.id, entry.path)
        if (stale()) return
        const preview: PreviewData = { kind: 'office', format: ext as OfficeFormat, blob }
        previewsRef.current = { ...previewsRef.current, [entry.path]: preview }
        setPreviews(previewsRef.current)
        return
      }
      const result = await api.workspaceFile(root.id, entry.path)
      if (stale()) return
      const preview = textPreviewOf(entry.name, result.file.content, result.file.hash)
      previewsRef.current = { ...previewsRef.current, [entry.path]: preview }
      setPreviews(previewsRef.current)
    } catch (e) {
      if (stale()) return
      const message = e instanceof Error ? e.message : String(e)
      const preview: PreviewData = isBinaryMessage(message)
        ? { kind: 'binary', message: '该文件不是可预览的 UTF-8 文本。' }
        : { kind: 'error', message }
      previewsRef.current = { ...previewsRef.current, [entry.path]: preview }
      setPreviews(previewsRef.current)
    }
  }

  refreshRef.current = (payload) => {
    const data = payload as { path?: unknown; state?: unknown; mtime?: unknown; size?: unknown }
    if (!activeTab || data.path !== activeTab.path || data.state !== 'ready') return
    const size = Number(data.size)
    const mtime = Number(data.mtime)
    if (!Number.isFinite(size) || !Number.isFinite(mtime)) return
    if (size === activeTab.size && mtime === activeTab.mtime) return
    if (editingPathRef.current === activeTab.path && draftsRef.current[activeTab.path]?.dirty) {
      setNotice('磁盘文件已更新；保存前请先重新加载，避免覆盖')
      setTimeout(() => setNotice(''), 2500)
      return
    }
    const nextTab: WorkspaceTreeEntry = { ...activeTab, size, mtime }
    setTabs((current) => current.map((tab) => tab.path === nextTab.path ? { ...tab, size, mtime } : tab))
    setStatPatch({ path: nextTab.path, size, mtime, token: Date.now() })
    void loadPreview(nextTab, true)
  }

  // 订阅键只取「根 + 文件路径」这两样：activeTab 是对象，size/mtime 一变就是新对象，
  // 直接依赖它会每落盘一次就重连一次 SSE。先提成字符串再进依赖，语义一样且不会空转。
  const watchRootId = activeRoot?.id ?? ''
  const watchFilePath = activeTab && activeTab.type === 'file' ? activeTab.path : ''

  useEffect(() => {
    if (!watchRootId || !watchFilePath) return
    let source: EventSource | null = null
    let disposed = false
    void api.prepareWorkspaceWatch(watchRootId, watchFilePath).then((url) => {
      if (disposed) return
      source = new EventSource(url)
      source.addEventListener('file', (event) => {
        try {
          refreshRef.current(JSON.parse(event.data) as unknown)
        } catch { /* 事件体损坏时忽略，下一次落盘会再来 */ }
      })
    }).catch(() => {
      // 监听失败不影响手动刷新；不把错误铺到整个文件面板。
    })
    return () => {
      disposed = true
      source?.close()
    }
  }, [watchRootId, watchFilePath])

  function openFile(entry: WorkspaceTreeEntry) {
    if (!activeRoot || entry.type !== 'file') return
    setActivePath(entry.path)
    setTabs((current) => current.some((tab) => tab.path === entry.path)
      ? current
      : [...current, { path: entry.path, name: entry.name, size: entry.size, mtime: entry.mtime, type: entry.type }])
    void loadPreview(entry)
  }

  function toggleEdit() {
    if (!activeTab) return
    if (editingPath === activeTab.path) {
      setEditingPath('')
      return
    }
    const preview = previewsRef.current[activeTab.path]
    if (!preview || (preview.kind !== 'text' && preview.kind !== 'markdown') || preview.truncated) {
      setError('该文件不能编辑：只支持未截断的 UTF-8 文本。')
      return
    }
    setDrafts((current) => current[activeTab.path] ? current : {
      ...current,
      [activeTab.path]: {
        content: preview.content,
        original: preview.content,
        baseHash: preview.hash ?? '',
        dirty: false,
        saving: false,
        error: '',
        conflict: false,
      },
    })
    setEditingPath(activeTab.path)
  }

  function changeDraft(content: string) {
    if (!activeTab) return
    setDrafts((current) => {
      const draft = current[activeTab.path]
      if (!draft) return current
      return { ...current, [activeTab.path]: { ...draft, content, dirty: content !== draft.original, error: '', conflict: false } }
    })
  }

  async function saveDraft() {
    const root = activeRoot
    const tab = activeTab
    const draft = tab ? drafts[tab.path] : null
    if (!root || !tab || !draft || !draft.dirty || draft.saving) return
    setDrafts((current) => current[tab.path] ? { ...current, [tab.path]: { ...current[tab.path], saving: true, error: '', conflict: false } } : current)
    try {
      const result = await api.workspaceWrite(root.id, tab.path, draft.content, draft.baseHash)
      const file = result.file
      const preview = textPreviewOf(tab.name, file.content, file.hash)
      previewsRef.current = { ...previewsRef.current, [tab.path]: preview }
      setPreviews(previewsRef.current)
      setTabs((current) => current.map((item) => item.path === tab.path ? { ...item, size: file.size, mtime: file.mtime } : item))
      setStatPatch({ path: tab.path, size: file.size, mtime: file.mtime, token: Date.now() })
      setDrafts((current) => ({
        ...current,
        [tab.path]: { content: file.content, original: file.content, baseHash: file.hash, dirty: false, saving: false, error: '', conflict: false },
      }))
      setNotice('已保存')
      setTimeout(() => setNotice(''), 1800)
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      const conflict = isConflictMessage(message)
      setDrafts((current) => current[tab.path] ? {
        ...current,
        [tab.path]: { ...current[tab.path], saving: false, conflict, error: message },
      } : current)
    }
  }

  async function reloadDraft() {
    const root = activeRoot
    const tab = activeTab
    if (!root || !tab) return
    try {
      const result = await api.workspaceFile(root.id, tab.path)
      const preview = textPreviewOf(tab.name, result.file.content, result.file.hash)
      previewsRef.current = { ...previewsRef.current, [tab.path]: preview }
      setPreviews(previewsRef.current)
      setTabs((current) => current.map((item) => item.path === tab.path ? { ...item, size: result.file.size, mtime: result.file.mtime } : item))
      setStatPatch({ path: tab.path, size: result.file.size, mtime: result.file.mtime, token: Date.now() })
      setDrafts((current) => ({
        ...current,
        [tab.path]: {
          content: result.file.content,
          original: result.file.content,
          baseHash: result.file.hash,
          dirty: false,
          saving: false,
          error: '',
          conflict: false,
        },
      }))
      setNotice('已重新加载磁盘版本')
      setTimeout(() => setNotice(''), 1800)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  async function closeTab(path: string) {
    if (drafts[path]?.dirty && !(await confirmAction({ message: `「${tabs.find((tab) => tab.path === path)?.name ?? path}」有未保存修改，关闭会丢弃。确定？`, danger: true, confirmText: '关闭' }))) return
    const preview = previewsRef.current[path]
    disposePreview(preview)
    const nextPreviews = { ...previewsRef.current }
    delete nextPreviews[path]
    previewsRef.current = nextPreviews
    setPreviews(nextPreviews)
    setDrafts((current) => {
      const next = { ...current }
      delete next[path]
      return next
    })
    if (editingPath === path) setEditingPath('')
    setTabs((current) => current.filter((tab) => tab.path !== path))
  }

  function addToChat(tab: PreviewTab) {
    if (!activeRoot) return
    const absolute = joinAbsolute(activeRoot.path, tab.path)
    emitFileContext(absolute, tab.name, sessionId)
    setNotice('已加入对话引用')
    setTimeout(() => setNotice(''), 1800)
  }

  function copyPath(tab: PreviewTab) {
    void navigator.clipboard.writeText(tab.path).then(
      () => { setNotice('已复制相对路径'); setTimeout(() => setNotice(''), 1800) },
      () => setError('复制失败，请检查剪贴板权限'),
    )
  }

  function reveal(tab: PreviewTab) {
    if (!activeRoot) return
    const absolute = joinAbsolute(activeRoot.path, tab.path)
    if (!bridge?.revealPath) { setError('在资源管理器显示只在 Maxma 桌面端可用。'); return }
    void bridge.revealPath(absolute).catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }

  function revealEntry(entry: WorkspaceTreeEntry) {
    if (!activeRoot) return
    const absolute = joinAbsolute(activeRoot.path, entry.path)
    if (!bridge?.revealPath) { setError('在资源管理器显示只在 Maxma 桌面端可用。'); return }
    void bridge.revealPath(absolute).catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }

  function openExternal(tab: PreviewTab) {
    if (!activeRoot || !bridge?.openPath) { setError('系统打开只在 Maxma 桌面端可用。'); return }
    const absolute = joinAbsolute(activeRoot.path, tab.path)
    void bridge.openPath(absolute).catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }

  async function buildCodeIndex() {
    if (!activeRoot || indexing) return
    setIndexing(true)
    setError('')
    try {
      await api.codeIndexBuild(activeRoot.id, true)
      for (let attempt = 0; attempt < 80; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 500))
        const result = await api.codeIndexStatus()
        const row = result.roots.find((candidate) => candidate.root_id === activeRoot.id)
        if (row?.status === 'error') throw new Error(row.error ?? '代码索引失败')
        if (row?.status === 'ready') {
          setNotice(`代码索引就绪：${row.fileCount} 个文件`)
          setTimeout(() => setNotice(''), 3000)
          return
        }
      }
      throw new Error('代码索引仍在后台进行，可稍后重试或查看服务日志')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setIndexing(false)
    }
  }

  async function buildDocIndex() {
    if (!activeRoot || docIndexing) return
    const rootId = activeRoot.id
    const epoch = rootEpochRef.current
    setDocIndexing(true)
    setError('')
    try {
      await api.docIndexBuild(rootId, true)
      for (let attempt = 0; attempt < 120; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 500))
        if (epoch !== rootEpochRef.current) return
        const result = await api.docIndexStatus(rootId)
        const row = result.roots[0]
        if (!row) throw new Error('文档索引状态不可用')
        setDocStatus(row)
        if (row.status === 'error') throw new Error(row.error ?? '文档索引失败')
        if (row.status === 'ready') {
          setNotice(
            `文档索引就绪：${row.fileCount} 个文件 / ${row.chunkCount} 块` +
              (row.unsupportedCount > 0 ? `，${row.unsupportedCount} 个未识别` : ''),
          )
          setTimeout(() => setNotice(''), 4000)
          return
        }
      }
      throw new Error('文档索引仍在后台进行，可稍后重试')
    } catch (e) {
      if (epoch === rootEpochRef.current) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (epoch === rootEpochRef.current) setDocIndexing(false)
    }
  }

  async function searchDocIndex() {
    if (!activeRoot || docSearching) return
    const query = docQuery.trim()
    if (!query) {
      setDocHits([])
      return
    }
    const epoch = rootEpochRef.current
    setDocSearching(true)
    setError('')
    try {
      const { hits } = await api.docIndexSearch(query, activeRoot.id, 20)
      if (epoch !== rootEpochRef.current) return
      setDocHits(hits)
      if (hits.length === 0) setNotice('文档索引里没有匹配片段；如果文件是新加的，先重建索引。')
    } catch (e) {
      if (epoch === rootEpochRef.current) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (epoch === rootEpochRef.current) setDocSearching(false)
    }
  }

  function openDocHit(hit: DocSearchHit) {
    if (tabs.some((tab) => tab.path === hit.relPath)) setActivePath(hit.relPath)
    setFilter('')
    setRevealPath({ path: hit.relPath, token: Date.now() })
  }

  function contextAction(action: 'open' | 'reveal' | 'copy' | 'chat', entry: WorkspaceTreeEntry) {
    setMenu(null)
    if (action === 'open') { openFile(entry); return }
    if (action === 'reveal') { revealEntry(entry); return }
    if (!activeRoot) return
    if (action === 'copy') {
      void navigator.clipboard.writeText(entry.path).then(
        () => { setNotice('已复制相对路径'); setTimeout(() => setNotice(''), 1800) },
        () => setError('复制失败，请检查剪贴板权限'),
      )
      return
    }
    const absolute = joinAbsolute(activeRoot.path, entry.path)
    emitFileContext(absolute, entry.name, sessionId)
    setNotice('已加入对话引用')
    setTimeout(() => setNotice(''), 1800)
  }

  if (loadingRoots) {
    return <div className="flex flex-1 items-center justify-center text-caption text-muted-foreground">加载工作区…</div>
  }

  if (!activeRoot) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 border-y border-dashed border-[var(--nd-rule)] p-6 text-center">
        <FolderOpen className="size-7 text-muted-foreground" />
        <div>
          <p className="text-caption text-foreground">还没有工作区</p>
          <p className="mt-1 text-micro text-muted-foreground">选择一个本地文件夹后，就能在这里浏览文件；不会把整台机器的路径自动暴露给 Agent。</p>
        </div>
        {error && <p className="text-micro text-destructive">{error}</p>}
        <Button size="sm" onClick={() => void chooseRoot()}><FolderPlus className="mr-1 size-3.5" />选择文件夹</Button>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <FilesToolbar
        roots={roots}
        activeRoot={activeRoot}
        renaming={renaming}
        renameValue={renameValue}
        onRenameValue={setRenameValue}
        onBeginRename={beginRename}
        onCommitRename={() => void commitRename()}
        onCancelRename={() => setRenaming(false)}
        onSwitchRoot={(id) => void switchRoot(id)}
        onChooseRoot={() => void chooseRoot()}
        onRemoveRoot={() => void removeRoot()}
        filter={filter}
        onFilter={setFilter}
        onRefresh={() => setRefreshToken((token) => token + 1)}
        indexing={indexing}
        onBuildCodeIndex={() => void buildCodeIndex()}
        docIndexing={docIndexing}
        onBuildDocIndex={() => void buildDocIndex()}
        docStatus={docStatus}
        docSearchOpen={docSearchOpen}
        onToggleDocSearch={() => setDocSearchOpen((open) => !open)}
        showIgnored={showIgnored}
        onToggleIgnored={() => setShowIgnored((value) => !value)}
        docQuery={docQuery}
        onDocQuery={setDocQuery}
        docSearching={docSearching}
        onSearchDocs={() => void searchDocIndex()}
        onCloseDocSearch={() => { setDocSearchOpen(false); setDocHits([]) }}
        docHits={docHits}
        onOpenDocHit={openDocHit}
      />

      {(error || notice) && (
        <div className={cn(
          'flex items-start justify-between gap-2 rounded-md border px-2 py-1.5 text-micro',
          error ? 'border-destructive/40 bg-destructive/10 text-destructive' : 'border-border bg-accent/40 text-muted-foreground',
        )}>
          <span className="min-w-0 flex-1">{error || notice}</span>
          <button type="button" aria-label="关闭提示" onClick={() => { setError(''); setNotice('') }}><X className="size-3" /></button>
        </div>
      )}

      <div className="flex h-[38%] min-h-28 flex-col">
        <FileTree
          root={activeRoot}
          showIgnored={showIgnored}
          filter={filter}
          refreshToken={refreshToken}
          currentPath={activePath}
          revealPath={revealPath}
          statPatch={statPatch}
          onOpenFile={openFile}
          onContextMenu={(entry, event: ReactMouseEvent) => {
            setMenu({ entry, x: event.clientX, y: event.clientY })
          }}
        />
      </div>

      <FilePreview
        tabs={tabs}
        activePath={activePath}
        rootLabel={activeRoot.label}
        preview={activePreview}
        editing={editingPath === activePath}
        draft={activeDraft}
        dirtyPaths={dirtyPaths}
        onSelect={(path) => setActivePath(path)}
        onClose={(path) => void closeTab(path)}
        onNavigate={(path) => {
          setFilter('')
          setRevealPath({ path, token: Date.now() })
        }}
        onAddToChat={addToChat}
        onReveal={reveal}
        onCopyPath={copyPath}
        onOpenExternal={openExternal}
        onToggleEdit={toggleEdit}
        onChangeDraft={changeDraft}
        onSave={() => void saveDraft()}
        onReload={() => void reloadDraft()}
      />

      {menu && (
        <div
          className="fixed z-50 min-w-40 rounded-lg border border-border bg-popover p-2 text-caption"
          style={{ left: Math.min(menu.x, window.innerWidth - 180), top: Math.min(menu.y, window.innerHeight - 150) }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          {menu.entry.type === 'file' && <button type="button" className="flex w-full rounded-md px-2 py-1.5 text-left hover:bg-accent" onClick={() => contextAction('open', menu.entry)}>打开</button>}
          <button type="button" className="flex w-full rounded-md px-2 py-1.5 text-left hover:bg-accent" onClick={() => contextAction('reveal', menu.entry)}>在资源管理器显示</button>
          <button type="button" className="flex w-full rounded-md px-2 py-1.5 text-left hover:bg-accent" onClick={() => contextAction('copy', menu.entry)}>复制相对路径</button>
          {menu.entry.type === 'file' && <button type="button" className="flex w-full rounded-md px-2 py-1.5 text-left hover:bg-accent" onClick={() => contextAction('chat', menu.entry)}>加入对话</button>}
        </div>
      )}
    </div>
  )
}
