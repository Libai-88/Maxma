import { useEffect, useRef, useState } from 'react'
import { api } from '@/api'
import { applyDeckReflow, STALE_DECK_REFLOW } from '@/lib/deckReflow'
import type { DeckReflowScope } from '@/lib/deckReflow'
import { getModelSelection } from '@/lib/modelSelection'
import type { DeckDoc, DeckSlide } from '@/types/deck'

type Proposal = { base: DeckDoc; scope: DeckReflowScope; edits: ReturnType<typeof applyDeckReflow>['edits']; slide: DeckSlide }
type Phase = 'select' | 'generate' | 'preview' | 'apply'

export function useDeckReflow(
  sessionId: string | undefined,
  deck: DeckDoc | null,
  slide: DeckSlide | null,
  visible: boolean,
  flush: (deck: DeckDoc) => Promise<void>,
  commit: (base: DeckDoc, next: DeckDoc) => Promise<boolean>,
  onApplied: () => void,
) {
  const [active, setActive] = useState(false)
  const [phase, setPhase] = useState<Phase>('select')
  const [selected, setSelected] = useState<string[]>([])
  const [instruction, setInstruction] = useState('')
  const [proposal, setProposal] = useState<Proposal | null>(null)
  const [showProposed, setShowProposed] = useState(true)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)
  const latest = useRef({ deck, slide })
  latest.current = { deck, slide }

  function reset() {
    request.current?.abort()
    request.current = null
    setActive(false)
    setPhase('select')
    setSelected([])
    setInstruction('')
    setProposal(null)
    setError('')
  }

  useEffect(() => {
    reset()
    return () => request.current?.abort()
  }, [sessionId, deck?.id, slide?.id, visible])

  function toggle(initial?: string | null) {
    if (phase === 'apply') return
    if (active) { reset(); return }
    setSelected(initial ? [initial] : [])
    setActive(true)
  }

  function changeSelection(ids: string[]) {
    setSelected(ids)
    setError('')
  }

  async function generate() {
    if (!sessionId || !deck || !slide || !instruction.trim() || !selected.length || request.current || phase !== 'select') return
    const scope = { deckId: deck.id, slideId: slide.id, revision: deck.revision, elementIds: selected }
    const controller = new AbortController()
    request.current = controller
    setError('')
    setPhase('generate')
    try {
      const model = getModelSelection()
      await flush(deck)
      if (controller.signal.aborted) return
      const { edits } = await api.proposeDeckReflow(sessionId, scope, instruction.trim(), model, controller.signal)
      if (controller.signal.aborted) return
      const current = latest.current
      if (current.deck !== deck || current.slide?.id !== slide.id) throw new Error(STALE_DECK_REFLOW)
      const result = applyDeckReflow(current.deck, scope, edits)
      setProposal({ base: deck, scope, slide: result.slide, edits: result.edits })
      setShowProposed(true)
      setPhase('preview')
    } catch (error) {
      if (controller.signal.aborted) return
      setError(error instanceof Error ? error.message : '生成排版失败，请重试。')
      setPhase('select')
    } finally {
      if (request.current === controller) request.current = null
    }
  }

  function discard() {
    setProposal(null)
    setPhase('select')
    setError('')
  }

  const stale = Boolean(proposal && (proposal.base !== deck || proposal.scope.slideId !== slide?.id))

  async function apply() {
    if (!deck || !proposal || phase !== 'preview' || stale) return
    setError('')
    setPhase('apply')
    try {
      const result = applyDeckReflow(deck, proposal.scope, proposal.edits)
      if (!await commit(deck, result.deck)) throw new Error(STALE_DECK_REFLOW)
      reset()
      onApplied()
    } catch (error) {
      discard()
      setError((error as { status?: number }).status === 409 ? STALE_DECK_REFLOW : error instanceof Error ? error.message : '无法应用排版，请重试。')
    }
  }

  return {
    active, toggle, phase, instruction, setInstruction, selected, changeSelection, error, stale,
    generate, apply, discard, showProposed, setShowProposed,
    proposedSlide: !stale && showProposed ? proposal?.slide : undefined,
  }
}
