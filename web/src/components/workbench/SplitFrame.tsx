/**
 * SplitFrame — 面板内主从窗口的统一可调分栏容器。
 *
 * 隐藏区保持挂载，专注模式不会丢失编辑草稿、PDF/Office 渲染状态。
 * 拖动时 1:1 跟随；释放后吸附或进入主/次专注；双击恢复默认比例。
 */

import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react'

import type { SplitMode } from '@/lib/windowLayout'
import { cn } from '@/lib/utils'

interface SplitFrameProps {
  mode: SplitMode
  ratio: number
  defaultRatio: number
  minRatio: number
  maxRatio: number
  snapPoints: readonly number[]
  primaryLabel: string
  secondaryLabel: string
  onModeChange: (mode: SplitMode) => void
  onRatioChange: (ratio: number) => void
  className?: string
  primaryClassName?: string
  secondaryClassName?: string
  primary: ReactNode
  secondary: ReactNode
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function SplitFrame({
  mode,
  ratio,
  defaultRatio,
  minRatio,
  maxRatio,
  snapPoints,
  primaryLabel,
  secondaryLabel,
  onModeChange,
  onRatioChange,
  className,
  primaryClassName,
  secondaryClassName,
  primary,
  secondary,
}: SplitFrameProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{
    startY: number
    startRatio: number
    height: number
    current: number
    target: 'primary' | 'secondary' | null
  } | null>(null)
  const [dragRatio, setDragRatio] = useState<number | null>(null)
  const [dragTarget, setDragTarget] = useState<'primary' | 'secondary' | null>(null)
  const frameRef = useRef(0)
  const pendingRef = useRef<{ ratio: number; target: 'primary' | 'secondary' | null } | null>(null)
  const dragging = dragRatio !== null
  const shownRatio = dragRatio ?? ratio

  useEffect(() => () => {
    if (frameRef.current) window.cancelAnimationFrame(frameRef.current)
  }, [])

  function snap(value: number): number {
    const clamped = clamp(value, minRatio, maxRatio)
    for (const point of snapPoints) {
      if (Math.abs(clamped - point) <= 4) return point
    }
    return Math.round(clamped)
  }

  function startDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (mode !== 'split' || !containerRef.current) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = {
      startY: event.clientY,
      startRatio: ratio,
      height: Math.max(1, containerRef.current.clientHeight),
      current: ratio,
      target: null,
    }
    setDragRatio(ratio)
    setDragTarget(null)
    document.body.style.cursor = 'row-resize'
    document.body.style.userSelect = 'none'
  }

  function moveDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current
    if (!drag) return
    const raw = drag.startRatio + ((event.clientY - drag.startY) / drag.height) * 100
    const target = raw <= 10 ? 'primary' : raw >= 90 ? 'secondary' : null
    const next = clamp(raw, 8, 92)
    drag.current = next
    drag.target = target
    pendingRef.current = { ratio: Math.round(next), target }
    if (frameRef.current) return
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = 0
      const pending = pendingRef.current
      if (!pending) return
      setDragTarget(pending.target)
      setDragRatio(pending.ratio)
    })
  }

  function finishDrag(cancelled = false) {
    const drag = dragRef.current
    dragRef.current = null
    if (frameRef.current) {
      window.cancelAnimationFrame(frameRef.current)
      frameRef.current = 0
    }
    pendingRef.current = null
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    setDragRatio(null)
    setDragTarget(null)
    if (!drag || cancelled) return
    if (drag.target === 'primary' || drag.target === 'secondary') {
      onModeChange(drag.target)
      return
    }
    onRatioChange(snap(drag.current))
  }

  function onDividerKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 5 : -5
      onRatioChange(clamp(ratio + delta, minRatio, maxRatio))
    } else if (event.key === 'Home') {
      event.preventDefault()
      onRatioChange(minRatio)
    } else if (event.key === 'End') {
      event.preventDefault()
      onRatioChange(maxRatio)
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onModeChange(mode === 'secondary' ? 'split' : 'secondary')
    }
  }

  return (
    <div
      ref={containerRef}
      data-split-frame="true"
      data-split-mode={mode}
      data-split-dragging={dragging ? 'true' : 'false'}
      data-split-target={dragTarget ?? ''}
      className={cn('relative flex min-h-0 min-w-0 flex-col', className)}
    >
      <div
        data-split-primary="true"
        className={cn(
          'min-h-0 min-w-0',
          mode === 'secondary' ? 'hidden' : mode === 'primary' ? 'flex flex-1 flex-col' : 'flex shrink-0 flex-col',
          !dragging && mode === 'split' && 'transition-[height] duration-base ease-out-quint',
          primaryClassName,
        )}
        style={mode === 'split' ? { height: `${shownRatio}%` } : undefined}
      >
        {primary}
      </div>

      {mode === 'split' && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={`调整${primaryLabel}与${secondaryLabel}高度`}
          aria-valuemin={minRatio}
          aria-valuemax={maxRatio}
          aria-valuenow={Math.round(ratio)}
          tabIndex={0}
          title={`拖动调整${primaryLabel}高度，双击恢复默认；聚焦后可用 ↑/↓ 调整`}
          onPointerDown={startDrag}
          onPointerMove={moveDrag}
          onPointerUp={() => finishDrag(false)}
          onPointerCancel={() => finishDrag(true)}
          onDoubleClick={() => onRatioChange(defaultRatio)}
          onKeyDown={onDividerKeyDown}
          className={cn(
            'group relative flex h-2.5 shrink-0 cursor-row-resize touch-none items-center justify-center outline-none',
            dragTarget && 'cursor-row-resize',
          )}
        >
          <span className={cn(
            'h-px w-full bg-border transition-colors duration-fast group-hover:bg-primary/50 group-focus-visible:bg-primary/60',
            dragging && 'bg-primary/60',
          )} />
          <span className={cn(
            'pointer-events-none absolute h-1 w-8 rounded-full bg-border transition-colors duration-fast group-hover:bg-primary/50 group-focus-visible:bg-primary/60',
            dragging && 'bg-primary/60',
          )} />
        </div>
      )}

      <div
        data-split-secondary="true"
        className={cn(
          'min-h-0 min-w-0 flex-1 flex-col',
          mode === 'primary' ? 'hidden' : 'flex',
          mode === 'secondary' && 'motion-split-focus-in',
          secondaryClassName,
        )}
      >
        {secondary}
      </div>

      {dragTarget && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute left-1/2 top-1/2 z-20 -translate-x-1/2 -translate-y-1/2 rounded-md border border-border bg-popover px-2.5 py-1.5 text-caption text-popover-foreground elev-2"
        >
          松开进入{dragTarget === 'primary' ? primaryLabel : secondaryLabel}专注
        </div>
      )}
    </div>
  )
}
