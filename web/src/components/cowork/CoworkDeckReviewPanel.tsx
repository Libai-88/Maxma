import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { useSessionStore } from '@/stores/session'
import { useSessionTabs } from '@/stores/sessionTabs'
import { useWorkbenchStore } from '@/stores/workbench'
import { loadActiveDeckId } from '@/lib/deckStorage'
import type { CoworkDeckReview } from '@/types/cowork'

export function CoworkDeckReviewPanel({ review, onPreview, onReturn }: {
  review: CoworkDeckReview
  onPreview: () => void
  onReturn: () => Promise<void>
}) {
  const navigate = useNavigate()
  const [target, setTarget] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = review.task_status === 'review' && review.state === 'pending'

  async function openSource() {
    setError('')
    setBusy(true)
    try {
      const id = review.source_session_id
      const { document } = await api.getDocument('deck', id)
      if (document.payload.id !== review.deck_id) throw new Error('原会话中的演示已更换，仍可预览送审版本')
      const activeDeck = loadActiveDeckId(id)
      if (activeDeck && activeDeck !== review.deck_id) throw new Error('原会话正在编辑另一份演示，请先在工作台切回送审文稿')
      const store = useSessionStore.getState()
      if (!store.sessions.some((session) => session.session_id === id)) await api.resumeSession(id)
      await store.switchSession(id)
      if (useSessionStore.getState().sessionId !== id) throw new Error('无法恢复原会话')
      useSessionTabs.getState().open(id)
      useWorkbenchStore.getState().open()
      useWorkbenchStore.getState().setTab('deck', id)
      void navigate('/')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally { setBusy(false) }
  }

  async function returnForChanges() {
    if (!target || !reason.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      await api.returnCoworkDeck(review.task_id, target, reason.trim())
      setTarget(null)
      await onReturn()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally { setBusy(false) }
  }

  return (
    <section aria-label="演示验收" className="space-y-2 border-y border-[var(--nd-rule)] py-3">
      <p className="text-ui text-foreground">
        演示修订 {review.deck_revision} · 产物 v{review.artifact_version}
        {review.task_status === 'review' && review.state === 'returned' && ' · 待修改'}
      </p>
      {review.return_reason && <p className="whitespace-pre-wrap break-words text-caption text-muted-foreground">{review.return_reason}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={onPreview}>预览送审版本</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void openSource()}>返回原演示</Button>
        {pending && <Button size="sm" variant="ghost" disabled={busy} onClick={() => {
          setReason('')
          setError('')
          setTarget(review.artifact_id)
        }}>退回修改</Button>}
      </div>
      {error && !target && <p role="alert" className="text-caption text-destructive">{error}</p>}
      <Dialog open={target !== null} onOpenChange={(open) => { if (!open && !busy) setTarget(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>退回演示</DialogTitle>
            <DialogDescription>修改意见会随送审版本保留，并在原演示中显示。</DialogDescription>
          </DialogHeader>
          <Textarea aria-label="修改意见" placeholder="填写需要调整的内容" value={reason} maxLength={2000}
            disabled={busy} onChange={(event) => setReason(event.target.value)} />
          {error && <p role="alert" className="text-caption text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={() => setTarget(null)}>取消</Button>
            <Button disabled={busy || !reason.trim()} onClick={() => void returnForChanges()}>确认退回</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
