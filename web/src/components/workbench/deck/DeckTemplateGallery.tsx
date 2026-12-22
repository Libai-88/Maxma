/**
 * 模板画廊：内置版式包 + 用户自定义模板。
 *
 * 两个入口共用一套卡片：整份套用（新建演示）与单页插入（插到当前页之后）。
 * 预览用 DeckSlideView 真实渲染模板封面，不另做截图资源。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Check, Loader2, Trash2, Upload } from 'lucide-react'

import type { DeckAspect, DeckThemeId } from '@/types/deck'
import type { DeckTemplatePack, DeckTemplatePage, DeckTemplateSummary } from '@/types/deckTemplate'
import { deckTheme } from '@/lib/deckThemes'
import { deckTemplatePack, deckTemplateSummaries, slideFromTemplate } from '@/lib/deckTemplateRuntime'
import {
  deleteCustomTemplatePack,
  listCustomTemplatePacks,
} from '@/lib/deckTemplateStore'
import { DeckSlideView } from './DeckSlideView'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export type DeckTemplateMode = 'deck' | 'page'

export interface DeckTemplateGalleryProps {
  mode: DeckTemplateMode
  /** 当前文档比例与主题，用于预览时按用户实际观感渲染。 */
  aspect: DeckAspect
  themeId: DeckThemeId
  previewWidth: number
  onApplyPack: (pack: DeckTemplatePack) => void
  onApplyPage: (pack: DeckTemplatePack, pageIndex: number) => void
  onImportTemplate: () => void
  busy?: boolean
  className?: string
}

const ROLE_LABEL: Record<DeckTemplatePage['role'], string> = {
  cover: '封面',
  section: '章节',
  content: '正文',
  data: '数据',
  image: '图文',
  closing: '结尾',
  blank: '空白',
}

function PreviewFrame({
  page,
  aspect,
  themeId,
  width,
  className,
}: {
  page: DeckTemplatePage
  aspect: DeckAspect
  themeId: DeckThemeId
  width: number
  className?: string
}) {
  // 预览与真正套用走同一条转换路径：token 按当前主题解析、几何按目标比例换算，
  // 这样卡片里看到的和插进文档的是同一页。
  const slide = useMemo(
    () => slideFromTemplate(page, { aspect, themeId, sourceAspect: aspect }),
    [page, aspect, themeId],
  )
  return (
    <div className={cn('overflow-hidden rounded-md border border-border/70 bg-surface', className)}>
      <DeckSlideView slide={slide} aspect={aspect} theme={deckTheme(themeId)} width={width} />
    </div>
  )
}

