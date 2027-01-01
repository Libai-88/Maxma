/**
 * 统一资料面板：一个列表同时呈现本会话资料（AI 可读、带来源）与跨会话收藏。
 * 底层复用原会话材料库与素材收藏存储，不新增第三份存储，也不迁移旧数据。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ExternalLink, FileText, FolderOpen, Frame, Image as ImageIcon, ImagePlus, LibraryBig, Loader2, MessageSquarePlus, Presentation, RefreshCw, Search, Trash2, X } from 'lucide-react'

import { api } from '@/api'
import type { SessionMaterial, SessionMaterialIndex } from '@/api/materials'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { saveImageFileToLibrary, sendAssetToChat, sendAssetToPane, workspaceAssetSourceKey } from '@/lib/assetActions'
import { useFileJourney } from '@/stores/fileJourney'
import { FileSourceSlip, ReturnToOriginal } from './FileSourceSlip'
import {
  assetSendTargets,
  assetSourceShort,
  buildUnifiedLibraryItems,
  filterUnifiedLibraryItems,
  type LibraryKindFilter,
  type LibraryScope,
  type UnifiedLibraryItem,
} from '@/lib/assetLibrary'
import { deliverMaterial } from '@/lib/materialActions'
import { subscribeMaterialAdded } from '@/lib/materialUpdates'
import { formatDate } from '@/lib/datetime'
import { formatBytes } from '@/lib/fileMeta'
import { playInterfaceCue } from '@/lib/interfaceSounds'
import { cn } from '@/lib/utils'
import { useAssetStore } from '@/stores/assets'
import { useSessionStore } from '@/stores/session'
import { useRuntimeRunsStore } from '@/stores/runtimeRuns'
import { useTaskRunbooksStore } from '@/stores/taskRunbooks'
import type { WorkbenchPaneProps } from './paneProps'
import { EvidenceSection } from './EvidenceSection'

const SCOPE_FILTERS: ReadonlyArray<{ id: LibraryScope; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'session', label: '本会话' },
  { id: 'saved', label: '已收藏' },
]

const KIND_FILTERS: ReadonlyArray<{ id: LibraryKindFilter; label: string }> = [
  { id: 'all', label: '全部类型' },
  { id: 'image', label: '图片' },
  { id: 'text', label: '文字' },
  { id: 'file', label: '文件' },
]

const KIND_LABEL: Record<UnifiedLibraryItem['kind'], string> = {
  image: '图片',
  text: '文字',
  file: '文件',
}

const MAX_IMPORT_FILES = 20
const libraryDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' })

/** 资料来源的紧凑标签：URL 取域名，非 URL 截短文本。 */
export function materialSourceLabel(source: string): string {
  const trimmed = (source || '').trim()
  if (!trimmed) return ''
  try {
    const url = new URL(trimmed)
    if (url.hostname) return url.hostname.replace(/^www\./, '')
  } catch { /* 非 URL 文本 */ }
  return trimmed.length > 16 ? `${trimmed.slice(0, 16)}…` : trimmed
}

