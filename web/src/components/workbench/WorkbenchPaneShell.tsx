/**
 * WorkbenchPaneShell — Pane 的统一外壳。
 *
 * 负责：非当前 Pane 仅 hidden 保活；错误只影响当前 Pane；应用内悬浮窗口的
 * 拖动/缩放；以及悬浮状态与停靠状态之间不卸载内容。
 */

import { Component, useRef, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { Minimize2, Move } from 'lucide-react'

import type { FloatingRect, ViewportSize } from '@/lib/windowLayout'
import { clampFloatingRect } from '@/lib/windowLayout'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

class PaneErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean; attempt: number }
> {
  state = { failed: false, attempt: 0 }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) {
      return <div key={this.state.attempt} className="contents">{this.props.children}</div>
    }
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center">
        <p className="text-sm font-medium">这个面板未能加载</p>
        <p className="text-xs text-muted-foreground">其他面板和对话不受影响。</p>
        <button
          type="button"
          className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-accent"
          onClick={() => this.setState((state) => ({ failed: false, attempt: state.attempt + 1 }))}
        >
          重新加载
        </button>
      </div>
    )
  }
}

interface WorkbenchPaneShellProps {
  id: string
  active: boolean
  className?: string
  children: ReactNode
  title?: string
  floatingRect?: FloatingRect | null
  viewport?: ViewportSize
  onDockFloating?: () => void
  onFloatingRectChange?: (rect: FloatingRect) => void
}

export function WorkbenchPaneShell({
  id,
  active,
  className,
  children,
  title,
  floatingRect,
  viewport,
  onDockFloating,
  onFloatingRectChange,
}: WorkbenchPaneShellProps) {
  const shellRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{
    mode: 'move' | 'resize'
    startX: number
    startY: number
    startRect: FloatingRect
  } | null>(null)

  function currentViewport(): ViewportSize {
    if (viewport) return viewport
    if (typeof window === 'undefined') return { width: 1440, height: 960 }
    return { width: window.innerWidth, height: window.innerHeight }
  }

  function startPointer(event: ReactPointerEvent<HTMLElement>, mode: 'move' | 'resize') {
    if (!floatingRect || !onFloatingRectChange) return
    if (mode === 'move' && (event.target as Element).closest('button')) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = {
      mode,
      startX: event.clientX,
      startY: event.clientY,
      startRect: floatingRect,
    }
    document.body.style.cursor = mode === 'move' ? 'grabbing' : 'nwse-resize'
    document.body.style.userSelect = 'none'
  }

  function movePointer(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current
    if (!drag || !onFloatingRectChange) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    const raw: FloatingRect = drag.mode === 'move'
      ? { ...drag.startRect, x: drag.startRect.x + dx, y: drag.startRect.y + dy }
      : { ...drag.startRect, width: drag.startRect.width + dx, height: drag.startRect.height + dy }
    onFloatingRectChange(clampFloatingRect(raw, currentViewport()))
  }

  function endPointer() {
    if (!dragRef.current) return
    dragRef.current = null
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
  }

  function headerKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if (!floatingRect || !onFloatingRectChange) return
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
    event.preventDefault()
    const delta = 16
    const dx = event.key === 'ArrowLeft' ? -delta : event.key === 'ArrowRight' ? delta : 0
    const dy = event.key === 'ArrowUp' ? -delta : event.key === 'ArrowDown' ? delta : 0
    const next: FloatingRect = event.shiftKey
      ? { ...floatingRect, width: floatingRect.width + dx, height: floatingRect.height + dy }
      : { ...floatingRect, x: floatingRect.x + dx, y: floatingRect.y + dy }
    onFloatingRectChange(clampFloatingRect(next, currentViewport()))
  }

  const visible = active || Boolean(floatingRect)
  const label = title ?? '面板'

  return (
    <div
      ref={shellRef}
      data-workbench-pane={id}
      data-floating={floatingRect ? 'true' : 'false'}
      className={cn(
        floatingRect
          ? 'motion-float-in fixed z-30 flex flex-col overflow-hidden rounded-xl border border-border bg-background elev-3'
          : cn('min-h-0 flex-1 flex-col', visible ? 'flex' : 'hidden'),
      )}
      style={floatingRect
        ? { left: floatingRect.x, top: floatingRect.y, width: floatingRect.width, height: floatingRect.height }
        : undefined}
    >
      {floatingRect && (
        <header
          role="toolbar"
          aria-label={`${label}悬浮窗口标题栏`}
          tabIndex={0}
          title="拖动移动窗口；方向键移动，Shift+方向键调整大小"
          onPointerDown={(event) => startPointer(event, 'move')}
          onPointerMove={movePointer}
          onPointerUp={endPointer}
          onPointerCancel={endPointer}
          onKeyDown={headerKeyDown}
          className="flex shrink-0 cursor-grab touch-none items-center justify-between gap-2 border-b border-border bg-[var(--nd-paper-raised)] px-2.5 py-1.5 outline-none active:cursor-grabbing focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="flex min-w-0 items-center gap-1.5 text-caption font-medium text-foreground">
            <Move className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="truncate">{label}</span>
          </span>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="停靠回工作台"
            title="停靠回工作台"
            onClick={onDockFloating}
          >
            <Minimize2 className="size-3.5" />
          </Button>
        </header>
      )}
      <div className={cn('min-h-0 flex-1 flex-col', visible ? 'flex' : 'hidden', className)}>
        <PaneErrorBoundary>{children}</PaneErrorBoundary>
      </div>
      {floatingRect && (
        <div
          aria-hidden="true"
          onPointerDown={(event) => startPointer(event, 'resize')}
          onPointerMove={movePointer}
          onPointerUp={endPointer}
          onPointerCancel={endPointer}
          className="absolute bottom-0 right-0 z-10 size-4 cursor-nwse-resize touch-none"
        >
          <span className="absolute bottom-1 right-1 size-2 rounded-br border-b-2 border-r-2 border-muted-foreground/50" />
        </div>
      )}
    </div>
  )
}
