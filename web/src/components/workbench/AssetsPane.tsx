/**
 * AssetsPane — 工作台统一素材库。
 *
 * 文件、浏览器截图/下载、画布与演示产出都进入同一份列表，再从这里发送到
 * 对话、画布或演示。素材只做引用与快照，移除不会改动源文件。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  ExternalLink,
  FileText,
  FolderOpen,
  Frame,
  ImagePlus,
  LibraryBig,
  Loader2,
  MessageSquarePlus,
  Presentation,
  Search,
  Send,
  Trash2,
  X,
} from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { saveImageFileToLibrary, sendAssetToChat, sendAssetToPane } from '@/lib/assetActions'
import { assetExtension, assetSendTargets, assetSourceShort } from '@/lib/assetLibrary'
import { formatBytes } from '@/lib/fileMeta'
import { cn } from '@/lib/utils'
import { useAssetStore } from '@/stores/assets'
import type { WorkbenchAsset } from '@/types/assets'
import type { WorkbenchPaneProps } from './paneProps'

type FilterId = 'all' | 'image' | 'file'

const FILTERS: ReadonlyArray<{ id: FilterId; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'image', label: '图片' },
  { id: 'file', label: '文件' },
]

const MAX_IMPORT_FILES = 20

function matchesQuery(asset: WorkbenchAsset, query: string): boolean {
  if (!query) return true
  const haystack = `${asset.name} ${asset.sourceLabel} ${asset.sourceKind}`.toLowerCase()
  return haystack.includes(query)
}

function AssetMenuButton({
  icon: Icon,
  label,
  disabled,
  onClick,
}: {
  icon: typeof Send
  label: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-caption text-foreground duration-fast hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
    >
      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      {label}
    </button>
  )
}

export function AssetsPane({ sessionId }: WorkbenchPaneProps) {
  const items = useAssetStore((state) => state.items)
  const loaded = useAssetStore((state) => state.loaded)
  const loading = useAssetStore((state) => state.loading)
  const persisted = useAssetStore((state) => state.persisted)
  const load = useAssetStore((state) => state.load)
  const remove = useAssetStore((state) => state.remove)
  const [filter, setFilter] = useState<FilterId>('all')
  const [query, setQuery] = useState('')
  const [menuId, setMenuId] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 2800)
    return () => window.clearTimeout(timer)
  }, [notice])

  const counts = useMemo(() => ({
    all: items.length,
    image: items.filter((item) => item.kind === 'image').length,
    file: items.filter((item) => item.kind === 'file').length,
  }), [items])

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return items.filter((item) => (filter === 'all' || item.kind === filter) && matchesQuery(item, needle))
  }, [items, filter, query])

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
        failures.push(`${file.name}：${reason instanceof Error ? reason.message : String(reason)}`)
      }
    }
    setImporting(false)
    if (added > 0) setNotice(`已导入 ${added} 张图片${list.length > selected.length ? '，超出部分已跳过' : ''}`)
    if (failures.length > 0) setError(failures.join('；'))
  }

  function sendToChat(asset: WorkbenchAsset): void {
    setMenuId(null)
    const outcome = sendAssetToChat(asset, sessionId)
    if (outcome === 'image') setNotice('已发到对话输入框')
    else if (outcome === 'file') setNotice('已把素材文件加入对话引用')
    else if (outcome === 'link') setNotice('已把素材链接加入对话引用')
    else setError('这个素材没有可发送的内容')
  }

  function sendToPane(asset: WorkbenchAsset, target: 'canvas' | 'deck'): void {
    setMenuId(null)
    if (!sendAssetToPane(asset, target, sessionId)) {
      setError('只有图片素材可以发送到画布或演示')
      return
    }
    setNotice(target === 'canvas' ? '已发送到画布' : '已发送到演示')
  }

  function openPath(path: string, mode: 'reveal' | 'external'): void {
    const bridge = window.maxmaDesktop
    const run = mode === 'external' ? bridge?.openPath : bridge?.revealPath
    if (!run) {
      setError('系统打开只在 Maxma 桌面端可用')
      return
    }
    void run(path).catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)))
  }

  function removeAsset(asset: WorkbenchAsset): void {
    setMenuId(null)
    void remove(asset.id).then(() => setNotice('已从素材库移除（不影响源文件）'))
  }

  const bannerText = error || notice

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <header className="flex shrink-0 items-center gap-2">
        <LibraryBig className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-ui font-medium text-foreground">素材库</p>
          <p className="truncate text-micro text-muted-foreground">
            {counts.all} 个素材 · 来自文件、浏览器、画布与演示
          </p>
        </div>
        <Button variant="outline" size="xs" disabled={importing} onClick={() => fileRef.current?.click()}>
          {importing ? <Loader2 className="mr-1 size-3 animate-spin" /> : <ImagePlus className="mr-1 size-3" />}
          导入图片
        </Button>
      </header>

      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        className="hidden"
        aria-label="导入图片到素材库"
        onChange={(event) => {
          void importFiles(event.target.files)
          event.target.value = ''
        }}
      />

      <div className="relative shrink-0">
        <Search className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索素材名称或来源"
          aria-label="搜索素材"
          className="h-7 rounded-md pl-7 pr-7 text-xs"
        />
        {query && (
          <button
            type="button"
            aria-label="清空素材搜索"
            title="清空搜索"
            onClick={() => setQuery('')}
            className="absolute right-1.5 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        )}
      </div>

      <div role="tablist" aria-label="素材类型" className="flex shrink-0 items-center gap-1">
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
        <div className={cn(
          'flex shrink-0 items-start justify-between gap-2 rounded-md border px-2 py-1.5 text-micro',
          error ? 'border-destructive/40 bg-destructive/10 text-destructive' : 'border-border bg-accent/40 text-muted-foreground',
        )}>
          <span className="min-w-0 flex-1">{bannerText}</span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => { setError(''); setNotice('') }}
          >
            <X className="size-3" />
          </button>
        </div>
      )}

      {!persisted && loaded && (
        <p className="shrink-0 rounded-md border border-border bg-accent/30 px-2.5 py-1.5 text-micro text-muted-foreground">
          本地存储不可用：本次会话仍可使用，重启后素材不会保留。
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin pr-0.5">
        {loading && !loaded ? (
          <div className="flex h-full items-center justify-center gap-2 text-caption text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />正在读取素材库…
          </div>
        ) : items.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 border-y border-dashed border-[var(--nd-rule)] p-6 text-center">
            <LibraryBig className="size-7 text-muted-foreground" aria-hidden="true" />
            <div>
              <p className="text-caption text-foreground">还没有素材</p>
              <p className="mt-1 text-micro text-muted-foreground">
                在文件面板选「存入素材库」，或从浏览器截图、画布导出、演示导出里收集素材，再一键发送到对话、画布或演示。
              </p>
            </div>
            <Button variant="outline" size="xs" disabled={importing} onClick={() => fileRef.current?.click()}>
              <ImagePlus className="mr-1 size-3" />导入图片
            </Button>
          </div>
        ) : visible.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
            <p className="text-caption text-muted-foreground">没有匹配的素材</p>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => { setQuery(''); setFilter('all') }}
            >
              清除筛选
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-2">
            {visible.map((asset) => {
              const targets = assetSendTargets(asset)
              const open = menuId === asset.id
              return (
                <article
                  key={asset.id}
                  className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border/70 bg-background"
                  data-asset-id={asset.id}
                >
                  <div className="relative flex aspect-[4/3] items-center justify-center overflow-hidden bg-muted/40">
                    {asset.kind === 'image' && asset.dataUrl ? (
                      <img
                        src={asset.dataUrl}
                        alt={asset.name}
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex flex-col items-center gap-1 text-muted-foreground">
                        <FileText className="size-6" aria-hidden="true" />
                        <span className="text-micro uppercase">{assetExtension(asset.name) || '文件'}</span>
                      </div>
                    )}
                    <span className="absolute left-1.5 top-1.5 rounded bg-background/85 px-1.5 py-0.5 text-micro text-muted-foreground ring-1 ring-border/60">
                      {assetSourceShort(asset.sourceKind)}
                    </span>
                  </div>
                  <div className="flex min-w-0 flex-col gap-0.5 p-2">
                    <p className="truncate text-caption font-medium text-foreground" title={asset.name}>{asset.name}</p>
                    <p className="truncate text-micro text-muted-foreground" title={asset.sourceLabel}>
                      {asset.sourceLabel}{asset.size !== undefined ? ` · ${formatBytes(asset.size)}` : ''}
                    </p>
                    <div className="mt-1 flex items-center gap-1">
                      <Button
                        variant="outline"
                        size="xs"
                        className="min-w-0 flex-1 justify-between gap-1 px-2"
                        aria-expanded={open}
                        aria-label={`发送素材 ${asset.name}`}
                        onClick={() => setMenuId(open ? null : asset.id)}
                      >
                        <span className="flex min-w-0 items-center gap-1">
                          <Send className="size-3 shrink-0" aria-hidden="true" />发送到
                        </span>
                        <ChevronDown className={cn('size-3 shrink-0 duration-fast', open && 'rotate-180')} aria-hidden="true" />
                      </Button>
                      {targets.reveal && asset.path && (
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`在文件夹中显示 ${asset.name}`}
                          title="在文件夹中显示"
                          onClick={() => openPath(asset.path!, 'reveal')}
                        >
                          <FolderOpen className="size-3.5" />
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`从素材库移除 ${asset.name}`}
                        title="从素材库移除"
                        onClick={() => removeAsset(asset)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                    {open && (
                      <div
                        role="menu"
                        aria-label={`发送 ${asset.name}`}
                        className="mt-1 flex flex-col rounded-md border border-border bg-popover p-2 elev-1"
                      >
                        <AssetMenuButton
                          icon={MessageSquarePlus}
                          label="对话"
                          disabled={!targets.chat}
                          onClick={() => sendToChat(asset)}
                        />
                        <AssetMenuButton
                          icon={Frame}
                          label="画布"
                          disabled={!targets.canvas}
                          onClick={() => sendToPane(asset, 'canvas')}
                        />
                        <AssetMenuButton
                          icon={Presentation}
                          label="演示"
                          disabled={!targets.deck}
                          onClick={() => sendToPane(asset, 'deck')}
                        />
                        {targets.external && asset.path && (
                          <AssetMenuButton
                            icon={ExternalLink}
                            label="系统打开"
                            onClick={() => { setMenuId(null); openPath(asset.path!, 'external') }}
                          />
                        )}
                      </div>
                    )}
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