/** 按会话统计研究记录对各 materialId 的引用次数（纯函数）。 */
export function countMaterialReferences(
  entries: Array<{ sessionKey: string; summary?: { researchMaterialIds?: string[] } }>,
  sessionId: string,
): Map<string, number> {
  const counts = new Map<string, number>()
  if (!sessionId) return counts
  for (const entry of entries) {
    if (entry.sessionKey !== sessionId) continue
    for (const id of new Set(entry.summary?.researchMaterialIds ?? [])) {
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
  }
  return counts
}

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

type MaterialPreview =
  | { key: string; status: 'loading' }
  | { key: string; status: 'ready'; material: SessionMaterial }
  | { key: string; status: 'error'; message: string }

export function MaterialsPane({ sessionId, visible }: WorkbenchPaneProps) {
  const library = <LibraryContent key={sessionId} sessionId={sessionId} active={visible} />
  return sessionId ? <EvidenceSection key={sessionId} sessionId={sessionId} active={visible}>{library}</EvidenceSection> : library
}

function LibraryContent({ sessionId, active }: { sessionId?: string; active: boolean }) {
  const journey = useFileJourney((state) => state.journey?.sessionId === sessionId && state.journey?.destination === 'materials' ? state.journey : null)
  const journeyAssetRef = useRef<HTMLElement>(null)
  const returnToFileRef = useRef<HTMLButtonElement>(null)
  const assetItems = useAssetStore((state) => state.items)
  const assetsLoaded = useAssetStore((state) => state.loaded)
  const assetsLoading = useAssetStore((state) => state.loading)
  const persisted = useAssetStore((state) => state.persisted)
  const loadAssets = useAssetStore((state) => state.load)
  const removeAsset = useAssetStore((state) => state.remove)

  const [matItems, setMatItems] = useState<SessionMaterialIndex[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [matLoading, setMatLoading] = useState(Boolean(sessionId))
  const [matLoaded, setMatLoaded] = useState(false)
  const [scope, setScope] = useState<LibraryScope>('all')
  const [kindFilter, setKindFilter] = useState<LibraryKindFilter>('all')
  const [query, setQuery] = useState('')
  const [preview, setPreview] = useState<MaterialPreview | null>(null)
  const [openAssetKey, setOpenAssetKey] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [importing, setImporting] = useState(false)
  const [deletingKey, setDeletingKey] = useState<string | null>(null)
  const [sending, setSending] = useState<{ key: string; target: string } | null>(null)

  const fileRef = useRef<HTMLInputElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const deliveryRef = useRef<{ key: string; target: string } | null>(null)
  const listRequest = useRef(0)
  const deletedIds = useRef(new Set<string>())
  const mounted = useRef(false)
  const activeRef = useRef(active)

  const runbookEntries = useTaskRunbooksStore((state) => state.entries)
  const refCounts = useMemo(
    () => countMaterialReferences(Object.values(runbookEntries), sessionId ?? ''),
    [runbookEntries, sessionId],
  )
  const materialsSync = useRuntimeRunsStore((state) => (sessionId ? state.sync[sessionId]?.materials : undefined))

  useEffect(() => {
    mounted.current = true
    void loadAssets()
    return () => { mounted.current = false }
  }, [loadAssets])

  useEffect(() => {
    activeRef.current = active
    if (active) deliveryRef.current = null
    return () => { activeRef.current = false; deliveryRef.current = null }
  }, [active])

  const loadMaterials = useCallback(async (before?: string) => {
    if (!sessionId) return
    const requestId = ++listRequest.current
    setMatLoading(true)
    setError('')
    useRuntimeRunsStore.getState().setSyncStatus('materials', sessionId, 'syncing')
    try {
      const result = await api.listMaterials(sessionId, { limit: 50, before })
      if (listRequest.current !== requestId) return
      const materials = result.materials.filter((item) => !deletedIds.current.has(item.id))
      setMatItems((current) => before ? [...current, ...materials] : materials)
      setNextCursor(result.nextCursor)
      setMatLoaded(true)
      useRuntimeRunsStore.getState().setSyncStatus('materials', sessionId, 'idle')
      if (!before) {
        setPreview((current) => current && materials.some((item) => `material:${item.id}` === current.key) ? current : null)
      }
    } catch (reason) {
      if (listRequest.current === requestId) {
        setError(messageOf(reason))
        useRuntimeRunsStore.getState().setSyncStatus('materials', sessionId, 'error')
      }
    } finally {
      if (listRequest.current === requestId) setMatLoading(false)
    }
  }, [sessionId])

  useEffect(() => {
    if (!sessionId) return
    const requestCounter = listRequest
    void loadMaterials()
    const unsubscribe = subscribeMaterialAdded(sessionId, () => { void loadMaterials() })
    return () => {
      unsubscribe()
      requestCounter.current++
    }
  }, [loadMaterials, sessionId])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 2800)
    return () => window.clearTimeout(timer)
  }, [notice])

  const allItems = useMemo(
    () => buildUnifiedLibraryItems(assetItems, matItems),
    [assetItems, matItems],
  )
  const scopedItems = useMemo(
    () => filterUnifiedLibraryItems(allItems, scope, 'all', ''),
    [allItems, scope],
  )
  const journeyItem = journey && allItems.find((item) => item.asset?.sourceKey === workspaceAssetSourceKey(journey.root.id, journey.file.path))
  const filteredItems = useMemo(() => filterUnifiedLibraryItems(scopedItems, 'all', kindFilter, query), [scopedItems, kindFilter, query])
  const visibleItems = useMemo(() => journeyItem ? [journeyItem, ...filteredItems.filter((item) => item.key !== journeyItem.key)] : filteredItems, [filteredItems, journeyItem])
  const journeyOutsideFilter = journeyItem && !filteredItems.some((item) => item.key === journeyItem.key)

  const journeyItemKey = journeyItem ? journeyItem.key : null
  useEffect(() => {
    if (!active || !journey) return
    returnToFileRef.current?.focus({ preventScroll: true })
  }, [active, journey])
  useEffect(() => {
    if (active && journeyItemKey && document.activeElement === returnToFileRef.current) {
      journeyAssetRef.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [active, journey, journeyItemKey])
  const scopeCounts = useMemo(() => ({
    all: allItems.length,
    session: matItems.length,
    saved: assetItems.length,
  }), [allItems.length, assetItems.length, matItems.length])
  const kindCounts = useMemo(() => ({
    all: scopedItems.length,
    image: scopedItems.filter((item) => item.kind === 'image').length,
    text: scopedItems.filter((item) => item.kind === 'text').length,
    file: scopedItems.filter((item) => item.kind === 'file').length,
  }), [scopedItems])

  const busy = Boolean(sending || deletingKey || importing)

  function clearSearch() {
    setQuery('')
    searchRef.current?.focus()
  }

  const hasFilters = Boolean(query.trim() || scope !== 'all' || kindFilter !== 'all')
  function clearFilters() {
    setScope('all')
    setKindFilter('all')
    clearSearch()
  }

  function reportActionError(message: string) {
    if (!mounted.current) return
    setError(message)
    if (activeRef.current) void playInterfaceCue('interrupted')
  }

  async function toggleItemPreview(item: UnifiedLibraryItem): Promise<void> {
    if (item.origin === 'asset') {
      setOpenAssetKey((current) => current === item.key ? null : item.key)
      return
    }
    if (!sessionId) return
    if (preview?.key === item.key && preview.status !== 'error') {
      setPreview(null)
      return
    }
    setOpenAssetKey(null)
    const pending: MaterialPreview = { key: item.key, status: 'loading' }
    setPreview(pending)
    try {
      const { material } = await api.getMaterial(sessionId, item.id)
      setPreview((current) => current === pending ? { key: item.key, status: 'ready', material } : current)
    } catch (reason) {
      const message = messageOf(reason)
      setPreview((current) => current === pending ? { key: item.key, status: 'error', message } : current)
    }
  }

  async function sendItem(item: UnifiedLibraryItem, target: 'chat' | 'canvas' | 'deck'): Promise<void> {
    if (sending || deletingKey) return
    const pending = { key: item.key, target }
    deliveryRef.current = pending
    const isCurrent = () => deliveryRef.current === pending && (!sessionId || useSessionStore.getState().sessionId === sessionId)
    setSending(pending)
    setError('')
    setNotice('')
    try {
      if (item.origin === 'asset' && item.asset) {
        if (target === 'chat') {
          const outcome = sendAssetToChat(item.asset, sessionId)
          if (!outcome) throw new Error('这个收藏没有可发送的内容')
          setNotice(outcome === 'image' ? '已把图片发到对话输入框' : outcome === 'file' ? '已把文件加入对话引用' : '已把链接加入对话引用')
        } else if (sendAssetToPane(item.asset, target, sessionId)) {
          setNotice(target === 'canvas' ? '已发送到画布' : '已发送到演示')
        } else {
          throw new Error('只有图片收藏可以发送到画布或演示')
        }
        deliveryRef.current = null
        setSending(null)
        return
      }

      if (!sessionId) throw new Error('先在左侧选择一个会话')
      const material = preview?.key === item.key && preview.status === 'ready'
        ? preview.material
        : (await api.getMaterial(sessionId, item.id)).material
      if (!isCurrent()) return
      if (material.id !== item.id) throw new Error('读取到的资料与所选条目不一致')
      await deliverMaterial(material, target, sessionId, isCurrent)
      if (isCurrent() && target === 'chat') {
        setNotice(material.kind === 'image' ? '已把图片发到对话输入框' : '已加入对话上下文，发送消息时一并提交')
      }
    } catch (reason) {
      if (isCurrent()) reportActionError(`无法使用这份资料：${messageOf(reason)}`)
    } finally {
      if (isCurrent()) {
        deliveryRef.current = null
        setSending(null)
      }
    }
  }

  async function removeItem(item: UnifiedLibraryItem): Promise<void> {
    if (deletingKey || sending) return
    setDeletingKey(item.key)
    try {
      if (item.origin === 'asset') {
        await removeAsset(item.id)
        setOpenAssetKey((current) => current === item.key ? null : current)
        setNotice('已从资料库移除收藏（不影响源文件）')
        return
      }
      if (!sessionId) return
      const confirmed = await confirmAction({
        title: '删除资料',
        message: `删除本会话资料「${item.title}」？原始文件不会被删除。`,
        confirmText: '删除',
        danger: true,
      })
      if (!confirmed || !mounted.current) return
      setError('')
      await api.deleteMaterial(sessionId, item.id)
      deletedIds.current.add(item.id)
      setMatItems((previous) => previous.filter((entry) => entry.id !== item.id))
      setPreview((current) => current?.key === item.key ? null : current)
      setNotice('已删除本会话资料')
    } catch (reason) {
      reportActionError(messageOf(reason))
    } finally {
      setDeletingKey(null)
    }
  }

  async function importFiles(files: FileList | null): Promise<void> {
    const list = files ? Array.from(files) : []
    if (list.length === 0) return
    setImporting(true)
    setError('')
    const selected = list.slice(0, MAX_IMPORT_FILES)
    const failures: string[] = []
    let added = 0
    for (const file of selected) {
      try {
        await saveImageFileToLibrary(file, { sourceKind: 'import', sourceLabel: '本地导入' })
        added += 1
      } catch (reason) {
        failures.push(`${file.name}：${messageOf(reason)}`)
      }
    }
    setImporting(false)
    if (added > 0) setNotice(`已收藏 ${added} 张图片到资料库（跨会话可用）${list.length > selected.length ? '，超出部分已跳过' : ''}`)
    if (failures.length > 0) reportActionError(failures.join('；'))
  }

  function openPath(path: string, mode: 'reveal' | 'external'): void {
    const bridge = window.maxmaDesktop
    const run = mode === 'external' ? bridge?.openPath : bridge?.revealPath
    if (!run) {
      reportActionError('要用系统打开这份文件，请切到 Maxma 桌面版。')
      return
    }
    void run(path).catch((reason) => reportActionError(messageOf(reason)))
  }

  function refreshAll(): void {
    void loadAssets(true)
    if (sessionId) void loadMaterials()
  }

  const bannerText = error || notice
  const initialLoading = (!matLoaded && matLoading && allItems.length === 0) || (!assetsLoaded && assetsLoading && allItems.length === 0)

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2" data-library-pane="true">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--nd-rule)] pb-2" data-materials-sync={materialsSync ?? 'idle'}>
        <div className="min-w-0 flex-1">
          <h2 className="font-editorial text-title font-semibold text-foreground">资料</h2>
        </div>
        <Button variant="outline" size="xs" disabled={importing} onClick={() => fileRef.current?.click()}>
          {importing ? <Loader2 className="mr-1 size-3 animate-spin" /> : <ImagePlus className="mr-1 size-3" />}
          导入图片
        </Button>
        <Button variant="ghost" size="icon-xs" aria-label="刷新资料清单" title="刷新" disabled={matLoading} onClick={refreshAll}>
          <RefreshCw className={cn('size-3.5', matLoading && 'animate-spin')} />
        </Button>
      </header>
      {journey && (
        <FileSourceSlip
          data-library-file-journey
          journey={journey}
          label={journeyItem ? '资料库收藏' : '来自原件'}
          actions={<ReturnToOriginal ref={returnToFileRef} journey={journey} />}
          detail={journeyOutsideFilter ? '这份收藏单独保留在列表顶部，你的筛选还在。' : undefined}
        />
      )}

      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        className="hidden"
        aria-label="导入图片到资料库"
        onChange={(event) => {
          void importFiles(event.target.files)
          event.target.value = ''
        }}
      />

      <div className="relative shrink-0">
        <Search className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          ref={searchRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索名称、说明或来源"
          aria-label="搜索资料"
          className="h-9 rounded-md bg-[var(--nd-paper-sunken)] pl-7 pr-8 text-ui"
          onKeyDown={(event) => {
            if (event.key === 'Escape' && query && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault()
              event.stopPropagation()
              clearSearch()
            }
          }}
        />
        {query && (
          <button
            type="button"
            aria-label="清空资料搜索"
            title="清空搜索"
            onClick={clearSearch}
            className="absolute right-1.5 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-[var(--nd-rule)] pb-2">
        <div role="group" aria-label="资料范围" className="flex flex-wrap items-center gap-0.5 rounded-md bg-[var(--nd-paper-sunken)] p-0.5">
          {SCOPE_FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={scope === item.id}
              onClick={() => setScope(item.id)}
              className="inline-flex min-h-8 items-center gap-1 rounded-sm px-2 text-caption text-muted-foreground hover:text-foreground aria-pressed:bg-[var(--nd-reference-paper)] aria-pressed:font-medium aria-pressed:text-[var(--nd-reference-ink)]"
            >
              {item.label}
              <span className="text-micro tabular-nums text-muted-foreground">{scopeCounts[item.id]}</span>
            </button>
          ))}
        </div>
        <select
          aria-label="资料类型"
          className="h-8 max-w-full rounded-md border border-border bg-[var(--nd-paper)] px-2 text-caption text-foreground"
          value={kindFilter}
          onChange={(event) => setKindFilter(event.target.value as LibraryKindFilter)}
        >
          {KIND_FILTERS.map((item) => <option key={item.id} value={item.id}>{item.label} ({kindCounts[item.id]})</option>)}
        </select>
      </div>
      {hasFilters && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 text-caption text-muted-foreground">
          <p role="status">匹配 {filteredItems.length} 份资料</p>
          <Button variant="ghost" size="xs" onClick={clearFilters}>清除筛选</Button>
        </div>
      )}

      {bannerText && (
        <div role={error ? 'alert' : 'status'} className={cn(
          'flex shrink-0 items-start justify-between gap-2 rounded-md border px-2 py-1.5 text-micro',
          error ? 'border-destructive/40 bg-destructive/10 text-destructive' : 'border-border bg-accent/40 text-muted-foreground',
        )}>
          <span className="min-w-0 flex-1 break-words">{bannerText}</span>
          <button type="button" aria-label="关闭提示" onClick={() => { setError(''); setNotice('') }}>
            <X className="size-3" />
          </button>
        </div>
      )}

      {!persisted && assetsLoaded && (
        <p className="shrink-0 rounded-md border border-border bg-accent/30 px-2.5 py-1.5 text-micro text-muted-foreground">
          本地存储不可用：已收藏图片在本次运行仍可使用，重启后不会保留。
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin pr-0.5">
        {initialLoading ? (
          <div className="flex h-full items-center justify-center gap-2 text-caption text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />正在读取资料…
          </div>
        ) : allItems.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 border-y border-dashed border-border/70 p-6 text-center">
            <LibraryBig className="size-7 text-muted-foreground" aria-hidden="true" />
            <div>
              <p className="text-caption text-foreground">手边还没有资料</p>
              <p className="mt-1 text-micro text-muted-foreground">
                遇到想留着的文件或网页，就收藏到这里。图片也能直接导进来。
              </p>
            </div>
            <Button variant="outline" size="xs" disabled={importing} onClick={() => fileRef.current?.click()}>
              <ImagePlus className="mr-1 size-3" />导入图片
            </Button>
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
            <p className="text-caption text-muted-foreground">没找到这份资料，试试换个词或放宽筛选。</p>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {visibleItems.map((item) => {
              const itemPreview = item.origin === 'material' && preview?.key === item.key ? preview : null
              const open = item.origin === 'asset' ? openAssetKey === item.key : itemPreview !== null
              const detail = itemPreview?.status === 'ready' ? itemPreview.material : null
              const asset = item.asset
              const targets = asset ? assetSendTargets(asset) : null
              const canPane = item.origin === 'material' ? Boolean(sessionId) : Boolean(targets?.canvas)
              const refs = item.origin === 'material' ? (refCounts.get(item.id) ?? 0) : 0
              const created = formatDate(item.createdAt)
              const kindLabel = asset?.kind === 'file' && asset.url && !asset.path ? '网页链接' : KIND_LABEL[item.kind]
              const source = item.origin === 'material' ? materialSourceLabel(item.source) : asset && assetSourceShort(asset.sourceKind)

              return (
                <article
                  key={item.key}
                  ref={item === journeyItem ? journeyAssetRef : undefined}
                  className={cn('rounded-lg border bg-[var(--nd-paper)]', item === journeyItem ? 'border-[var(--nd-reference-color)]' : open ? 'border-[var(--nd-rule-strong)]' : 'border-[var(--nd-rule)]')}
                  data-library-journey-item={item === journeyItem || undefined}
                  data-library-scope={item.origin === 'material' ? 'session' : 'saved'}
                  {...(item.origin === 'material'
                    ? { 'data-material-id': item.id, 'data-material-refs': refs, 'data-material-source': item.source }
                    : { 'data-asset-id': item.id })}
                >
                  <div className="flex items-start gap-1.5 p-2.5">
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => void toggleItemPreview(item)}
                      className="flex min-h-9 min-w-0 flex-1 items-start gap-2 rounded-sm text-left"
                    >
                      {asset?.kind === 'image' && asset.dataUrl ? (
                        <img src={asset.dataUrl} alt="" loading="lazy" className="size-7 shrink-0 rounded-md object-cover" />
                      ) : (
                        <span className="grid size-7 shrink-0 place-items-center rounded-md bg-muted/60 text-muted-foreground">
                          {item.kind === 'image' ? <ImageIcon className="size-3.5" aria-hidden="true" /> : <FileText className="size-3.5" aria-hidden="true" />}
                        </span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-ui font-medium text-foreground" title={item.title}>{item.title}</span>
                        {item.origin === 'material' && item.summary && (
                          <span className="mt-0.5 block truncate text-micro text-muted-foreground" title={item.summary}>{item.summary}</span>
                        )}
                        <span className="mt-1 flex flex-wrap items-center gap-1 text-micro text-muted-foreground">
                          <span className="rounded bg-muted/70 px-1.5 py-0.5 text-micro text-muted-foreground">
                            {item.origin === 'material' ? '本会话' : '已收藏'}
                          </span>
                          <span>
                            {kindLabel}
                            {item.bytes > 0 && ` · ${formatBytes(item.bytes)}`}
                            {created && <> · <time dateTime={new Date(item.createdAt).toISOString()} title={created}>{libraryDate.format(item.createdAt)}</time></>}
                            {refs > 0 && ` · 引用 ${refs}`}
                            {source && source !== kindLabel && !(kindLabel === '网页链接' && source === '网页') && ` · ${source}`}
                          </span>
                        </span>
                      </span>
                      <ChevronDown className={cn('mt-1 size-3.5 shrink-0 text-muted-foreground', open && 'rotate-180')} aria-hidden />
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-1 px-2 pb-2">
                    <Button
                      variant="outline"
                      size="xs"
                      aria-label={`加入对话：${item.title}`}
                      title="文字加入对话上下文，图片发到输入框，文件/链接作为引用"
                      disabled={busy || (targets ? !targets.chat : !sessionId)}
                      onClick={() => void sendItem(item, 'chat')}
                    >
                      {sending?.key === item.key && sending.target === 'chat' ? <Loader2 className="size-3 animate-spin" /> : <MessageSquarePlus className="size-3" />}
                      加入对话
                    </Button>
                    {open && canPane && <Button
                      variant="outline"
                      size="xs"
                      aria-label={`插入画布：${item.title}`}
                      disabled={busy}
                      onClick={() => void sendItem(item, 'canvas')}
                    >
                      {sending?.key === item.key && sending.target === 'canvas' ? <Loader2 className="size-3 animate-spin" /> : <Frame className="size-3" />}
                      插入画布
                    </Button>}
                    {open && canPane && <Button
                      variant="outline"
                      size="xs"
                      aria-label={`插入演示：${item.title}`}
                      disabled={busy}
                      onClick={() => void sendItem(item, 'deck')}
                    >
                      {sending?.key === item.key && sending.target === 'deck' ? <Loader2 className="size-3 animate-spin" /> : <Presentation className="size-3" />}
                      插入演示
                    </Button>}
                    {open && targets?.reveal && asset?.path && (
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`在文件夹中显示 ${asset.name}`}
                        title="在文件夹中显示"
                        disabled={busy}
                        onClick={() => openPath(asset.path!, 'reveal')}
                      >
                        <FolderOpen className="size-3.5" />
                      </Button>
                    )}
                    {open && targets?.external && asset?.path && (
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`系统打开 ${asset.name}`}
                        title="系统打开"
                        disabled={busy}
                        onClick={() => openPath(asset.path!, 'external')}
                      >
                        <ExternalLink className="size-3.5" />
                      </Button>
                    )}
                    {open && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={item.origin === 'material' ? `删除材料 ${item.title}` : `从资料库移除 ${item.title}`}
                        title={item.origin === 'material' ? '删除资料（不影响原始文件）' : '从资料库移除（不影响源文件）'}
                        disabled={busy}
                        onClick={() => void removeItem(item)}
                      >
                        {deletingKey === item.key ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
                      </Button>
                    )}
                  </div>

                  {open && (
                    <div className="border-t border-border/70 p-2">
                      {item.origin === 'asset' && asset ? (
                        <div className="flex flex-col gap-1">
                          {asset.kind === 'image' && asset.dataUrl && (
                            <img src={asset.dataUrl} alt={asset.name} className="max-h-64 w-full rounded-md bg-muted/40 object-contain" />
                          )}
                          {asset.sourceLabel && <p className="text-micro text-muted-foreground">{asset.sourceLabel}</p>}
                          {asset.path && <p className="break-all text-micro text-muted-foreground">路径：{asset.path}</p>}
                          {asset.url && <p className="break-all text-micro text-muted-foreground">链接：{asset.url}</p>}
                        </div>
                      ) : itemPreview?.status === 'loading' ? (
                        <div className="flex items-center justify-center gap-2 py-4 text-micro text-muted-foreground">
                          <Loader2 className="size-3 animate-spin" />正在读取…
                        </div>
                      ) : itemPreview?.status === 'error' ? (
                        <div className="flex items-start justify-between gap-2 text-micro text-destructive" role="alert">
                          <span className="min-w-0 break-words">{itemPreview.message}</span>
                          <Button variant="ghost" size="xs" onClick={() => void toggleItemPreview(item)}>重试</Button>
                        </div>
                      ) : detail?.kind === 'image' ? (
                        <img src={detail.content} alt={detail.title} className="max-h-64 w-full rounded-md bg-muted/40 object-contain" />
                      ) : detail ? (
                        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2 text-micro text-foreground scrollbar-thin">
                          {detail.content}
                        </pre>
                      ) : null}
                      {detail?.source && (
                        <p className="mt-1 break-all text-micro text-muted-foreground">来源：{detail.source}</p>
                      )}
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        )}
        {sessionId && nextCursor && (
          <div className="flex justify-center py-2">
            <Button variant="ghost" size="xs" disabled={matLoading} onClick={() => void loadMaterials(nextCursor)}>
              {matLoading ? '正在读取…' : '加载更多本会话资料'}
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
