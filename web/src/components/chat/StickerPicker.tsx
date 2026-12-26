import { memo, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { Download, Search, Send, Settings2, X } from 'lucide-react'
import {
  getStickerIndex,
  getStickerOnlineStatus,
  getStickerPacks,
  getStickerSettings,
  importOnlineSticker,
  searchOnlineStickers,
} from '@/api/stickers'
import type { OnlineStickerResult, StickerMeme, StickerOnlineQuota, StickerPack, StickerSettings } from '@/types/sticker'
import { invalidateStickerIndex, stickerFileUrl } from '@/utils/stickerUtils'

export interface Sticker {
  /** 精确标记 `[表情: packId/rel]` 的源数据。 */
  path: string
  category: string
  label?: string
  packId?: string
  packName?: string
  url?: string
  caption?: string
  keywords?: string
  marker?: string
}

export interface StickerPickerProps {
  onSelect: (sticker: Sticker) => void
  /** 点击即发送（pickerSendOnClick）；不提供时退化为插入输入框。 */
  onSendNow?: (sticker: Sticker) => void
  onManage?: () => void
  onClose: () => void
}

function toPickerSticker(meme: StickerMeme): Sticker {
  return {
    path: `${meme.packId}/${meme.path}`,
    category: meme.tag,
    label: meme.caption || meme.file_name,
    packId: meme.packId,
    packName: meme.packName,
    url: meme.url,
    caption: meme.caption,
    keywords: meme.keywords,
    // 用户亲手点选的那张必须精确指向 packId/rel，不能用宽泛 caption 再摇一次；
    // 用方括号内包路径，输入框里仍是短而可读的 [表情: ...] 格式。
    marker: `[表情: ${meme.packId}/${meme.path}]`,
  }
}

function localScore(m: StickerMeme, q: string): number {
  if (!q) return 1
  const caption = m.caption.toLowerCase()
  const keywords = m.keywords.toLowerCase().split(/\s+/)
  const file = m.file_name.toLowerCase()
  if (caption === q) return 120
  if (keywords.includes(q)) return 90
  if (caption.startsWith(q)) return 70
  if (caption.includes(q)) return 50
  if (keywords.some((k) => k.includes(q))) return 35
  if (file.includes(q)) return 20
  if (m.tag === q) return 10
  return 0
}

const HOT_WORDS = ['摸鱼', '笑死', '无语', '委屈', '猫猫', '震惊', '摆烂', '想你']
const LOCAL_RENDER_CAP = 120
/** 首帧只挂首屏可见的 6 列 × 6 行，随后 2 帧分片补齐到 120，避免单次 120 卡同步插入阻塞点击帧。 */
const INITIAL_RENDER_COUNT = 36

const StickerGridTile = memo(function StickerGridTile({
  m,
  s,
  sendOnClick,
  onChoose,
  onPreview,
}: {
  m: StickerMeme
  s: Sticker
  sendOnClick: boolean
  onChoose: (m: StickerMeme) => void
  onPreview: (s: Sticker | null) => void
}) {
  return (
    <div className="group relative">
      <button
        type="button"
        onClick={() => onChoose(m)}
        onKeyDown={(e) => {
          // 中文输入法选字回车不能误触发表情；Space/Enter 显式触发并拦截重复默认 click。
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            e.stopPropagation()
            onChoose(m)
          }
        }}
        onMouseEnter={() => onPreview(s)}
        onFocus={() => onPreview(s)}
        onMouseLeave={() => onPreview(null)}
        onBlur={() => onPreview(null)}
        className={cn(
          'flex aspect-square w-full items-center justify-center rounded-md transition-colors duration-fast ease-standard hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60',
          sendOnClick && 'hover:ring-2 hover:ring-ring/40',
        )}
        aria-label={s.label}
        title={sendOnClick ? `点击直接发送：${s.label}` : `插入：${s.label}`}
      >
        <img src={s.url} alt={s.label} className="size-10 rounded-md object-contain" loading="lazy" decoding="async" />
      </button>
      {sendOnClick && (
        <span className="pointer-events-none absolute right-1 top-1 rounded-full bg-primary/90 p-0.5 text-primary-foreground opacity-0 transition-opacity duration-fast group-hover:opacity-100">
          <Send className="size-2.5" />
        </span>
      )}
    </div>
  )
})
const MOOD_LABELS: Record<string, string> = {
  happy: '开心', angry: '生气', sad: '委屈', shy: '害羞', confused: '无语', daily: '日常',
}

