/**
 * 可编辑舞台：选中、拖动、缩放与键盘微调。
 * 坐标统一按 1280 逻辑宽度换算，缩放窗口不会改变元素数据。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'

import type { DeckAspect, DeckDoc, DeckSlide } from '@/types/deck'
import { deckTheme } from '@/lib/deckThemes'
import { deckStageSize } from '@/lib/deckLayouts'
import { DeckSlideView } from './DeckSlideView'
import { DeckReflowSelection } from './DeckReflowSelection'

interface DeckStageProps {
  deck: DeckDoc
  slide: DeckSlide
  selectedElementId: string | null
  onSelectElement: (elementId: string | null) => void
  onUpdateElement: (elementId: string, patch: Record<string, unknown>) => void
  onNotice?: (message: string) => void
  reflow?: {
    selected: string[]
    onChange: (ids: string[]) => void
    onExit: () => void
    readOnly: boolean
    proposedSlide?: DeckSlide
  }
}

type DragMode = 'move' | 'resize'

interface DragState {
  mode: DragMode
  elementId: string
  startX: number
  startY: number
  originX: number
  originY: number
  originWidth: number
  originHeight: number
  scale: number
}

const HANDLE_SIZE = 10

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function DeckStage({
  deck,
  slide,
  selectedElementId,
  onSelectElement,
  onUpdateElement,
  onNotice,
  reflow,
}: DeckStageProps) {
  const theme = deckTheme(deck.themeId)
  const stage = deckStageSize(deck.aspect as DeckAspect)
  const hostRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const dragRef = useRef<DragState | null>(null)
  const [dragging, setDragging] = useState(false)
  const [preview, setPreview] = useState<{ elementId: string; patch: Record<string, unknown> } | null>(null)
  const previewRef = useRef<{ elementId: string; patch: Record<string, unknown> } | null>(null)
  const previewFrameRef = useRef(0)
  const lastPatchRef = useRef<{ elementId: string; patch: Record<string, unknown> } | null>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const measure = () => {
      const rect = host.getBoundingClientRect()
      const padding = 32
      const availableWidth = Math.max(160, rect.width - padding)
      const availableHeight = Math.max(120, rect.height - padding)
      const ratio = stage.width / stage.height
      const byWidth = availableWidth
      const byHeight = availableHeight * ratio
      setWidth(Math.round(Math.min(byWidth, byHeight)))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(host)
    return () => observer.disconnect()
  }, [stage.width, stage.height])

  useEffect(() => () => {
    if (previewFrameRef.current) window.cancelAnimationFrame(previewFrameRef.current)
  }, [])

  const shownSlide = reflow?.proposedSlide ?? (preview
    ? {
        ...slide,
        elements: slide.elements.map((element) => (
          element.id === preview.elementId ? { ...element, ...preview.patch } : element
        )),
      }
    : slide)
  const selected = reflow ? null : shownSlide.elements.find((element) => element.id === selectedElementId) ?? null
  const scale = width > 0 ? width / stage.width : 1

  const startDrag = useCallback((
    event: ReactPointerEvent<HTMLDivElement>,
    mode: DragMode,
  ) => {
    if (!selected) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    lastPatchRef.current = null
    previewRef.current = null
    dragRef.current = {
      mode,
      elementId: selected.id,
      startX: event.clientX,
      startY: event.clientY,
      originX: selected.x,
      originY: selected.y,
      originWidth: selected.width,
      originHeight: selected.height,
      scale: scale || 1,
    }
    setDragging(true)
  }, [scale, selected])

  const schedulePreview = useCallback((next: { elementId: string; patch: Record<string, unknown> }) => {
    previewRef.current = next
    if (previewFrameRef.current) return
    previewFrameRef.current = window.requestAnimationFrame(() => {
      previewFrameRef.current = 0
      setPreview(previewRef.current)
    })
  }, [])

  const moveDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag) return
    const dx = (event.clientX - drag.startX) / drag.scale
    const dy = (event.clientY - drag.startY) / drag.scale
    const patch = drag.mode === 'move'
      ? {
          x: Math.round(clampNumber(drag.originX + dx, -stage.width, stage.width)),
          y: Math.round(clampNumber(drag.originY + dy, -stage.height, stage.height)),
        }
      : {
          width: Math.round(clampNumber(drag.originWidth + dx, 24, stage.width)),
          height: Math.round(clampNumber(drag.originHeight + dy, 20, stage.height)),
        }
    const previous = lastPatchRef.current?.patch
    const patchRecord = patch as Record<string, unknown>
    if (previous && Object.keys(patchRecord).every((key) => previous[key] === patchRecord[key])) return
    const next = { elementId: drag.elementId, patch }
    lastPatchRef.current = next
    schedulePreview(next)
  }, [schedulePreview, stage.height, stage.width])

  const endDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    if (previewFrameRef.current) {
      window.cancelAnimationFrame(previewFrameRef.current)
      previewFrameRef.current = 0
    }
    const last = lastPatchRef.current
    dragRef.current = null
    lastPatchRef.current = null
    previewRef.current = null
    setPreview(null)
    setDragging(false)
    if (last) onUpdateElement(last.elementId, last.patch)
  }, [onUpdateElement])

  const nudge = useCallback((dx: number, dy: number) => {
    if (!selected) return
    onUpdateElement(selected.id, {
      x: Math.round(selected.x + dx),
      y: Math.round(selected.y + dy),
    })
  }, [onUpdateElement, selected])

  return (
    <div className="relative flex min-h-0 flex-1 flex-col" data-deck-stage="true">
      <div
        ref={hostRef}
        className="flex min-h-0 flex-1 items-center justify-center overflow-auto scrollbar-thin p-4"
        onPointerDown={() => { if (!reflow) onSelectElement(null) }}
        onKeyDown={(event) => {
          if (reflow && event.key === 'Escape') { event.preventDefault(); reflow.onExit(); return }
          if (!selected) return
          const step = event.shiftKey ? 10 : 1
          if (event.key === 'ArrowLeft') { event.preventDefault(); nudge(-step, 0) }
          else if (event.key === 'ArrowRight') { event.preventDefault(); nudge(step, 0) }
          else if (event.key === 'ArrowUp') { event.preventDefault(); nudge(0, -step) }
          else if (event.key === 'ArrowDown') { event.preventDefault(); nudge(0, step) }
          else if (event.key === 'Escape') { event.preventDefault(); onSelectElement(null) }
          else if ((event.key === 'Delete' || event.key === 'Backspace') && selected) {
            event.preventDefault()
            onNotice?.('按检查器里的「删除元素」移除该元素')
          }
        }}
        tabIndex={0}
        role="application"
        aria-label="演示文稿编辑区"
      >
        {width > 0 && (
          <div
            className="relative border border-border elev-1"
            style={{ width, height: stage.height * scale }}
          >
            <DeckSlideView
              slide={shownSlide}
              aspect={deck.aspect}
              theme={theme}
              width={width}
              selectedElementId={reflow ? null : selectedElementId}
              onSelectElement={onSelectElement}
              interactive={!reflow}
            />
            {reflow && <DeckReflowSelection key={slide.id} elements={shownSlide.elements} selected={reflow.readOnly ? [] : reflow.selected}
              onChange={reflow.onChange} scale={scale} enabled={!reflow.readOnly} />}
            {selected && (
              <div
                aria-hidden
                style={{
                  position: 'absolute',
                  left: selected.x * scale,
                  top: selected.y * scale,
                  width: selected.width * scale,
                  height: selected.height * scale,
                  border: `1.5px solid ${theme.accent}`,
                  cursor: dragging ? 'grabbing' : 'move',
                  pointerEvents: 'auto',
                }}
                onPointerDown={(event) => startDrag(event, 'move')}
                onPointerMove={moveDrag}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
              >
                <div
                  role="button"
                  tabIndex={-1}
                  aria-label="调整元素尺寸"
                  onPointerDown={(event) => startDrag(event, 'resize')}
                  onPointerMove={moveDrag}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  style={{
                    position: 'absolute',
                    right: -HANDLE_SIZE / 2,
                    bottom: -HANDLE_SIZE / 2,
                    width: HANDLE_SIZE,
                    height: HANDLE_SIZE,
                    background: theme.accent,
                    borderRadius: 2,
                    cursor: 'nwse-resize',
                  }}
                />
              </div>
            )}
          </div>
        )}
      </div>
      <p className="shrink-0 border-t border-border px-3 py-1.5 text-micro text-muted-foreground">
        {reflow ? (reflow.readOnly ? ' ' : '拖框选择对象，按住 Shift 可追加或取消点选') : selected
          ? `${selected.name || selected.type} · x=${Math.round(selected.x)} y=${Math.round(selected.y)} · ${Math.round(selected.width)}×${Math.round(selected.height)} · 方向键微调，Shift 步进 10`
          : '点选元素可拖动；双击左侧缩略图切换页面'}
      </p>
    </div>
  )
}
