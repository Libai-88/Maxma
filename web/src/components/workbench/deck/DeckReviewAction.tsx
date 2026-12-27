import { useEffect, useState } from 'react'
import { useInRouterContext, useNavigate } from 'react-router-dom'
import { ClipboardCheck, Loader2 } from 'lucide-react'
import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { deckDeliveryCheck } from '@/lib/deckComposition'
import { useCapabilitiesStore } from '@/stores/capabilities'
import type { CoworkDeckReview } from '@/types/cowork'
import type { DeckDoc } from '@/types/deck'

export function useDeckReview(candidateSession: string | undefined, deckId: string | undefined) {
  const inRouter = useInRouterContext()
  const enabled = useCapabilitiesStore((state) => state.capabilities?.features?.cowork?.enabled === true)
  const sessionId = inRouter && enabled ? candidateSession : undefined
  const [snapshot, setSnapshot] = useState<{ sessionId: string; deckId: string; review: CoworkDeckReview | null } | null>(null)
  useEffect(() => {
    if (!sessionId || !deckId) return
    let active = true
    let request = 0
    const refresh = async () => {
      const id = ++request
      try {
        const { review } = await api.getCoworkDeckReview(sessionId, deckId)
        if (active && id === request) setSnapshot({ sessionId, deckId, review })
      } catch { /* a submit request can still report the current state */ }
    }
    void refresh()
    window.addEventListener('focus', refresh)
    return () => { active = false; window.removeEventListener('focus', refresh) }
  }, [sessionId, deckId])
  const review = snapshot && snapshot.sessionId === sessionId && snapshot.deckId === deckId ? snapshot.review : null
  return { sessionId, review }
}

export function DeckReviewNote({ review }: { review: CoworkDeckReview | null }) {
  if (review?.task_status !== 'review' || review.state !== 'returned') return null
  return (
    <p className="mx-2 mt-2 break-words whitespace-pre-wrap text-caption text-muted-foreground">
      <strong className="text-foreground">退回意见</strong> · {review.return_reason}
    </p>
  )
}

export function DeckReviewAction({ sessionId, deck, review, disabled, flush, onBlocked, onError }: {
  sessionId: string
  deck: DeckDoc
  review: CoworkDeckReview | null
  disabled: boolean
  flush: (deck: DeckDoc) => Promise<void>
  onBlocked: () => void
  onError: (message: string) => void
}) {
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const openReview = review && (review.deck_revision >= deck.revision || (review.task_status === 'review' && review.state === 'pending'))
  const label = openReview ? '查看验收' : review?.state === 'returned' && review.task_status === 'review' ? '重新提交验收' : '送交验收'

  async function activate() {
    if (busy) return
    if (openReview) {
      void navigate(`/cowork?task=${encodeURIComponent(review.task_id)}`)
      return
    }
    setBusy(true)
    onError('')
    try {
      const [blocker] = deckDeliveryCheck(deck).blockers
      if (blocker) {
        onBlocked()
        onError(`预检未通过：第 ${blocker.slideIndex + 1} 页${blocker.message}`)
        return
      }
      await flush(deck)
      const submitted = await api.submitCoworkDeck(sessionId, deck.id, deck.revision)
      void navigate(`/cowork?task=${encodeURIComponent(submitted.review.task_id)}`)
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error))
    } finally { setBusy(false) }
  }

  return (
    <Button variant="outline" size="xs" title={label} disabled={disabled || busy} onClick={() => void activate()}>
      {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <ClipboardCheck className="size-3.5" aria-hidden />}
      {label}
    </Button>
  )
}
