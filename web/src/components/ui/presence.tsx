/**
 * 浮层与面板的统一在场状态：挂载后从 closed 翻到 open 产生进入过渡，
 * 关闭时先停在 closed 等过渡结束再卸载。配合 motion.css 的 .motion-presence 使用。
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react'

export type PresenceState = 'open' | 'closed'

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function usePresence(open: boolean, duration = 200): { mounted: boolean; state: PresenceState } {
  return usePresenceState(open, duration)
}

function usePresenceState(
  open: boolean,
  duration: number,
  nodeRef?: RefObject<HTMLDivElement | null>,
): { mounted: boolean; state: PresenceState } {
  const [presence, setPresence] = useState<{ mounted: boolean; state: PresenceState }>(() => ({
    mounted: open,
    state: 'closed',
  }))
  // render 阶段同步派生挂载态：open 翻 true 的第一次 DOM 提交就是 mounted:true + closed，
  // 不再先渲染 null 再等被动 effect 补挂载，从根上消除「新节点与 open 状态同代样式解析」导致的入场跳过。
  const [prevOpen, setPrevOpen] = useState(open)
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (open) setPresence({ mounted: true, state: 'closed' })
  }

  useEffect(() => {
    let timer = 0
    if (open) {
      setPresence((current) => (current.mounted ? current : { mounted: true, state: 'closed' }))
    } else if (prefersReducedMotion()) {
      setPresence({ mounted: false, state: 'closed' })
      return
    } else {
      setPresence((current) => (current.mounted && current.state !== 'closed' ? { ...current, state: 'closed' } : current))
      timer = window.setTimeout(() => {
        timer = 0
        setPresence({ mounted: false, state: 'closed' })
      }, Math.max(0, duration))
    }
    return () => {
      if (timer) window.clearTimeout(timer)
    }
  }, [open, duration])

  // 当 DOM 已经处于 closed 状态时（首帧或刚从 open 切到 closed 的提交后），在目标节点自身上强制解析一次计算样式，
  // 再在同一 layout 阶段翻成 open：浏览器在首次绘制前就能以已解析的 closed 值为起点建立 CSS 过渡。
  useLayoutEffect(() => {
    if (!open || !presence.mounted || presence.state !== 'closed') return
    if (prefersReducedMotion()) {
      setPresence({ mounted: true, state: 'open' })
      return
    }
    const node = nodeRef?.current
    if (typeof window !== 'undefined') {
      void (node ? window.getComputedStyle(node).opacity : window.getComputedStyle(document.body).opacity)
    }
    setPresence({ mounted: true, state: 'open' })
  }, [open, presence.mounted, presence.state, nodeRef])

  return presence
}

export function Presence({
  open,
  duration = 200,
  className,
  children,
}: {
  open: boolean
  duration?: number
  className?: string
  children: ReactNode
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const openedOnceRef = useRef(false)
  const { mounted, state } = usePresenceState(open, duration, rootRef)
  if (state === 'open') openedOnceRef.current = true
  if (!mounted) return null
  return (
    <div
      ref={rootRef}
      className={className ? `motion-presence ${className}` : 'motion-presence'}
      data-presence-state={state}
      inert={state === 'closed' && openedOnceRef.current}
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
    .filter((item) => item.tabIndex >= 0 && item.getClientRects().length > 0)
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
