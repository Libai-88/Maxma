import { memo, useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react'
import { ArrowDownRight, BookOpen, X } from 'lucide-react'
import { usePresence } from '@/components/ui/presence'
import type { ChatTurn } from '@/types'
import { buildConversationLandmarks, sampleRailLandmarks, type ConversationLandmark } from '@/lib/conversationRoute'
import { findTurnAtLine } from '@/lib/conversationScroll'

interface ConversationRouteProps {
  turns: readonly ChatTurn[]
  sessionId?: string
  scrollRef: RefObject<HTMLDivElement | null>
  turnNodesRef: RefObject<readonly HTMLElement[]>
  onNavigate: () => void
}

export const ConversationRoute = memo(function ConversationRoute({ turns, sessionId, scrollRef, turnNodesRef, onNavigate }: ConversationRouteProps) {
  const [open, setOpen] = useState(false)
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const panelId = useId()
  const panel = usePresence(open, 200)

  const sections = useMemo(() => {
    const grouped = new Map<string, ConversationLandmark[]>()
    for (const landmark of buildConversationLandmarks(turns)) {
      const group = grouped.get(landmark.turnId)
      if (group) group.push(landmark)
      else grouped.set(landmark.turnId, [landmark])
    }
    return [...grouped.values()]
  }, [turns])
  const rail = useMemo(() => sampleRailLandmarks(sections.map((section) =>
    section.find((item) => item.kind === 'approval' || item.kind === 'plan') ?? section[0],
  ), 18), [sections])
  const visible = sections.length >= 2
  const firstTurnId = turns[0]?.id
  const activeIndex = sections.find((section) => section[0].turnId === activeTurnId)?.[0].turnIndex ?? 0
  const progress = activeIndex / Math.max(1, turns.length - 1)

  useEffect(() => {
    setOpen(false)
    setAnnouncement('')
  }, [sessionId])

  useEffect(() => {
    if (!visible) return
    const container = scrollRef.current
    if (!container) return

    let frame = 0
    const measure = () => {
      frame = 0
      const items = turnNodesRef.current
      const probe = container.getBoundingClientRect().top + Math.min(120, container.clientHeight * 0.24)
      const current = items[findTurnAtLine(items, probe)]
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
  }, [scrollRef, turnNodesRef, firstTurnId, turns.length, visible])

  useEffect(() => {
    if (!open) return
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [open])

  useEffect(() => {
    if (!open || panel.state !== 'open') return
    const preferred = panelRef.current?.querySelector<HTMLButtonElement>('[aria-current="location"]')
    const first = panelRef.current?.querySelector<HTMLButtonElement>('[data-directory-section]')
    const initial = preferred ?? first
    initial?.focus()
  }, [open, panel.state])

  if (!visible) return null

  const closePanel = () => {
    setOpen(false)
    triggerRef.current?.focus({ preventScroll: true })
  }

  const jumpTo = (landmark: ConversationLandmark) => {
    const container = scrollRef.current
    if (!container) return
    const turn = turnNodesRef.current.find((item) => item.dataset.messageId === landmark.turnId)
    if (!turn) return

    const target = turn.querySelector<HTMLElement>(`[data-conversation-landmark="${landmark.kind}"]`) ?? turn
    onNavigate()
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    target.scrollIntoView({ behavior: reduced ? 'instant' : 'smooth', block: 'start' })
    target.focus({ preventScroll: true })
    setActiveTurnId(landmark.turnId)
    setAnnouncement(`已定位到第 ${landmark.turnIndex + 1} 轮的${landmark.label}`)
    setOpen(false)
  }

  return (
    <div
      ref={rootRef}
      className="conversation-route"
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          closePanel()
        }
      }}
    >
      <span className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</span>

      <button
        ref={triggerRef}
        type="button"
        className="conversation-route__trigger press-scale"
        aria-label={`打开对话目录，共 ${turns.length} 轮`}
        aria-controls={panel.mounted ? panelId : undefined}
        aria-expanded={open}
        title="对话目录"
        onClick={() => open ? closePanel() : setOpen(true)}
      >
        <BookOpen className="size-4" aria-hidden />
      </button>

      <div className="conversation-route__rail" aria-hidden="true">
        <span className="conversation-route__progress" style={{ scale: `1 ${progress}` }} />
        {rail.map((landmark) => (
          <button
            key={landmark.turnId}
            type="button"
            tabIndex={-1}
            title={`第 ${landmark.turnIndex + 1} 轮 · ${landmark.preview}`}
            className="conversation-route__tick"
            data-kind={landmark.kind}
            data-current={activeTurnId === landmark.turnId ? 'true' : undefined}
            style={{ top: `${landmark.turnIndex / (turns.length - 1) * 100}%` }}
            onClick={() => jumpTo(landmark)}
          />
        ))}
      </div>

      {panel.mounted && (
        <nav
          id={panelId}
          ref={panelRef}
          className="conversation-route__panel motion-presence"
          data-presence-state={panel.state}
          aria-label="对话目录"
          inert={!open}
        >
          <header className="conversation-route__head">
            <div>
              <h2>对话目录</h2>
              <p>{turns.length} 轮对话</p>
            </div>
            <button type="button" className="conversation-route__close" aria-label="收起对话目录" onClick={closePanel}>
              <X className="size-4" aria-hidden />
            </button>
          </header>
          <ol className="conversation-route__list">
            {sections.map((section) => {
              const start = section[0]
              const current = activeTurnId === start.turnId
              const prompt = section.find((item) => item.kind === 'prompt')
              return (
                <li key={start.turnId} className="conversation-route__section" data-current={current || undefined}>
                  <button
                    type="button"
                    className="conversation-route__item"
                    data-directory-section
                    aria-current={current ? 'location' : undefined}
                    onClick={() => jumpTo(prompt ?? start)}
                  >
                    <span className="conversation-route__index">{String(start.turnIndex + 1).padStart(2, '0')}</span>
                    <span className="conversation-route__title">{prompt?.preview || `第 ${start.turnIndex + 1} 轮`}</span>
                    <ArrowDownRight className="size-4" aria-hidden />
                  </button>
                  {section.some((item) => item.kind !== 'prompt') && (
                    <div className="conversation-route__links">
                      {section.filter((item) => item.kind !== 'prompt').map((item) => (
                        <button key={item.id} type="button" data-kind={item.kind} title={item.preview} onClick={() => jumpTo(item)}>
                          {item.label}
                        </button>
                      ))}
                    </div>
                  )}
                </li>
              )
            })}
          </ol>
        </nav>
      )}
    </div>
  )
})
