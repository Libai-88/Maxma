/**
 * 浮层与面板的统一在场状态：挂载后从 closed 翻到 open 产生进入过渡，
 * 关闭时先停在 closed 等过渡结束再卸载。配合 motion.css 的 .motion-presence 使用。
 */
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react'

export type PresenceState = 'open' | 'closed'

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function usePresence(open: boolean, duration = 140): { mounted: boolean; state: PresenceState } {
  const [presence, setPresence] = useState<{ mounted: boolean; state: PresenceState }>(() => ({
    mounted: open,
    state: 'closed',
  }))
  const mountedRef = useRef(open)

  useEffect(() => {
    let frame = 0
    let fallback = 0
    let timer = 0
    const update = (mounted: boolean, state: PresenceState) => {
      mountedRef.current = mounted
      setPresence({ mounted, state })
    }
    const reduce = prefersReducedMotion()
    if (open) {
      if (reduce) {
        update(true, 'open')
        return
      }
      update(true, 'closed')
      let flipped = false
      const flip = () => {
        if (flipped) return
        flipped = true
        setPresence((current) => (current.mounted ? { ...current, state: 'open' } : current))
      }
      frame = window.requestAnimationFrame(() => {
        frame = 0
        flip()
      })
      fallback = window.setTimeout(() => {
        fallback = 0
        if (frame) {
          window.cancelAnimationFrame(frame)
          frame = 0
        }
        flip()
      }, 50)
    } else if (mountedRef.current) {
      setPresence((current) => ({ ...current, state: 'closed' }))
      if (reduce) {
        update(false, 'closed')
        return
      }
      timer = window.setTimeout(() => {
        timer = 0
        update(false, 'closed')
      }, Math.max(0, duration))
    }
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      if (fallback) window.clearTimeout(fallback)
      if (timer) window.clearTimeout(timer)
    }
  }, [open, duration])

  return presence
}

export function Presence({
  open,
  duration = 140,
  className,
  children,
}: {
  open: boolean
  duration?: number
  className?: string
  children: ReactNode
}) {
  const { mounted, state } = usePresence(open, duration)
  if (!mounted) return null
  return (
    <div
      className={className ? `motion-presence ${className}` : 'motion-presence'}
      data-presence-state={state}
    >
      {children}
    </div>
  )
}

/** 打开时记住来源焦点，关闭时若焦点仍在浮层内或落到 body，则归还给触发按钮。 */
export function useFocusReturn(open: boolean, containerRef: RefObject<HTMLElement | null>): void {
  const previousRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      previousRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    }
    if (!open && wasOpenRef.current) {
      const active = document.activeElement
      const inside = active instanceof HTMLElement && Boolean(containerRef.current?.contains(active))
      const onBody = !active || active === document.body
      if ((inside || onBody) && previousRef.current?.isConnected) {
        previousRef.current.focus({ preventScroll: true })
      }
      previousRef.current = null
    }
    wasOpenRef.current = open
  }, [open, containerRef])
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** 给列表项保留离场窗口：活跃项立即显示，移除项先标 closed 等 Presence 动画播完再真正删掉。 */
export interface RetainedItem<T> {
  key: string
  item: T
  open: boolean
}

export function useRetainedItems<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  duration = 160,
): RetainedItem<T>[] {
  const [retained, setRetained] = useState<RetainedItem<T>[]>(() => (
    items.map((item) => ({ key: keyOf(item), item, open: true }))
  ))
  const itemsRef = useRef(items)
  itemsRef.current = items
  const keyOfRef = useRef(keyOf)
  keyOfRef.current = keyOf
  const timersRef = useRef(new Map<string, number>())
  const signature = items.map(keyOf).join('\u0000')

  useEffect(() => {
    const currentItems = itemsRef.current
    const keyFn = keyOfRef.current
    const current = new Map(currentItems.map((item) => [keyFn(item), item] as const))
    setRetained((previous) => {
      let changed = false
      const next: RetainedItem<T>[] = []
      const seen = new Set<string>()
      for (const entry of previous) {
        const item = current.get(entry.key)
        if (item) {
          seen.add(entry.key)
          if (!entry.open || entry.item !== item) changed = true
          next.push({ key: entry.key, item, open: true })
        } else {
          if (entry.open) changed = true
          next.push(entry.open ? { ...entry, open: false } : entry)
        }
      }
      for (const [key, item] of current) {
        if (seen.has(key)) continue
        next.push({ key, item, open: true })
        changed = true
      }
      return changed ? next : previous
    })
  }, [signature])

  useEffect(() => {
    const timers = timersRef.current
    for (const entry of retained) {
      if (entry.open) {
        const existing = timers.get(entry.key)
        if (existing) {
          window.clearTimeout(existing)
          timers.delete(entry.key)
        }
      } else if (!timers.has(entry.key)) {
        const key = entry.key
        const timer = window.setTimeout(() => {
          timers.delete(key)
          setRetained((current) => current.filter((item) => item.key !== key))
        }, duration)
        timers.set(key, timer)
      }
    }
    for (const [key, timer] of timers) {
      if (!retained.some((entry) => entry.key === key)) {
        window.clearTimeout(timer)
        timers.delete(key)
      }
    }
  }, [retained, duration])

  useEffect(() => () => {
    for (const timer of timersRef.current.values()) window.clearTimeout(timer)
    timersRef.current.clear()
  }, [])

  return retained
}

/** 把 Tab 焦点留在浮层内部，避免模态打开时焦点跑到底下的页面。 */
export function trapTabKey(event: ReactKeyboardEvent<HTMLElement>, container: HTMLElement | null): void {
  if (event.key !== 'Tab' || !container) return
  const items = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE))
    .filter((item) => item.getClientRects().length > 0)
  if (items.length === 0) {
    event.preventDefault()
    return
  }
  const first = items[0]!
  const last = items[items.length - 1]!
  const active = document.activeElement
  if (event.shiftKey) {
    if (active === first || !container.contains(active)) {
      event.preventDefault()
      last.focus()
    }
  } else if (active === last || !container.contains(active)) {
    event.preventDefault()
    first.focus()
  }
}
