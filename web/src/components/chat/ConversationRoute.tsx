import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { ChevronRight, Route } from 'lucide-react'
import { usePresence } from '@/components/ui/presence'
import type { ChatTurn } from '@/types'
import { cn } from '@/lib/utils'
import { buildConversationLandmarks, sampleRailLandmarks, type ConversationLandmark } from '@/lib/conversationRoute'

interface ConversationRouteProps {
  turns: readonly ChatTurn[]
  scrollRef: RefObject<HTMLDivElement | null>
}

export function ConversationRoute({ turns, scrollRef }: ConversationRouteProps) {
  const [open, setOpen] = useState(false)
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panel = usePresence(open, 200)

  const landmarks = useMemo(() => buildConversationLandmarks(turns), [turns])
  const railLandmarks = useMemo(() => sampleRailLandmarks(landmarks), [landmarks])
  const visible = turns.length >= 2 && landmarks.length >= 3

  useEffect(() => {
    if (!visible) return
    const container = scrollRef.current
    if (!container) return

    let frame = 0
    const measure = () => {
      frame = 0
      const items = Array.from(
        container.querySelectorAll<HTMLElement>(':scope [data-message-id]'),
      )
      const probe = container.getBoundingClientRect().top + Math.min(120, container.clientHeight * 0.24)
      let current: HTMLElement | null = null

      for (const item of items) {
        const rect = item.getBoundingClientRect()
        if (rect.bottom >= probe) {
          current = item
          break
        }
      }
      if (!current && items.length > 0) current = items[items.length - 1]
      setActiveTurnId(current?.dataset.messageId ?? null)
    }

    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(measure)
    }

    measure()
    container.addEventListener('scroll', schedule, { passive: true })
    const resize = new ResizeObserver(schedule)
    resize.observe(container)
    return () => {
      container.removeEventListener('scroll', schedule)
      resize.disconnect()
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [scrollRef, turns.length, visible])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
      triggerRef.current?.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  if (!visible) return null

  const jumpTo = (landmark: ConversationLandmark) => {
    const container = scrollRef.current
    if (!container) return
    const target = Array.from(
      container.querySelectorAll<HTMLElement>('[data-message-id]'),
    ).find((item) => item.dataset.messageId === landmark.turnId)
    if (!target) return

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' })
    target.focus({ preventScroll: true })
    setActiveTurnId(landmark.turnId)
    setAnnouncement(`已定位到第 ${landmark.turnIndex + 1} 轮的${landmark.label}`)
    setOpen(false)
    window.requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }))
  }

  const progress = turns.length > 1
    ? Math.max(0, Math.min(1, (Math.max(0, landmarks.find((item) => item.turnId === activeTurnId)?.turnIndex ?? 0)) / (turns.length - 1)))
    : 0

  return (
    <div
      ref={rootRef}
      className={cn('conversation-route', open && 'is-open')}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <span className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</span>

      <button
        ref={triggerRef}
        type="button"
        className="conversation-route__trigger"
        aria-label={`打开对话航迹，共 ${landmarks.length} 个地标`}
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <Route className="size-3.5" aria-hidden />
        <span className="conversation-route__progress" aria-hidden>
          <span style={{ height: `${Math.round(progress * 100)}%` }} />
        </span>
      </button>

      <div className="conversation-route__rail" aria-hidden="true">
        {railLandmarks.map((landmark) => {
          const top = turns.length > 1 ? (landmark.turnIndex / (turns.length - 1)) * 100 : 0
          return (
            <button
              key={landmark.id}
              type="button"
              tabIndex={-1}
              title={`${landmark.label} · ${landmark.preview}`}
              data-kind={landmark.kind}
              className={cn('conversation-route__tick', activeTurnId === landmark.turnId && 'is-active')}
              style={{ top: `${top}%` }}
              onClick={() => jumpTo(landmark)}
            />
          )
        })}
      </div>

      {panel.mounted && (
        <aside
          className="conversation-route__panel motion-presence"
          data-presence-state={panel.state}
          aria-label="对话航迹目录"
        >
          <header className="conversation-route__head">
            <div>
              <span className="nd-eyebrow">对话航迹</span>
              <p>{turns.length} 轮 · {landmarks.length} 个地标</p>
            </div>
            <button
              type="button"
              className="conversation-route__close"
              aria-label="收起对话航迹"
              onClick={() => {
                setOpen(false)
                triggerRef.current?.focus()
              }}
            >
              <ChevronRight className="size-3.5" aria-hidden />
            </button>
          </header>
          <div className="conversation-route__list">
            {landmarks.map((landmark, index) => (
              <button
                key={landmark.id}
                type="button"
                className={cn(
                  'conversation-route__item',
                  activeTurnId === landmark.turnId && 'is-active',
                )}
                aria-current={activeTurnId === landmark.turnId ? 'location' : undefined}
                onClick={() => jumpTo(landmark)}
              >
                <span className="conversation-route__index">{String(landmark.turnIndex + 1).padStart(2, '0')}</span>
                <span className="conversation-route__copy">
                  <span className="conversation-route__kind">{landmark.label}</span>
                  <span className="conversation-route__preview">{landmark.preview || '—'}</span>
                </span>
                <span className="sr-only">第 {index + 1} 个地标</span>
              </button>
            ))}
          </div>
        </aside>
      )}
    </div>
  )
}