/**
 * 表情选择器：本地图库（高分排序、渲染上限防卡顿）+ 在线搜图（memecub 实时搜梗、
 * 点击入库缓存后永久离线可用）。按视口上下剩余空间自动翻转方向并限制最大高度，
 * 保证在居中空态或底部停靠输入框旁都不超出视口。
 */
export function StickerPicker({ onSelect, onSendNow, onManage, onClose }: StickerPickerProps) {
  const [memes, setMemes] = useState<StickerMeme[]>([])
  const [tags, setTags] = useState<Array<{ tag: string; count: number }>>([])
  const [packs, setPacks] = useState<StickerPack[]>([])
  const [settings, setSettings] = useState<StickerSettings | null>(null)
  const [packId, setPackId] = useState('all')
  const [tag, setTag] = useState('')
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<Sticker | null>(null)

  const [tab, setTab] = useState<'local' | 'online'>('local')
  const [onlineResults, setOnlineResults] = useState<OnlineStickerResult[]>([])
  const [onlineLoading, setOnlineLoading] = useState(false)
  const [onlineError, setOnlineError] = useState('')
  const [quota, setQuota] = useState<StickerOnlineQuota | null>(null)
  const [importingUrl, setImportingUrl] = useState('')
  const [brokenOnlineUrls, setBrokenOnlineUrls] = useState<Record<string, boolean>>({})
  const [pos, setPos] = useState<{ placement: 'top' | 'bottom'; maxH: number; sideRight: boolean }>({
    placement: 'top',
    maxH: 440,
    sideRight: true,
  })

  const rootRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const onlineSeqRef = useRef(0)
  const onlineAbortRef = useRef<AbortController | null>(null)

  const onlineMode = settings?.onlineMode ?? 'hybrid'

  // 碰撞检测定位：上方空间不足（如居中空态页）且下方更宽时改为向下展开，高度严格限制在可视区内。
  useLayoutEffect(() => {
    const computePos = () => {
      const anchor = rootRef.current?.closest('.chat-input-inner') || document.querySelector('[data-slot="composer"]') || rootRef.current?.parentElement
      const rect = anchor?.getBoundingClientRect()
      const anchorTop = rect ? rect.top : window.innerHeight - 200
      const anchorBottom = rect ? rect.bottom : anchorTop + 120
      const anchorRight = rect ? rect.right : 560
      const spaceAbove = Math.floor(anchorTop - 12)
      const spaceBelow = Math.floor(window.innerHeight - anchorBottom - 10)
      const placement: 'top' | 'bottom' = spaceAbove < 380 && spaceBelow > spaceAbove ? 'bottom' : 'top'
      const avail = placement === 'top' ? spaceAbove : spaceBelow
      setPos({
        placement,
        maxH: Math.max(220, Math.min(440, avail)),
        sideRight: window.innerWidth - anchorRight >= 164 || anchorTop >= 380,
      })
    }
    computePos()
    window.addEventListener('resize', computePos)
    return () => window.removeEventListener('resize', computePos)
  }, [])

  // 打开即把焦点交给搜索框，Esc/Tab 才有稳定的起点；关闭后的焦点由调用方恢复。
  useEffect(() => {
    searchRef.current?.focus()
  }, [])

  const onDialogKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
      return
    }
    if (e.key !== 'Tab') return
    const focusables = Array.from(
      rootRef.current?.querySelectorAll<HTMLElement>(
        'input:not([disabled]), select:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ) ?? [],
    )
    if (focusables.length === 0) return
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  }

  useEffect(() => {
    let cancelled = false
    void Promise.allSettled([
      getStickerIndex('all'),
      getStickerPacks(),
      getStickerSettings(),
      getStickerOnlineStatus(),
    ])
      .then(([indexRes, packsRes, settingsRes, statusRes]) => {
        if (cancelled) return
        if (indexRes.status === 'fulfilled') {
          setMemes(indexRes.value.memes ?? [])
          setTags(indexRes.value.tags ?? [])
        } else {
          setError('表情库加载失败；请确认后端已启动并生成索引')
        }
        if (packsRes.status === 'fulfilled') setPacks(packsRes.value.packs ?? [])
        if (settingsRes.status === 'fulfilled') {
          const loaded = settingsRes.value.settings
          setSettings(loaded)
          const active = loaded.packId
            && loaded.packId !== 'all'
            && !loaded.enabledPacks.includes(loaded.packId)
            ? 'all'
            : (loaded.packId || 'all')
          setPackId(active)
          if ((loaded.onlineMode ?? 'hybrid') === 'local') setTab('local')
        }
        if (statusRes.status === 'fulfilled') setQuota(statusRes.value.status.quota)
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => {
      cancelled = true
      onlineAbortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (!settings) return
    if (packId !== 'all' && !settings.enabledPacks.includes(packId)) setPackId('all')
  }, [packId, settings])

  const { shown, totalMatches } = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered: StickerMeme[] = []
    for (const m of memes) {
      if (packId !== 'all' && m.packId !== packId) continue
      if (tag && m.tag !== tag) continue
      filtered.push(m)
    }
    if (!q) return { shown: filtered.slice(0, LOCAL_RENDER_CAP), totalMatches: filtered.length }
    const scored: Array<{ m: StickerMeme; s: number }> = []
    for (const m of filtered) {
      const s = localScore(m, q)
      if (s > 0) scored.push({ m, s })
    }
    scored.sort((a, b) => b.s - a.s)
    return { shown: scored.slice(0, LOCAL_RENDER_CAP).map((x) => x.m), totalMatches: scored.length }
  }, [memes, packId, tag, query])

  // 分片只在选择器首次挂载时执行一次（36→72→120），把首次打开的大提交拆成 3 小帧；
  // 切标签/图包不再重置 renderLimit（避免卸载重挂 84 个格子造成 3 倍 DOM 变更），改用 startTransition 渲染列表更新。
  const [renderLimit, setRenderLimit] = useState(INITIAL_RENDER_COUNT)
  useEffect(() => {
    let raf2 = 0
    const raf1 = window.requestAnimationFrame(() => {
      setRenderLimit(Math.min(LOCAL_RENDER_CAP, 72))
      raf2 = window.requestAnimationFrame(() => setRenderLimit(LOCAL_RENDER_CAP))
    })
    return () => {
      window.cancelAnimationFrame(raf1)
      if (raf2) window.cancelAnimationFrame(raf2)
    }
  }, [])
  const pickerItems = useMemo(() => shown.map((m) => ({ m, s: toPickerSticker(m) })), [shown])

  // 在线搜索：350ms 防抖 + AbortController 取消上一次请求 + 序号防乱序覆盖
  useEffect(() => {
    if (tab !== 'online' || onlineMode === 'local') return
    const q = query.trim()
    onlineAbortRef.current?.abort()
    if (!q) {
      setOnlineResults([])
      setOnlineLoading(false)
      setOnlineError('')
      return
    }
    const timer = setTimeout(() => {
      const controller = new AbortController()
      onlineAbortRef.current = controller
      const seq = ++onlineSeqRef.current
      setOnlineLoading(true)
      setOnlineError('')
      void searchOnlineStickers(q, 12, controller.signal)
        .then((res) => {
          if (seq !== onlineSeqRef.current || controller.signal.aborted) return
          setOnlineResults(res.items ?? [])
          if (res.quota) setQuota(res.quota)
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted || seq !== onlineSeqRef.current) return
          const detail = (err as { body?: { detail?: string } })?.body?.detail
          setOnlineError(detail || (err instanceof Error ? err.message : '在线搜索失败'))
          setOnlineResults([])
        })
        .finally(() => {
          if (seq === onlineSeqRef.current && !controller.signal.aborted) setOnlineLoading(false)
        })
    }, 350)
    return () => clearTimeout(timer)
  }, [tab, query, onlineMode])

  const choose = useCallback((m: StickerMeme) => {
    const sticker = toPickerSticker(m)
    if (settings?.pickerSendOnClick && onSendNow) onSendNow(sticker)
    else onSelect(sticker)
  }, [settings?.pickerSendOnClick, onSendNow, onSelect])

  const handlePreview = useCallback((s: Sticker | null) => {
    setPreview(s)
  }, [])

  const chooseOnline = async (item: OnlineStickerResult) => {
    if (importingUrl) return
    setOnlineError('')
    if (item.cachedLocal && item.localMeme) {
      choose({
        packId: item.localMeme.packId,
        packName: '在线缓存',
        path: item.localMeme.path,
        url: stickerFileUrl(item.localMeme.packId, item.localMeme.path),
        tag: item.localMeme.tag || 'daily',
        caption: item.localMeme.caption || item.title,
        keywords: item.title,
        file_name: item.localMeme.path.split('/').pop() || '',
      })
      return
    }
    setImportingUrl(item.url)
    try {
      const res = await importOnlineSticker({
        url: item.url,
        title: item.title,
        query: query.trim() || item.title,
        pageUrl: item.pageUrl,
        licenseCode: item.licenseCode,
        licenseName: item.licenseName,
      })
      invalidateStickerIndex()
      setOnlineResults((prev) => prev.map((it) => (it.url === item.url ? { ...it, cachedLocal: true } : it)))
      choose(res.meme)
    } catch (err) {
      const detail = (err as { body?: { detail?: string } })?.body?.detail
      setOnlineError(detail || (err instanceof Error ? err.message : '在线图片缓存失败'))
    } finally {
      setImportingUrl('')
    }
  }

  return (
    <div
      ref={rootRef}
      onKeyDown={onDialogKeyDown}
      style={{ maxHeight: pos.maxH }}
      className={cn(
        'composer-popover-panel absolute left-0 z-30 flex w-[min(520px,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-border bg-popover shadow-popover',
        pos.placement === 'bottom' ? 'top-full mt-2' : 'bottom-full mb-2',
      )}
      role="dialog"
      aria-label="表情选择器"
    >
      <div className="flex shrink-0 items-center gap-2 p-2.5 pb-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 focus-within:border-ring/60">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tab === 'online' ? '在线搜全网梗图（如 摸鱼、蚌埠住了）' : '搜描述 / 关键词（如 委屈、摸鱼）'}
            aria-label="搜索表情"
            className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} aria-label="清除搜索" className="text-muted-foreground hover:text-foreground">
              <X className="size-3.5" />
            </button>
          )}
        </div>
        {onManage && (
          <Button variant="ghost" size="icon-sm" onClick={onManage} aria-label="管理图库" title="管理图库">
            <Settings2 />
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="关闭表情选择器"><X /></Button>
      </div>

      {onlineMode !== 'local' && (
        <div className="flex shrink-0 items-center justify-between gap-2 px-2.5 pb-2">
          <div className="flex items-center gap-1">
            <Button size="xs" variant={tab === 'local' ? 'secondary' : 'ghost'} onClick={() => setTab('local')}>本地图库</Button>
            <Button size="xs" variant={tab === 'online' ? 'secondary' : 'ghost'} onClick={() => setTab('online')}>在线搜图</Button>
          </div>
          {tab === 'online' && quota ? (
            <span className="text-micro text-muted-foreground" title="24h 内重复搜同一个词命中缓存，不扣今日额度">
              今日剩余 {quota.remaining}/{quota.budget} 次
            </span>
          ) : null}
        </div>
      )}

      {tab === 'local' ? (
        <>
          <div className="flex shrink-0 items-center gap-1.5 px-2.5 pb-2">
            <select
              aria-label="选择图库"
              value={packId}
              onChange={(e) => { const next = e.target.value; startTransition(() => setPackId(next)) }}
              className="max-w-[42%] shrink-0 truncate rounded-md border border-border bg-background px-2.5 py-1.5 text-micro text-foreground outline-none"
            >
              <option value="all">全部图库</option>
              {packs.filter((p) => p.enabled).map((p) => (
                <option key={p.id} value={p.id}>{p.name}（{p.count}）</option>
              ))}
            </select>
            {tags.length > 0 && (
              <div className="scrollbar-thin flex min-w-0 flex-1 flex-nowrap items-center gap-1 overflow-x-auto">
                <Button size="xs" variant={tag === '' ? 'secondary' : 'ghost'} onClick={() => startTransition(() => setTag(''))}>全部</Button>
                {tags.slice(0, 10).map((t) => (
                  <Button key={t.tag} size="xs" variant={tag === t.tag ? 'secondary' : 'ghost'} onClick={() => { const next = t.tag; startTransition(() => setTag(next)) }}>
                    {MOOD_LABELS[t.tag] || t.tag}
                  </Button>
                ))}
              </div>
            )}
          </div>

          {loading ? (
            <p className="py-10 text-center text-xs text-muted-foreground">加载表情库…</p>
          ) : error ? (
            <p className="py-10 text-center text-xs text-destructive">{error}</p>
          ) : shown.length === 0 ? (
            <div className="flex min-h-32 flex-1 flex-col items-center justify-center gap-2 py-6 text-center">
              <p className="text-xs text-muted-foreground">
                本地没有匹配{query ? `「${query}」` : '当前筛选'}的表情
              </p>
              {onlineMode !== 'local' && query.trim() && (
                <Button size="xs" variant="secondary" onClick={() => { setTab('online'); searchRef.current?.focus() }}>
                  <Search className="mr-1 size-3" />在线搜「{query.trim()}」
                </Button>
              )}
            </div>
          ) : (
            <>
              <div className="scrollbar-thin grid min-h-0 flex-1 grid-cols-6 content-start gap-1 overflow-x-hidden overflow-y-auto px-2.5 pb-2">
                {pickerItems.slice(0, renderLimit).map(({ m, s }) => (
                  <StickerGridTile
                    key={`${m.packId}:${m.path}`}
                    m={m}
                    s={s}
                    sendOnClick={Boolean(settings?.pickerSendOnClick)}
                    onChoose={choose}
                    onPreview={handlePreview}
                  />
                ))}
              </div>
              {totalMatches > shown.length && (
                <p className="shrink-0 border-t border-border/60 px-2.5 py-1.5 text-center text-micro text-muted-foreground">
                  共 {totalMatches} 张，先显示前 {shown.length} 张；输入关键词精确缩小
                </p>
              )}
            </>
          )}
        </>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {onlineError && <p className="shrink-0 px-2.5 pb-2 text-xs text-destructive">{onlineError}</p>}
          {!query.trim() ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2.5 py-6 text-center">
              <p className="text-xs text-muted-foreground">点一个热词或直接输入语境，搜全网梗图</p>
              <div className="flex flex-wrap justify-center gap-1.5 px-4">
                {HOT_WORDS.map((w) => (
                  <Button key={w} size="xs" variant="secondary" onClick={() => setQuery(w)}>{w}</Button>
                ))}
              </div>
              <p className="text-micro text-muted-foreground">点选后自动下载到「在线缓存」图库，之后断网也能发</p>
            </div>
          ) : onlineLoading && onlineResults.length === 0 ? (
            <p className="py-10 text-center text-xs text-muted-foreground">正在在线搜「{query.trim()}」…</p>
          ) : onlineResults.length === 0 ? (
            <p className="py-10 text-center text-xs text-muted-foreground">在线也没搜到「{query.trim()}」，换个说法试试</p>
          ) : (
            <div className="scrollbar-thin grid min-h-0 flex-1 grid-cols-4 content-start gap-2 overflow-x-hidden overflow-y-auto px-2.5 pb-2">
              {onlineResults.map((item) => {
                const imgSrc = item.thumbUrl || item.url
                const localSrc = item.cachedLocal && item.localMeme
                  ? stickerFileUrl(item.localMeme.packId, item.localMeme.path)
                  : null
                return (
                  <button
                    key={item.url}
                    type="button"
                    disabled={Boolean(importingUrl)}
                    onClick={() => void chooseOnline(item)}
                    className="group relative flex flex-col items-center gap-1 rounded-md p-1 transition-colors duration-fast ease-standard hover:bg-accent disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-ring/60"
                    title={item.title}
                  >
                    <img
                      src={localSrc || (brokenOnlineUrls[item.url] ? item.url : imgSrc)}
                      alt={item.title}
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      onError={() => {
                        if (item.thumbUrl) setBrokenOnlineUrls((prev) => ({ ...prev, [item.url]: true }))
                      }}
                      className="size-14 rounded-md object-contain"
                    />
                    <span className="w-full truncate text-center text-micro text-muted-foreground">
                      {item.cachedLocal ? '已缓存 · ' : ''}{item.title}
                    </span>
                    {importingUrl === item.url && (
                      <span className="absolute inset-0 flex items-center justify-center rounded-md bg-popover/80 text-micro text-foreground">
                        <Download className="mr-1 size-3 animate-bounce" />入库中
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}

      {preview && tab === 'local' && pos.sideRight && (
        <div className="pointer-events-none absolute left-full top-0 z-40 ml-2 w-32 rounded-xl border border-border bg-popover p-2 shadow-popover">
          <img src={preview.url} alt={preview.label} className="mx-auto max-h-28 w-auto rounded-md object-contain" />
          <p className="mt-1 line-clamp-2 text-center text-micro text-muted-foreground">{preview.label}</p>
        </div>
      )}
    </div>
  )
}
