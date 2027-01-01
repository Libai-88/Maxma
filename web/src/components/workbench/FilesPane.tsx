/**
 * FilesPane — 工作区文件面板（P1）。
 *
 * 树 + 预览的只读闭环。根目录由桌面壳显式选择；Web 形态不渲染本 Pane。
 * 所有文件内容来自后端 workspace API，预览组件不直接读取本地路径。
 */

import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { FolderOpen, FolderPlus } from 'lucide-react'

import { extOf } from '@/lib/fileMeta'
import { api } from '@/api'
import { Button } from '@/components/ui/button'
import type { DocIndexRootStatus, DocSearchHit, WorkspaceRoot, WorkspaceTreeEntry } from '@/types/workspace'
import { FileReadingLayoutContext, type FileReadingMode, type WorkbenchPaneProps } from './paneProps'
import { FilePreview, type EditorDraft, type PreviewData, type PreviewTab } from './FilePreview'
import type { PdfPageRequest } from './PdfPreview'
import type { OfficeFormat, OfficeSelection } from './OfficePreview'
import { FileTree } from './FileTree'
import { FilesToolbar } from './FilesToolbar'
import { FilesContextMenu, type FilesMenuAction } from './FilesContextMenu'
import { SplitFrame } from './SplitFrame'
import {
  buildWorkspaceCodeIndex,
  buildWorkspaceDocIndex,
} from './workspaceIndexing'
import { useWorkspaceDocSearch } from './useWorkspaceDocSearch'
import { SPLIT_BOUNDS, SPLIT_DEFAULTS, SPLIT_SNAP_POINTS } from '@/lib/windowLayout'
import { useWorkbenchStore } from '@/stores/workbench'
import {
  clearWorkspaceSnapshot,
  loadWorkspaceSnapshot,
  saveWorkspaceSnapshot,
} from './workspaceDraftCache'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { saveWorkspaceEntryToLibrary, workspaceAssetSourceKey } from '@/lib/assetActions'
import { useAssetStore } from '@/stores/assets'
import { showFileJourney, useFileJourney, type FileJourney } from '@/stores/fileJourney'
import { usePluginRegistryState } from '@/lib/pluginRegistry'
import { FilesNoticeBar } from './FilesNoticeBar'
import { useFileMutations } from './useFileMutations'
import { useTransientNotice } from './useTransientNotice'
import { notifyWorkspaceRootsChanged } from './workspaceRootsBus'
import {
  IMAGE_EXT,
  OFFICE_EXT,
  disposePreview,
  emitFileContext,
  emitOfficeSelectionContext,
  isBinaryMessage,
  isConflictMessage,
  joinAbsolute,
  opensInReadingView,
  textPreviewOf,
} from './workspaceFiles'

function readRenderedPdfPosition(pane: HTMLElement | null): FileJourney['pdfPosition'] {
  const pdf = pane?.querySelector<HTMLElement>('[data-pdf-reading-page]')
  const page = Number(pdf?.dataset.pdfReadingPage)
  const zoom = pdf?.dataset.pdfReadingZoom
  return Number.isSafeInteger(page) && page > 0 && zoom ? { page, zoom } : undefined
}

