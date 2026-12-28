import { request } from './index'
import type { EvidencePreviewReference, EvidenceReference } from './evidence'
import type { DeckEvidenceBinding, DeckEvidencePointer } from '@/types/deck'

export interface DeckEvidenceItem extends DeckEvidencePointer {
  key: string
  elementId: string
  elementLabel: string
  point?: string
  ref: EvidencePreviewReference | null
  noticeKey: string | null
  reason: EvidenceReference['reason']
  previousExcerpt: string
  chartMismatch: boolean
  chartValue: number | null
  candidate: number | null
  gapTarget?: boolean
}

export interface DeckEvidenceSlide {
  slideId: string
  items: DeckEvidenceItem[]
  pending: boolean
  canConfirm: boolean
  token: string
}

export interface DeckEvidenceStatus {
  revision: number
  slides: DeckEvidenceSlide[]
  notices: Array<{ key: string; path: string; slideIds: string[] }>
}

function route(sessionId: string, tail: string) {
  return `/evidence/${tail}?${new URLSearchParams({ session_id: sessionId })}`
}

export const deckEvidenceApi = {
  status: (sessionId: string, deckId: string, signal?: AbortSignal) =>
    request<DeckEvidenceStatus>(route(sessionId, `deck/${encodeURIComponent(deckId)}`), { signal }),
  bind: (sessionId: string, pointer: DeckEvidencePointer) =>
    request<{ binding: DeckEvidenceBinding }>(route(sessionId, 'deck-binding'), { method: 'POST', body: JSON.stringify(pointer) }),
  confirm: (sessionId: string, deckId: string, slide: DeckEvidenceSlide, revision: number) =>
    request<{ ok: true }>(route(sessionId, `deck/${encodeURIComponent(deckId)}/confirm`), {
      method: 'POST', body: JSON.stringify({ slideId: slide.slideId, token: slide.token, revision }),
    }),
  checkValue: (sessionId: string, deckId: string, slide: DeckEvidenceSlide, revision: number, itemKey: string) =>
    request<{ ok: true }>(route(sessionId, `deck/${encodeURIComponent(deckId)}/check-value`), {
      method: 'POST', body: JSON.stringify({ slideId: slide.slideId, token: slide.token, revision, itemKey }),
    }),
}