export function DeckTemplateGallery({
  mode,
  aspect,
  themeId,
  previewWidth,
  onApplyPack,
  onApplyPage,
  onImportTemplate,
  busy = false,
  className,
}: DeckTemplateGalleryProps) {
  const builtin = useMemo(() => deckTemplateSummaries(), [])
  const [custom, setCustom] = useState<DeckTemplatePack[]>([])
  const [loadingCustom, setLoadingCustom] = useState(true)
  const [activePackId, setActivePackId] = useState<string>(builtin[0]?.id ?? '')
  const [pagePackId, setPagePackId] = useState<string | null>(null)

  const reloadCustom = useCallback(async () => {
    setLoadingCustom(true)
    try {
      setCustom(await listCustomTemplatePacks())
    } finally {
      setLoadingCustom(false)
    }
  }, [])

  useEffect(() => {
    void reloadCustom()
  }, [reloadCustom])

  const activePack = deckTemplatePack(activePackId)
  // 单页模式下若用户没点过具体包，就用当前高亮的包：列表已经在展示它的页面，
  // 点击就必须真的能插入，不能出现「看得见点不动」。
  const pagePack = (pagePackId ? deckTemplatePack(pagePackId) : null) ?? activePack

  async function removeCustom(id: string) {
    await deleteCustomTemplatePack(id)
    if (activePackId === id) setActivePackId(builtin[0]?.id ?? '')
    await reloadCustom()
  }

  // 卡片宽度跟随容器，预览图铺满卡片内宽（不留右侧空白）。
  const cardWidth = Math.max(132, Math.min(260, previewWidth - 40))
  const previewWidthForCard = cardWidth - 20

  return (
    <div className={cn('flex min-h-0 flex-1 flex-col gap-2 overflow-auto px-2 pb-2', className)} data-deck-template-gallery={mode}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-micro text-muted-foreground">
          {mode === 'deck' ? '选一套版式，整份新建演示' : '选一页版式，插到当前页之后'}
          <span className="ml-1.5 text-muted-foreground/70">· 内置版式来自 hugohe3/ppt-master（MIT）</span>
        </p>
        <Button variant="outline" size="xs" disabled={busy} onClick={onImportTemplate}>
          {busy ? <Loader2 className="size-3 animate-spin" /> : <Upload className="size-3" />}
          <span className="ml-1">导入自己的 PPTX 为模板</span>
        </Button>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {builtin.map((summary) => (
          <button
            key={summary.id}
            type="button"
            onClick={() => { setActivePackId(summary.id); setPagePackId(null) }}
            className={cn(
              'rounded-md border px-2 py-1 text-micro transition-colors duration-fast',
              activePackId === summary.id && !pagePackId
                ? 'border-link/60 bg-link/10 text-foreground'
                : 'border-border text-muted-foreground hover:border-border hover:bg-accent/40',
            )}
          >
            {summary.name}
            <span className="ml-1 text-muted-foreground/70">{summary.pageCount}</span>
          </button>
        ))}
        {custom.map((pack) => (
          <button
            key={pack.id}
            type="button"
            onClick={() => { setActivePackId(pack.id); setPagePackId(null) }}
            className={cn(
              'group inline-flex items-center gap-1 rounded-md border px-2 py-1 text-micro transition-colors duration-fast',
              activePackId === pack.id && !pagePackId
                ? 'border-link/60 bg-link/10 text-foreground'
                : 'border-border text-muted-foreground hover:border-border hover:bg-accent/40',
            )}
          >
            {pack.name}
            <span className="text-muted-foreground/70">{pack.pages.length}</span>
            <span
              role="button"
              tabIndex={0}
              aria-label={`删除模板 ${pack.name}`}
              className="ml-0.5 rounded p-0.5 opacity-0 transition-opacity duration-fast hover:bg-destructive/15 hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100 max-sm:opacity-100"
              onClick={(event) => { event.stopPropagation(); void removeCustom(pack.id) }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return
                event.preventDefault()
                event.stopPropagation()
                void removeCustom(pack.id)
              }}
            >
              <Trash2 className="size-3" />
            </span>
          </button>
        ))}
        {loadingCustom && <span className="inline-flex items-center gap-1 px-1 text-micro text-muted-foreground"><Loader2 className="size-3 animate-spin" />读取自定义模板…</span>}
      </div>

      {mode === 'deck' ? (
        <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${cardWidth}px, 1fr))` }}>
          {builtin.map((summary) => (
            <TemplatePackCard
              key={summary.id}
              summary={summary}
              aspect={aspect}
              themeId={themeId}
              width={cardWidth}
              busy={busy}
              onApply={() => {
                const pack = deckTemplatePack(summary.id)
                if (pack) onApplyPack(pack)
              }}
            />
          ))}
          {custom.map((pack) => (
            <CustomPackCard
              key={pack.id}
              pack={pack}
              aspect={aspect}
              themeId={themeId}
              width={cardWidth}
              busy={busy}
              onApply={() => onApplyPack(pack)}
            />
          ))}
        </div>
      ) : (
        <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${Math.max(132, cardWidth - 56)}px, 1fr))` }}>
          {(pagePack?.pages ?? []).map((page, index) => (
            <button
              key={`${page.layout}-${index}`}
              type="button"
              disabled={busy}
              data-deck-template-page={page.layout}
              onClick={() => { if (pagePack) onApplyPage(pagePack, index) }}
              className="group flex flex-col gap-1 rounded-md border border-border/70 p-2 text-left transition-colors duration-fast hover:border-link/60 hover:bg-accent/30 disabled:opacity-50"
            >
              <PreviewFrame page={page} aspect={aspect} themeId={themeId} width={previewWidthForCard} className="w-full" />
              <span className="flex items-center justify-between gap-1 px-0.5 text-micro text-muted-foreground">
                <span className="truncate">{page.name}</span>
                <span className="shrink-0 text-muted-foreground/60">{ROLE_LABEL[page.role]}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function TemplatePackCard({
  summary,
  aspect,
  themeId,
  width,
  busy,
  onApply,
}: {
  summary: DeckTemplateSummary
  aspect: DeckAspect
  themeId: DeckThemeId
  width: number
  busy: boolean
  onApply: () => void
}) {
  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-background/60 p-2">
      <PreviewFrame page={summary.preview} aspect={aspect} themeId={themeId} width={width - 20} className="w-full" />
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-ui font-medium text-foreground">{summary.name}</span>
        <span className="text-micro text-muted-foreground">
          {summary.pageCount} 页 · {summary.aspect} · {deckTheme(summary.themeId).label}
        </span>
        <span className="line-clamp-2 text-micro text-muted-foreground/80">{summary.summary}</span>
      </div>
      <Button variant="outline" size="xs" disabled={busy} onClick={onApply} className="mt-auto">
        <Check className="size-3" />
        <span className="ml-1">用这套新建</span>
      </Button>
    </div>
  )
}

function CustomPackCard({
  pack,
  aspect,
  themeId,
  width,
  busy,
  onApply,
}: {
  pack: DeckTemplatePack
  aspect: DeckAspect
  themeId: DeckThemeId
  width: number
  busy: boolean
  onApply: () => void
}) {
  const cover = pack.pages[0]!
  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-background/60 p-2">
      <PreviewFrame page={cover} aspect={aspect} themeId={themeId} width={width - 20} className="w-full" />
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-ui font-medium text-foreground">{pack.name}</span>
        <span className="text-micro text-muted-foreground">{pack.pages.length} 页 · {pack.aspect} · 自定义</span>
      </div>
      <Button variant="outline" size="xs" disabled={busy} onClick={onApply} className="mt-auto">
        <Check className="size-3" />
        <span className="ml-1">用这套新建</span>
      </Button>
    </div>
  )
}
