/**
 * MaterialsPane — 会话材料库。
 *
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Boxes, FileText, Frame, Image as ImageIcon, Loader2, MessageSquarePlus, Presentation, RefreshCw, Search, Trash2, X } from 'lucide-react'

import { api } from '@/api'
import type { SessionMaterial, SessionMaterialIndex } from '@/api/materials'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { formatDate } from '@/lib/datetime'
import { formatBytes } from '@/lib/fileMeta'
import { deliverMaterial, type MaterialDeliveryTarget } from '@/lib/materialActions'
import { subscribeMaterialAdded } from '@/lib/materialUpdates'
import { cn } from '@/lib/utils'
import { useSessionStore } from '@/stores/session'
import { useRuntimeRunsStore } from '@/stores/runtimeRuns'
import { useTaskRunbooksStore } from '@/stores/taskRunbooks'
import type { WorkbenchPaneProps } from './paneProps'

type FilterId = 'all' | 'image' | 'text'

const FILTERS: ReadonlyArray<{ id: FilterId; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'image', label: '图片' },
  { id: 'text', label: '文字' },
]

const KIND_LABEL: Record<SessionMaterialIndex['kind'], string> = {
  image: '图片',
  text: '文字',
}

const DELIVERY_ACTIONS = [
  { target: 'canvas', label: '插入画布', icon: Frame },
  { target: 'deck', label: '插入演示', icon: Presentation },
  { target: 'chat', label: '加入对话上下文', icon: MessageSquarePlus },
] as const

type PendingDelivery = { id: string; target: MaterialDeliveryTarget }

function matchesQuery(item: SessionMaterialIndex, query: string): boolean {
  if (!query) return true
  return `${item.title} ${item.summary} ${item.source}`.toLowerCase().includes(query)
}

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

/** 材料来源的紧凑标签：URL 取域名，非 URL 截短文本；纯函数便于单测。 */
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

type MaterialPreview =
  | { id: string; status: 'loading' }
  | { id: string; status: 'ready'; material: SessionMaterial }
  | { id: string; status: 'error'; message: string }

export function MaterialsPane({ sessionId, visible }: WorkbenchPaneProps) {
  return <SessionMaterials key={sessionId} sessionId={sessionId} active={visible} />
}