export function FilesPane({ sessionId, visible }: WorkbenchPaneProps) {
  const bridge = window.maxmaDesktop
  const readingLayout = useContext(FileReadingLayoutContext)
  const reportReading = readingLayout?.setReading
  const { disabledPanes } = usePluginRegistryState()
  const [roots, setRoots] = useState<WorkspaceRoot[]>([])
  const [rootId, setRootId] = useState('')
  const [showIgnored, setShowIgnored] = useState(false)
  const [filter, setFilter] = useState('')
  const [refreshToken, setRefreshToken] = useState(0)
  const [tabs, setTabs] = useState<PreviewTab[]>([])
  const [activePath, setActivePath] = useState('')
  const [fileView, setFileView] = useState<{ rootId: string; path: string; mode: FileReadingMode | 'files' } | null>(null)
  const journey = useFileJourney((state) => state.journey)
  const requestedJourney = useRef<FileJourney | null>(null)
  const paneBody = useRef<HTMLDivElement>(null)
  const [previews, setPreviews] = useState<Record<string, PreviewData>>({})
  const [drafts, setDrafts] = useState<Record<string, EditorDraft>>({})
  const [statPatch, setStatPatch] = useState<{ path: string; size: number; mtime: number; token: number } | null>(null)
  const [editingPath, setEditingPath] = useState('')
  const [hydratedRoot, setHydratedRoot] = useState('')
  const [removingRoot, setRemovingRoot] = useState(false)
  const [loadingRoots, setLoadingRoots] = useState(true)
  const [error, setError] = useState('')
  const { notice, notify, clear: clearNotice } = useTransientNotice()
  const [renaming, setRenaming] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const [menu, setMenu] = useState<{ entry: WorkspaceTreeEntry; x: number; y: number } | null>(null)
  const [revealPath, setRevealPath] = useState<{ path: string; token: number } | null>(null)
  const [indexing, setIndexing] = useState(false)
  const [docIndexing, setDocIndexing] = useState(false)
  const [docStatus, setDocStatus] = useState<DocIndexRootStatus | null>(null)
  const [docSearchOpen, setDocSearchOpen] = useState(false)
  const [pdfPageRequest, setPdfPageRequest] = useState<({ rootId: string; path: string } & PdfPageRequest)>()
  const previewsRef = useRef<Record<string, PreviewData>>({})
  const draftsRef = useRef<Record<string, EditorDraft>>({})
  const editingPathRef = useRef('')
  const rootEpochRef = useRef(0)
  const refreshRef = useRef<(payload: unknown) => void>(() => {})
  const loadPreviewRef = useRef<(entry: WorkspaceTreeEntry, force?: boolean, selection?: OfficeSelection) => void>(() => {})
  const previewSeqRef = useRef<Record<string, number>>({})

  const activeRoot = useMemo(() => roots.find((root) => root.id === rootId) ?? roots[0] ?? null, [roots, rootId])
  const activeRootId = activeRoot?.id ?? ''
  const docSearch = useWorkspaceDocSearch(activeRootId)
  const previewEpoch = rootEpochRef.current
  const activeTab = tabs.find((tab) => tab.path === activePath) ?? null
  const savedAsset = useAssetStore((state) => Boolean(activePath && state.items.some(
    (item) => item.sourceKey === workspaceAssetSourceKey(activeRootId, activePath),
  )))

  useLayoutEffect(() => {
    if (!visible || !journey || journey.destination !== 'files' || journey.sessionId !== sessionId
      || journey.root.id !== activeRootId) return
    const originalTab = tabs.find((tab) => tab.path === journey.file.path)
    if (!originalTab) return
    loadPreviewRef.current(originalTab)
    setActivePath(originalTab.path)
    setFileView((current) => current?.mode === 'files' ? null : current)
    const position = journey.pdfPosition
    const rendered = activePath === journey.file.path ? readRenderedPdfPosition(paneBody.current) : undefined
    if (position && requestedJourney.current !== journey && (rendered?.page !== position.page || rendered.zoom !== position.zoom)) {
      requestedJourney.current = journey
      setPdfPageRequest({ rootId: activeRootId, path: journey.file.path, ...position })
    }
    const frame = requestAnimationFrame(() => {
      if (useFileJourney.getState().journey !== journey) return
      const tab = paneBody.current?.querySelector<HTMLElement>('[data-file-preview-tab][aria-current="true"]')
      if (!tab) return
      tab.focus({ preventScroll: true })
      const current = readRenderedPdfPosition(paneBody.current)
      if (position && current?.page === position.page) {
        notify(`接着读，第 ${position.page} 页。`, 3200)
      } else if (draftsRef.current[journey.file.path]?.dirty) {
        notify('已回到原文件，未保存的改动还在。', 3200)
      } else {
        notify('已回到原文件。')
      }
      useFileJourney.setState({ journey: null })
    })
    return () => cancelAnimationFrame(frame)
  }, [visible, journey, sessionId, activeRootId, activePath, tabs, notify])

  useEffect(() => { draftsRef.current = drafts }, [drafts])
  useEffect(() => { editingPathRef.current = editingPath }, [editingPath])
  const activePreview = activeTab ? previews[activeTab.path] ?? { kind: 'loading' as const } : null
  const activeDraft = activeTab ? drafts[activeTab.path] ?? null : null
  const filesLayout = useWorkbenchStore((state) => state.splitLayouts.files)
  const documentMode = activeTab
    ? fileView?.rootId === activeRootId && fileView.path === activePath
      ? fileView.mode
      : opensInReadingView(activePath) ? 'focus' : null
    : null
  const splitMode = documentMode === 'files' ? 'primary' : documentMode ? 'secondary' : activeTab ? filesLayout.mode : 'primary'
  const reading = documentMode === 'focus' || documentMode === 'compare' ? documentMode : null
  const canCompare = Boolean(readingLayout?.canCompare)
  const comparing = reading === 'compare' && canCompare
  useLayoutEffect(() => {
    if (!visible || !reportReading) return
    reportReading(reading)
    return () => reportReading(null)
  }, [visible, reading, reportReading])
  const setSplitMode = useWorkbenchStore((state) => state.setSplitMode)
  const setSplitRatio = useWorkbenchStore((state) => state.setSplitRatio)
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

  // 切会话/离开对话页会卸载本组件：挂载后按当前工作区根恢复 tab 与未保存草稿。
  useEffect(() => {
    if (!activeRootId || hydratedRoot === activeRootId) return
    rootEpochRef.current += 1
    for (const preview of Object.values(previewsRef.current)) disposePreview(preview)
    previewsRef.current = {}
    setPreviews({})
    const snapshot = loadWorkspaceSnapshot(activeRootId)
    const nextTabs = snapshot?.tabs ?? []
    const nextDrafts = snapshot?.drafts ?? {}
    const nextActive = snapshot?.activePath && nextTabs.some((tab) => tab.path === snapshot.activePath)
      ? snapshot.activePath
      : nextTabs[nextTabs.length - 1]?.path ?? ''
    setTabs(nextTabs)
    setDrafts(nextDrafts)
    setActivePath(nextActive)
    setEditingPath(snapshot?.editingPath && nextTabs.some((tab) => tab.path === snapshot.editingPath) ? snapshot.editingPath : '')
    setFilter('')
    setRevealPath(null)
    setPdfPageRequest(undefined)
    setHydratedRoot(activeRootId)
    const restored = nextTabs.find((tab) => tab.path === nextActive)
    if (restored) loadPreviewRef.current(restored)
  }, [activeRootId, hydratedRoot])

  useEffect(() => {
    if (!activeRootId || hydratedRoot !== activeRootId) return
    saveWorkspaceSnapshot(activeRootId, { tabs, activePath, editingPath, drafts })
  }, [activeRootId, hydratedRoot, tabs, activePath, editingPath, drafts])

  function hasDirtyFiles(): boolean {
    return Object.values(drafts).some((draft) => draft.dirty)
  }

  async function confirmDiscardDirty(): Promise<boolean> {
    if (!hasDirtyFiles()) return true
    return await confirmAction({ message: '有未保存的文件修改。继续操作会丢弃这些修改，确定？', danger: true, confirmText: '丢弃' })
  }

  function resetFiles() {
    const currentJourney = useFileJourney.getState().journey
    if (currentJourney?.sessionId === sessionId && currentJourney?.root.id === activeRootId) {
      useFileJourney.setState({ journey: null })
    }
    rootEpochRef.current += 1
    for (const preview of Object.values(previewsRef.current)) disposePreview(preview)
    previewsRef.current = {}
    setPreviews({})
    setDrafts({})
    setEditingPath('')
    setTabs([])
    setActivePath('')
    setHydratedRoot('')
    if (activeRootId) clearWorkspaceSnapshot(activeRootId)
    setFilter('')
    setRevealPath(null)
    setIndexing(false)
    setDocIndexing(false)
    docSearch.clearResult()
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
      notifyWorkspaceRootsChanged()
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
      notifyWorkspaceRootsChanged()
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
      notifyWorkspaceRootsChanged()
      setRenaming(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  function patchTabStat(path: string, size: number, mtime?: number) {
    setTabs((current) => current.map((tab) => tab.path === path
      ? { ...tab, size, ...(mtime !== undefined ? { mtime } : {}) }
      : tab))
  }

  async function loadPreview(entry: WorkspaceTreeEntry, force = false, selection?: OfficeSelection, fromWatch = false) {
    if (!force && previewsRef.current[entry.path]) return
    const root = activeRoot
    if (!root) return
    const epoch = rootEpochRef.current
    const seq = (previewSeqRef.current[entry.path] ?? 0) + 1
    previewSeqRef.current[entry.path] = seq
    const stale = () => epoch !== rootEpochRef.current || seq !== previewSeqRef.current[entry.path]
    const ext = extOf(entry.name)
    const previous = previewsRef.current[entry.path]
    if (!(fromWatch && previous?.kind === 'xlsx')) {
      if (force) disposePreview(previous)
      const loading: PreviewData = { kind: 'loading' }
      previewsRef.current = { ...previewsRef.current, [entry.path]: loading }
      setPreviews(previewsRef.current)
    }
    try {
      if (IMAGE_EXT.has(ext) || ext === 'pdf') {
        const blob = await api.workspaceBlob(root.id, entry.path)
        const url = URL.createObjectURL(blob)
        if (stale()) {
          URL.revokeObjectURL(url)
          return
        }
        const preview: PreviewData = ext === 'pdf'
          ? { kind: 'pdf', url, blob, size: blob.size }
          : { kind: 'image', url, size: blob.size, mime: blob.type }
        previewsRef.current = { ...previewsRef.current, [entry.path]: preview }
        setPreviews(previewsRef.current)
        patchTabStat(entry.path, blob.size)
        return
      }
      if (ext === 'xlsx') {
        const watchedSheet = fromWatch && previous?.kind === 'xlsx' ? previous : undefined
        const focusedCell = selection?.cell ?? watchedSheet?.focusedCell
        const sheetName = selection?.sheet ?? watchedSheet?.sheet.sheet
        const row = Number(focusedCell?.match(/\d+$/)?.[0])
        const target = sheetName && Number.isInteger(row) && row > 0
          ? { sheet: sheetName, start: Math.floor((row - 1) / 100) * 100 + 1 }
          : undefined
        const sheet = await api.workspaceSheet(root.id, entry.path, target)
        if (stale()) return
        if (fromWatch && previous?.kind === 'xlsx' && previous.sheet.version === sheet.version) return
        previewsRef.current = { ...previewsRef.current, [entry.path]: { kind: 'xlsx', sheet, focusedCell } }
        setPreviews(previewsRef.current)
        return
      }
      if (OFFICE_EXT.has(ext)) {
        const blob = await api.workspaceBlob(root.id, entry.path)
        if (stale()) return
        const preview: PreviewData = { kind: 'office', format: ext as Exclude<OfficeFormat, 'xlsx'>, blob }
        previewsRef.current = { ...previewsRef.current, [entry.path]: preview }
        setPreviews(previewsRef.current)
        patchTabStat(entry.path, blob.size)
        return
      }
      const result = await api.workspaceFile(root.id, entry.path)
      if (stale()) return
      const preview = textPreviewOf(entry.name, result.file.content, result.file.hash)
      previewsRef.current = { ...previewsRef.current, [entry.path]: preview }
      setPreviews(previewsRef.current)
      patchTabStat(entry.path, result.file.size, result.file.mtime)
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

  loadPreviewRef.current = (entry, force, selection) => {
    void loadPreview(entry, force, selection)
  }

  refreshRef.current = (payload) => {
    const data = payload as { path?: unknown; state?: unknown; mtime?: unknown; size?: unknown }
    if (!activeTab || data.path !== activeTab.path || data.state !== 'ready') return
    const size = Number(data.size)
    const mtime = Number(data.mtime)
    if (!Number.isFinite(size) || !Number.isFinite(mtime)) return
    if (size === activeTab.size && mtime === activeTab.mtime) return
    if (editingPathRef.current === activeTab.path && draftsRef.current[activeTab.path]?.dirty) {
      notify('磁盘文件已更新；保存前请先重新加载，避免覆盖', 2500)
      return
    }
    const nextTab: WorkspaceTreeEntry = { ...activeTab, size, mtime }
    setTabs((current) => current.map((tab) => tab.path === nextTab.path ? { ...tab, size, mtime } : tab))
    setStatPatch({ path: nextTab.path, size, mtime, token: Date.now() })
    void loadPreview(nextTab, true, undefined, true)
  }

  // 订阅键只取「根 + 文件路径」这两样：activeTab 是对象，size/mtime 一变就是新对象，
  // 直接依赖它会每落盘一次就重连一次 SSE。先提成字符串再进依赖，语义一样且不会空转。
  const watchRootId = activeRoot?.id ?? ''
  const watchFilePath = activeTab && activeTab.type === 'file' ? activeTab.path : ''

  useEffect(() => {
    if (!visible || !watchRootId || !watchFilePath) return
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
  }, [visible, watchRootId, watchFilePath])

  function openFile(entry: WorkspaceTreeEntry) {
    if (!activeRoot || entry.type !== 'file') return
    selectFile(entry.path)
    setTabs((current) => current.some((tab) => tab.path === entry.path)
      ? current
      : [...current, { path: entry.path, name: entry.name, size: entry.size, mtime: entry.mtime, type: entry.type }])
    void loadPreview(entry)
  }

  function selectFile(path: string) {
    const tab = tabs.find((item) => item.path === path)
    if (tab) void loadPreview(tab)
    setActivePath(path)
    setPdfPageRequest((current) => current?.path === path ? current : undefined)
    setFileView((current) => current?.mode === 'files' || current?.path !== path ? null : current)
    if (filesLayout.mode === 'primary') setSplitMode('files', 'split')
    if (opensInReadingView(path)) {
      requestAnimationFrame(() => paneBody.current?.querySelector<HTMLElement>('[data-back-to-files]')?.focus({ preventScroll: true }))
    }
  }

  function showFileView(mode: FileReadingMode | 'files') {
    setFileView({ rootId: activeRootId, path: activePath, mode })
    if (mode === 'files') {
      requestAnimationFrame(() => paneBody.current?.querySelector<HTMLElement>('[aria-label="筛选文件"]')?.focus({ preventScroll: true }))
    }
  }

  function toggleReading() {
    if (reading && !canCompare) return
    readingLayout?.prepareReadingTransition()
    showFileView(reading && !comparing ? 'compare' : 'focus')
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
    const epoch = rootEpochRef.current
    setDrafts((current) => current[tab.path] ? { ...current, [tab.path]: { ...current[tab.path], saving: true, error: '', conflict: false } } : current)
    try {
      const result = await api.workspaceWrite(root.id, tab.path, draft.content, draft.baseHash)
      if (epoch !== rootEpochRef.current) return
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
      notify('已保存')
    } catch (e) {
      if (epoch !== rootEpochRef.current) return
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
    const epoch = rootEpochRef.current
    try {
      const result = await api.workspaceFile(root.id, tab.path)
      if (epoch !== rootEpochRef.current) return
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
      notify('已重新加载磁盘版本')
    } catch (e) {
      if (epoch === rootEpochRef.current) setError(e instanceof Error ? e.message : String(e))
    }
  }

  async function closeTab(path: string) {
    if (drafts[path]?.dirty && !(await confirmAction({ message: `「${tabs.find((tab) => tab.path === path)?.name ?? path}」有未保存修改，关闭会丢弃。确定？`, danger: true, confirmText: '关闭' }))) return
    const currentJourney = useFileJourney.getState().journey
    if (currentJourney?.sessionId === sessionId && currentJourney?.root.id === activeRootId && currentJourney?.file.path === path) {
      useFileJourney.setState({ journey: null })
    }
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
    setPdfPageRequest((current) => current?.path === path ? undefined : current)
    setTabs((current) => current.filter((tab) => tab.path !== path))
  }

  function beginJourney(tab: PreviewTab, destination: 'chat' | 'materials') {
    if (!sessionId || !readingLayout || !activeRoot) return
    showFileJourney({
      sessionId, root: activeRoot, file: tab, destination,
      pdfPosition: tab.path === activePath && previews[tab.path]?.kind === 'pdf' ? readRenderedPdfPosition(paneBody.current) : undefined,
      unsavedDraft: Boolean(drafts[tab.path]?.dirty),
    })
  }

  function addToChat(tab: PreviewTab) {
    if (!activeRoot) return
    const absolute = joinAbsolute(activeRoot.path, tab.path)
    beginJourney(tab, 'chat')
    emitFileContext(absolute, tab.name, sessionId)
    notify('已加入对话引用')
    readingLayout?.revealChat()
  }

  function addOfficeSelection(selection: OfficeSelection) {
    if (!activeRoot || !activeTab) return
    if (emitOfficeSelectionContext(activeRoot.path, activeTab.path, activeTab.name, selection, sessionId)) {
      beginJourney(activeTab, 'chat')
      notify('已引用 Office 选区，可在输入框移除')
      readingLayout?.revealChat()
    } else {
      setError('选区内容为空，无法加入引用')
    }
  }

  function copyPath(tab: PreviewTab) {
    void navigator.clipboard.writeText(tab.path).then(
      () => notify('已复制相对路径'),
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
    await buildWorkspaceCodeIndex({
      rootId: activeRoot.id,
      epoch: rootEpochRef.current,
      getEpoch: () => rootEpochRef.current,
      notify,
      setError,
      setIndexing,
    })
  }

  async function buildDocIndex() {
    if (!activeRoot || docIndexing) return
    await buildWorkspaceDocIndex({
      rootId: activeRoot.id,
      epoch: rootEpochRef.current,
      getEpoch: () => rootEpochRef.current,
      notify,
      setError,
      setDocIndexing,
      setDocStatus,
    })
  }

  function closeDocSearch() {
    docSearch.clearResult()
    setDocSearchOpen(false)
  }

  function openDocHit(hit: DocSearchHit) {
    if (!activeRoot) return
    const name = hit.relPath.split('/').pop() || hit.relPath
    openFile({ name, path: hit.relPath, type: 'file', size: 0, mtime: 0 })
    const page = hit.locator.page
    if (hit.format === 'pdf' && page !== undefined && Number.isInteger(page) && page > 0) {
      setPdfPageRequest({ rootId: activeRoot.id, path: hit.relPath, page })
    }
    setFilter('')
    setRevealPath({ path: hit.relPath, token: Date.now() })
  }

  /** 让文件树重新拉取：bump refreshToken 即可，树自己会重载。 */
  function refreshAfterWrite() {
    setRefreshToken((token) => token + 1)
  }

  const fileMutations = useFileMutations({
    activeRoot,
    onRefresh: refreshAfterWrite,
    onError: setError,
    onNotice: notify,
    onFileRemoved: (path) => void closeTab(path),
  })

  async function saveToLibrary(entry: { path: string; name: string; size: number }) {
    if (!activeRoot) return
    try {
      await saveWorkspaceEntryToLibrary(activeRoot, entry)
      notify('已收藏，可在会话资料中复用')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  function contextAction(action: FilesMenuAction, entry: WorkspaceTreeEntry) {
    setMenu(null)
    if (action === 'open') { openFile(entry); return }
    if (action === 'asset') { void saveToLibrary(entry); return }
    if (action === 'reveal') { revealEntry(entry); return }
    if (action === 'new-file') { void fileMutations.createInDirectory(entry.path, 'file'); return }
    if (action === 'new-folder') { void fileMutations.createInDirectory(entry.path, 'dir'); return }
    if (action === 'rename') { void fileMutations.renameEntry(entry); return }
    if (action === 'delete') { void fileMutations.deleteEntry(entry); return }
    if (!activeRoot) return
    if (action === 'copy') {
      void navigator.clipboard.writeText(entry.path).then(
        () => notify('已复制相对路径'),
        () => setError('复制失败，请检查剪贴板权限'),
      )
      return
    }
    const tab = { path: entry.path, name: entry.name, size: entry.size, mtime: entry.mtime, type: entry.type }
    openFile(entry)
    addToChat(tab)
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
    <div ref={paneBody} className="relative flex min-h-0 flex-1 flex-col gap-2">
      {splitMode !== 'secondary' && (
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
        onToggleDocSearch={docSearchOpen ? closeDocSearch : () => setDocSearchOpen(true)}
        showIgnored={showIgnored}
        onToggleIgnored={() => setShowIgnored((value) => !value)}
        docQuery={docSearch.query}
        onDocQuery={docSearch.changeQuery}
        onSearchDocs={() => void docSearch.search()}
        onCloseDocSearch={closeDocSearch}
        docSearchResult={docSearch.result}
        onOpenDocHit={openDocHit}
      />
      )}

      <FilesNoticeBar error={error} notice={notice} onClose={() => { setError(''); clearNotice() }} />
      {splitMode === 'primary' && activeTab && (
        <Button variant="secondary" size="xs" className="max-w-full self-start" onClick={() => selectFile(activePath)}>
          <span className="truncate">返回 {activeTab.name}</span>
        </Button>
      )}

      <SplitFrame
        className="flex-1"
        mode={splitMode}
        ratio={filesLayout.ratio}
        defaultRatio={SPLIT_DEFAULTS.files.ratio}
        minRatio={SPLIT_BOUNDS.files.min}
        maxRatio={SPLIT_BOUNDS.files.max}
        snapPoints={SPLIT_SNAP_POINTS.files}
        primaryLabel="文件树"
        secondaryLabel="文件预览"
        onModeChange={(mode) => setSplitMode('files', mode)}
        onRatioChange={(ratio) => setSplitRatio('files', ratio)}
        primary={(
          <div className="flex min-h-0 flex-1 flex-col">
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
        )}
        secondary={(
          <FilePreview
            tabs={tabs}
            activePath={activePath}
            rootLabel={activeRoot.label}
            sessionId={sessionId}
            rootId={activeRoot.id}
            rootPath={activeRoot.path}
            preview={activePreview}
            pdfPageRequest={pdfPageRequest?.rootId === activeRoot.id && pdfPageRequest.path === activePath ? pdfPageRequest : undefined}
            editing={editingPath === activePath}
            draft={activeDraft}
            dirtyPaths={dirtyPaths}
            reading={Boolean(reading)}
            onBackToFiles={() => showFileView('files')}
            onToggleReading={readingLayout ? toggleReading : undefined}
            canCompare={canCompare}
            comparing={comparing}
            onSelect={selectFile}
            onClose={(path) => void closeTab(path)}
            onNavigate={(path) => {
              showFileView('files')
              setFilter('')
              setRevealPath({ path, token: Date.now() })
            }}
            onAddToChat={addToChat}
            onSaveAsset={(tab) => void saveToLibrary(tab)}
            onViewSavedAsset={readingLayout && sessionId && activeTab && !disabledPanes.includes('materials') && savedAsset
              ? () => beginJourney(activeTab, 'materials')
              : undefined}
            onOfficeSelection={addOfficeSelection}
            onRevealChat={readingLayout?.revealChat}
            onRefreshPreview={(tab, selection) => { if (previewEpoch === rootEpochRef.current) loadPreviewRef.current(tab, true, selection) }}
            onReveal={reveal}
            onCopyPath={copyPath}
            onOpenExternal={openExternal}
            onToggleEdit={toggleEdit}
            onChangeDraft={changeDraft}
            onSave={() => void saveDraft()}
            onReload={() => void reloadDraft()}
          />
        )}
      />

      {menu && <FilesContextMenu entry={menu.entry} x={menu.x} y={menu.y} onAction={contextAction} />}
    </div>
  )
}
