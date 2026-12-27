/**
 * 幻灯片缩略图栏：顺序、选中、增删复制与拖动重排。
 * 窄面板下由 DeckPane 转成横向胶片条，组件本身只管列表语义。
 */
import { useRef, useState } from 'react'
import { Copy, Plus, Trash2 } from 'lucide-react'

import type { DeckDoc } from '@/types/deck'
import { deckTheme } from '@/lib/deckThemes'
import { deckStageSize, slideTitle } from '@/lib/deckLayouts'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { DeckSlideView } from './DeckSlideView'

interface DeckSlideRailProps {
  deck: DeckDoc
  selectedSlideId: string | null
  onSelect: (slideId: string) => void
  onAdd: () => void
  onDuplicate: (slideId: string) => void
  onRemove: (slideId: string) => void
  onMove: (slideId: string, toIndex: number) => void
  orientation?: 'vertical' | 'horizontal'
  thumbnailWidth?: number
  pendingSlides?: ReadonlySet<string>
}

export function DeckSlideRail({
  deck,
  selectedSlideId,
  onSelect,
  onAdd,
  onDuplicate,
  onRemove,
  onMove,
  orientation = 'vertical',
  thumbnailWidth = 168,
  pendingSlides,
}: DeckSlideRailProps) {
  const theme = deckTheme(deck.themeId)
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropIndex, setDropIndex] = useState<number | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const horizontal = orientation === 'horizontal'
  const stage = deckStageSize(deck.aspect)
  const thumbnailHeight = Math.round(thumbnailWidth * (stage.height / stage.width))

  function commitDrop(targetIndex: number) {
    const sourceId = dragId
    setDragId(null)
    setDropIndex(null)
    if (!sourceId) return
    const from = deck.slides.findIndex((slide) => slide.id === sourceId)
    if (from < 0) return
    const to = from < targetIndex ? targetIndex - 1 : targetIndex
    if (to === from) return
    onMove(sourceId, to)
  }

  return (
    <div className={cn('flex min-h-0 min-w-0 flex-col gap-2', horizontal && 'flex-row items-center')}>
      <div
        ref={listRef}
        className={cn(
          'flex min-h-0 gap-2 scrollbar-thin',
          horizontal
            ? 'flex-1 flex-row overflow-x-auto overflow-y-hidden pb-1'
            : 'flex-1 flex-col overflow-y-auto pr-1',
        )}
        role="listbox"
        aria-label="幻灯片列表"
        aria-orientation={horizontal ? 'horizontal' : 'vertical'}
      >
        {deck.slides.map((slide, index) => {
          const active = slide.id === selectedSlideId
          const title = slideTitle(slide)
          return (
            <div
              key={slide.id}
              data-deck-evidence-pending={pendingSlides?.has(slide.id) ? index + 1 : undefined}
              role="option"
              aria-selected={active}
              tabIndex={0}
              draggable
              onDragStart={() => setDragId(slide.id)}
              onDragEnd={() => { setDragId(null); setDropIndex(null) }}
              onDragOver={(event) => {
                if (!dragId) return
                event.preventDefault()
                setDropIndex(index)
              }}
              onDrop={(event) => {
                event.preventDefault()
                commitDrop(index)
              }}
              onClick={() => onSelect(slide.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  onSelect(slide.id)
                }
              }}
              className={cn(
                'group relative shrink-0 cursor-pointer rounded-md border p-1 transition-colors duration-fast outline-none',
                active ? 'border-link/60 bg-primary/10' : 'border-border/60 hover:border-border hover:bg-muted/40',
                dropIndex === index && dragId ? 'border-dashed border-link' : '',
                'focus-visible:ring-2 focus-visible:ring-ring/30',
              )}
              title={`${index + 1}. ${title}`}
            >
              <div className="flex items-center justify-between gap-1 px-0.5 pb-1">
                <span className="text-micro tabular-nums text-muted-foreground">{index + 1}</span>
                {pendingSlides?.has(slide.id) && <span className="text-micro font-medium text-amber-700 dark:text-amber-300">待重查</span>}
                <span className="flex items-center gap-0.5 opacity-0 transition-opacity duration-fast group-hover:opacity-100 group-focus-within:opacity-100 max-sm:opacity-100">
                  <button
                    type="button"
                    aria-label={`复制第 ${index + 1} 页`}
                    title="复制这一页"
                    className="rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
                    onClick={(event) => { event.stopPropagation(); onDuplicate(slide.id) }}
                  >
                    <Copy className="size-3" />
                  </button>
                  <button
                    type="button"
                    aria-label={`删除第 ${index + 1} 页`}
                    title="删除这一页"
                    className="rounded-sm p-0.5 text-muted-foreground hover:text-destructive"
                    disabled={deck.slides.length <= 1}
                    onClick={(event) => { event.stopPropagation(); onRemove(slide.id) }}
                  >
                    <Trash2 className="size-3" />
                  </button>
                </span>
              </div>
              {/* 屏外的缩略图跳过渲染与命中测试：长稿（几十页）拖动或编辑时，
                  整栏重排不再按页数线性变慢。contain-intrinsic-size 占位尺寸与缩略图一致，
                  滚动条不会因为跳过渲染而跳动。 */}
              <div
                className="pointer-events-none overflow-hidden rounded-sm border border-border/40"
                style={{
                  contentVisibility: 'auto',
                  containIntrinsicSize: `auto ${thumbnailHeight}px`,
                }}
              >
                <DeckSlideView slide={slide} aspect={deck.aspect} theme={theme} width={thumbnailWidth} />
              </div>
              <p className="mt-1 line-clamp-1 px-0.5 text-micro text-muted-foreground">{title}</p>
            </div>
          )
        })}
      </div>
      <Button
        variant="outline"
        size="xs"
        className={cn('shrink-0', horizontal ? 'h-full' : 'w-full')}
        onClick={onAdd}
        aria-label="新增幻灯片"
      >
        <Plus className="mr-1 size-3.5" />新增页
      </Button>
    </div>
  )
}