function SessionMaterials({ sessionId, active }: { sessionId?: string; active: boolean }) {
  const [items, setItems] = useState<SessionMaterialIndex[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(Boolean(sessionId))
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<FilterId>('all')
  const [preview, setPreview] = useState<MaterialPreview | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [sending, setSending] = useState<PendingDelivery | null>(null)
  const deliveryRef = useRef<PendingDelivery | null>(null)
  const listRequest = useRef(0)
  const deletedIds = useRef(new Set<string>())
  const mounted = useRef(false)
  const runbookEntries = useTaskRunbooksStore((state) => state.entries)
  const refCounts = useMemo(
    () => countMaterialReferences(Object.values(runbookEntries), sessionId ?? ''),
    [runbookEntries, sessionId],
  )
  const materialsSync = useRuntimeRunsStore((state) => (sessionId ? state.sync[sessionId]?.materials : undefined))

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useLayoutEffect(() => {
    if (active) setSending(null)
    return () => { deliveryRef.current = null }
  }, [active])

  const load = useCallback(async (before?: string) => {
    if (!sessionId) return
    const requestId = ++listRequest.current
    setLoading(true)
    setError('')
    useRuntimeRunsStore.getState().setSyncStatus('materials', sessionId, 'syncing')
    try {
      const result = await api.listMaterials(sessionId, { limit: 50, before })
      if (listRequest.current !== requestId) return
      const materials = result.materials.filter((item) => !deletedIds.current.has(item.id))
      setItems((current) => before ? [...current, ...materials] : materials)
      setNextCursor(result.nextCursor)
      useRuntimeRunsStore.getState().setSyncStatus('materials', sessionId, 'idle')
      if (!before) {
        setPreview((current) => current && materials.some((item) => item.id === current.id) ? current : null)
      }
    } catch (reason) {
      if (listRequest.current === requestId) {
        setError(messageOf(reason))
        useRuntimeRunsStore.getState().setSyncStatus('materials', sessionId, 'error')
      }
    } finally {
      if (listRequest.current === requestId) setLoading(false)
    }
  }, [sessionId])

  useEffect(() => {
    if (!active || !sessionId) return
    void load()
    const unsubscribe = subscribeMaterialAdded(sessionId, () => { void load() })
    return () => {
      unsubscribe()
      listRequest.current++
    }
  }, [active, load, sessionId])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 2800)
    return () => window.clearTimeout(timer)
  }, [notice])

  const counts = useMemo(() => ({
    all: items.length,
    image: items.filter((item) => item.kind === 'image').length,
    text: items.filter((item) => item.kind === 'text').length,
  }), [items])

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return items.filter((item) => (filter === 'all' || item.kind === filter) && matchesQuery(item, needle))
  }, [items, filter, query])

  async function togglePreview(id: string): Promise<void> {
    if (!sessionId) return
    if (preview?.id === id && preview.status !== 'error') {
      setPreview(null)
      return
    }
    const pending: MaterialPreview = { id, status: 'loading' }
    setPreview(pending)
    try {
      const { material } = await api.getMaterial(sessionId, id)
      setPreview((current) => current === pending ? { id, status: 'ready', material } : current)
    } catch (reason) {
      const message = messageOf(reason)
      setPreview((current) => current === pending ? { id, status: 'error', message } : current)
    }
  }

  async function sendMaterial(id: string, target: MaterialDeliveryTarget): Promise<void> {
    if (!sessionId || !active || deliveryRef.current || deletingId) return
    const pending = { id, target }
    deliveryRef.current = pending
    const isCurrent = () => deliveryRef.current === pending && useSessionStore.getState().sessionId === sessionId
    setSending(pending)
    setError('')
    setNotice('')
    try {
      const material = preview?.id === id && preview.status === 'ready'
        ? preview.material
        : (await api.getMaterial(sessionId, id)).material
      if (!isCurrent()) return
      if (material.id !== id) throw new Error('读取到的材料与所选材料不一致')
      await deliverMaterial(material, target, sessionId, isCurrent)
      if (isCurrent() && target === 'chat') setNotice('已加入对话上下文，发送消息时一并提交')
    } catch (reason) {
      if (isCurrent()) setError(`无法使用材料：${messageOf(reason)}`)
    } finally {
      if (isCurrent()) {
        deliveryRef.current = null
        setSending(null)
      }
    }
  }

  async function removeMaterial({ id, title }: SessionMaterialIndex): Promise<void> {
    if (!sessionId || deletingId || deliveryRef.current) return
    setDeletingId(id)
    try {
      const confirmed = await confirmAction({
        title: '删除材料',
        message: `删除「${title}」？原始文件不会被删除。`,
        confirmText: '删除',
        danger: true,
      })
      if (!confirmed || !mounted.current) return
      setError('')
      await api.deleteMaterial(sessionId, id)
      deletedIds.current.add(id)
      setItems((previous) => previous.filter((item) => item.id !== id))
      setPreview((current) => current?.id === id ? null : current)
      setNotice('已删除材料')
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setDeletingId(null)
    }
  }

  const bannerText = error || notice

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <header className="flex shrink-0 items-center gap-2" data-materials-sync={materialsSync ?? 'idle'}>
        <Boxes className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-ui font-medium text-foreground">材料库</p>
          <p className="truncate text-micro text-muted-foreground">
            {counts.all} 份会话材料
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="刷新材料清单"
          title="刷新"
          disabled={loading}
          onClick={() => void load()}
        >
          <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
        </Button>
      </header>

      <div className="relative shrink-0">
        <Search className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索材料标题、说明或来源"
          aria-label="搜索材料"
          className="h-7 rounded-md pl-7 pr-7 text-xs"
        />
        {query && (
          <button
            type="button"
            aria-label="清空材料搜索"
            title="清空搜索"
            onClick={() => setQuery('')}
            className="absolute right-1.5 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        )}
      </div>

      <div role="tablist" aria-label="材料类型" className="flex shrink-0 items-center gap-1">
        {FILTERS.map((item) => {
          const active = filter === item.id
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setFilter(item.id)}
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded-md px-2 text-caption duration-fast',
                active
                  ? 'bg-secondary font-medium text-secondary-foreground'
                  : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
              )}
            >
              {item.label}
              <span className="text-micro tabular-nums opacity-70">{counts[item.id]}</span>
            </button>
          )
        })}
      </div>

      {bannerText && (
        <div role={error ? 'alert' : 'status'} className={cn(
          'flex shrink-0 items-start justify-between gap-2 rounded-md border px-2 py-1.5 text-micro',
          error ? 'border-destructive/40 bg-destructive/10 text-destructive' : 'border-border bg-accent/40 text-muted-foreground',
        )}>
          <span className="min-w-0 flex-1 break-words">{bannerText}</span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => { setError(''); setNotice('') }}
          >
            <X className="size-3" />
          </button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin pr-0.5">
        {!sessionId ? (
          <div className="flex h-full items-center justify-center p-6 text-center text-caption text-muted-foreground">
            先在左侧选择一个会话，材料按会话存放。
          </div>
        ) : loading && items.length === 0 ? (
          <div className="flex h-full items-center justify-center gap-2 text-caption text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />正在读取材料库…
          </div>
        ) : items.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 border-y border-dashed border-border/70 p-6 text-center">
            <Boxes className="size-7 text-muted-foreground" aria-hidden="true" />
            <div>
              <p className="text-caption text-foreground">还没有材料</p>
              <p className="mt-1 text-micro text-muted-foreground">
                Agent 用 material_add 存下来的图片与文字会出现在这里；演示与画布可以直接按 materialId 引用它们。
              </p>
            </div>
          </div>
        ) : visible.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
            <p className="text-caption text-muted-foreground">没有匹配的材料</p>
            <Button variant="ghost" size="xs" onClick={() => { setQuery(''); setFilter('all') }}>
              清除筛选
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {visible.map((item) => {
              const itemPreview = preview?.id === item.id ? preview : null
              const open = itemPreview !== null
              const detail = itemPreview?.status === 'ready' ? itemPreview.material : null
              return (
                <article
                  key={item.id}
                  className={cn(
                    'overflow-hidden rounded-lg border bg-background',
                    open ? 'border-border' : 'border-border/70',
                  )}
                  data-material-id={item.id}
                  data-material-refs={refCounts.get(item.id) ?? 0}
                  data-material-source={item.source || ''}
                >
                  <div className="flex items-start gap-1.5 p-2">
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => void togglePreview(item.id)}
                      className="flex min-w-0 flex-1 items-start gap-2 text-left"
                    >
                      <span className="grid size-7 shrink-0 place-items-center rounded-md bg-muted/60 text-muted-foreground">
                        {item.kind === 'image'
                          ? <ImageIcon className="size-3.5" aria-hidden="true" />
                          : <FileText className="size-3.5" aria-hidden="true" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-caption font-medium text-foreground" title={item.title}>
                          {item.title}
                        </span>
                        {item.summary && (
                          <span className="mt-0.5 block truncate text-micro text-muted-foreground" title={item.summary}>
                            {item.summary}
                          </span>
                        )}
                        <span className="mt-0.5 block truncate text-micro text-muted-foreground">
                          {KIND_LABEL[item.kind]} · {formatBytes(item.bytes)} · {formatDate(item.createdAt)}
                          {(refCounts.get(item.id) ?? 0) > 0 && ` · 引用 ${refCounts.get(item.id)}`}
                          {item.source && materialSourceLabel(item.source) && ` · ${materialSourceLabel(item.source)}`}
                        </span>
                      </span>
                    </button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`删除材料 ${item.title}`}
                      title="删除材料"
                      disabled={deletingId !== null || sending !== null}
                      onClick={() => void removeMaterial(item)}
                    >
                      {deletingId === item.id
                        ? <Loader2 className="size-3.5 animate-spin" />
                        : <Trash2 className="size-3.5" />}
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-1 px-2 pb-2">
                    {DELIVERY_ACTIONS.map(({ target, label, icon: Icon }) => {
                      if (target === 'chat' && item.kind !== 'text') return null
                      const pending = sending?.id === item.id && sending.target === target
                      return (
                        <Button
                          key={target}
                          variant="outline"
                          size="xs"
                          aria-label={`${label}：${item.title}`}
                          aria-busy={pending}
                          disabled={sending !== null || deletingId !== null}
                          onClick={() => void sendMaterial(item.id, target)}
                        >
                          {pending ? <Loader2 className="size-3 animate-spin" /> : <Icon className="size-3" />}
                          {label}
                        </Button>
                      )
                    })}
                  </div>
                  {open && (
                    <div className="border-t border-border/70 p-2">
                      {itemPreview.status === 'loading' ? (
                        <div className="flex items-center justify-center gap-2 py-4 text-micro text-muted-foreground">
                          <Loader2 className="size-3 animate-spin" />正在读取…
                        </div>
                      ) : itemPreview.status === 'error' ? (
                        <div className="flex items-start justify-between gap-2 text-micro text-destructive" role="alert">
                          <span className="min-w-0 break-words">{itemPreview.message}</span>
                          <Button variant="ghost" size="xs" onClick={() => void togglePreview(item.id)}>重试</Button>
                        </div>
                      ) : detail?.kind === 'image' ? (
                        <img
                          src={detail.content}
                          alt={detail.title}
                          className="max-h-64 w-full rounded-md bg-muted/40 object-contain"
                        />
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
            <Button variant="ghost" size="xs" disabled={loading} onClick={() => void load(nextCursor)}>
              {loading ? '正在读取…' : '加载更多材料'}
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
