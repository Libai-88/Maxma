import { useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import type { DeckElement } from '@/types/deck'
import { containsDeckBox, deckElementBounds } from '@/lib/deckReflow'
import type { DeckBox } from '@/lib/deckReflow'

function point(event: PointerEvent<HTMLDivElement>) {
  const rect = event.currentTarget.getBoundingClientRect()
  return { x: Math.max(0, Math.min(rect.width, event.clientX - rect.left)), y: Math.max(0, Math.min(rect.height, event.clientY - rect.top)) }
}

function box(start: { x: number; y: number }, end: { x: number; y: number }): DeckBox {
  return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(start.x - end.x), height: Math.abs(start.y - end.y) }
}

interface Props {
  elements: DeckElement[]
  selected: string[]
  onChange: (ids: string[]) => void
  scale: number
  enabled: boolean
}

export function DeckReflowSelection({ elements, selected, onChange, scale, enabled }: Props) {
  const start = useRef<{ x: number; y: number; pointerId: number } | null>(null)
  const [marquee, setMarquee] = useState<DeckBox | null>(null)

  return <div
    className={`absolute inset-0 touch-none ${enabled ? 'cursor-crosshair' : 'pointer-events-none'}`}
    data-deck-reflow-selection
    onPointerDown={(event) => {
      if (event.button !== 0 || !event.isPrimary || start.current) return
      event.preventDefault()
      event.currentTarget.closest<HTMLElement>('[role="application"]')?.focus({ preventScroll: true })
      event.currentTarget.setPointerCapture(event.pointerId)
      start.current = { ...point(event), pointerId: event.pointerId }
    }}
    onPointerMove={(event) => {
      if (start.current?.pointerId === event.pointerId) setMarquee(box(start.current, point(event)))
    }}
    onLostPointerCapture={() => { start.current = null; setMarquee(null) }}
    onPointerUp={(event) => {
      if (start.current?.pointerId !== event.pointerId) return
      const drawn = box(start.current, point(event))
      start.current = null
      setMarquee(null)
      const editable = elements.filter((element) => !element.hidden && !element.locked)
      if (drawn.width < 4 && drawn.height < 4) {
        const hit = document.elementsFromPoint(event.clientX, event.clientY).find((node) => (
          node.hasAttribute('data-deck-element') && event.currentTarget.parentElement?.contains(node)
        ))?.getAttribute('data-deck-element')
        const id = editable.find((element) => element.id === hit)?.id
        if (event.shiftKey) {
          if (id) onChange(selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id])
        } else onChange(id ? [id] : [])
        return
      }
      const logical = { x: drawn.x / scale, y: drawn.y / scale, width: drawn.width / scale, height: drawn.height / scale }
      const ids = editable.filter((element) => containsDeckBox(logical, deckElementBounds(element), 0.5)).map(({ id }) => id)
      onChange(event.shiftKey ? [...new Set([...selected, ...ids])] : ids)
    }}
  >
    {elements.filter(({ id }) => selected.includes(id)).map((element) => <div
      key={element.id} aria-hidden className="pointer-events-none absolute outline outline-2 outline-link"
      style={{ left: element.x * scale, top: element.y * scale, width: element.width * scale, height: element.height * scale, transform: `rotate(${element.rotation}deg)` }}
    />)}
    {marquee && <div aria-hidden className="pointer-events-none absolute border border-link bg-link/15"
      style={{ left: marquee.x, top: marquee.y, width: marquee.width, height: marquee.height }} />}
  </div>
}
