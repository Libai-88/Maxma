import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, FileCheck2, Loader2, X } from 'lucide-react'
import { evidenceApi, type EvidenceClaim, type EvidenceLocation, type EvidenceNotice, type EvidencePreviewReference, type OriginalSource } from '@/api/evidence'
import { deckEvidenceApi } from '@/api/deckEvidence'
import { loadActiveDeckId } from '@/lib/deckStorage'
import { useWorkbenchStore } from '@/stores/workbench'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

const PdfPreview = lazy(() => import('./PdfPreview').then((module) => ({ default: module.PdfPreview })))

const reasonLabel = { changed: '原文已变更', ambiguous: '存在多处匹配', unavailable: '来源无法读取' }
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)
const pending = (claim: EvidenceClaim) => claim.references.some((ref) => ref.reason)

export function evidenceLocationLabel(location: EvidenceLocation) {
  if (location.kind === 'pdf') return `第 ${location.page} 页`
  if (location.kind === 'xlsx') return `${location.sheet}!${location.range}`
  if (location.kind === 'docx') return location.start === location.end ? `第 ${location.start} 段` : `第 ${location.start}–${location.end} 段`
  return location.start === location.end ? `第 ${location.start} 行` : `第 ${location.start}–${location.end} 行`
}

export type EvidenceSourceTarget = { claimId: string; ref: EvidencePreviewReference }

function SourcePreview({ sessionId, target, refresh }: { sessionId: string; target: EvidenceSourceTarget; refresh: () => void }) {
  const [source, setSource] = useState<OriginalSource>()
  const [error, setError] = useState('')
  const passage = target.ref.current
  const location = passage?.locator

  useEffect(() => {
    const controller = new AbortController()
    if (target.ref.current) {
      void evidenceApi.source(sessionId, target.claimId, target.ref, controller.signal).then(setSource).catch((error) => {
        if (controller.signal.aborted) return
        setError(messageOf(error))
        if (error?.status === 409) refresh()
      })
    }
    return () => controller.abort()
  }, [refresh, sessionId, target])

  if (error) return <p role="alert" className="text-destructive">{error}</p>
  if (!location) return <p>当前来源无法定位。原始摘录保留在结论下方。</p>
  if (!source) return <p className="flex items-center gap-2"><Loader2 className="size-4 animate-spin" />正在打开原文…</p>
  if (source.kind === 'pdf' && location.kind === 'pdf') return (
    <Suspense fallback={<p>正在加载 PDF…</p>}>
      <PdfPreview blob={source.blob} name={target.ref.path} focus={{ page: location.page, quote: passage.excerpt }} />
    </Suspense>
  )
  if ((source.kind === 'text' || source.kind === 'docx') && (location.kind === 'text' || location.kind === 'docx')) return (
    <div className="min-h-0 overflow-auto rounded border font-mono text-sm" aria-label={location.kind === 'docx' ? '原文段落' : '原文行'}>
      {source.lines.map((line, index) => {
        const number = source.first + index
        const highlighted = number >= location.start && number <= location.end
        return <div key={number} className={cn('flex gap-4 px-3 py-1', highlighted && 'bg-primary/15')} data-evidence-highlight={highlighted || undefined}>
          <span className="w-12 shrink-0 text-right text-muted-foreground">{number}</span><span className="whitespace-pre-wrap break-words">{line}</span>
        </div>
      })}
    </div>
  )
  if (source.kind === 'xlsx' && location.kind === 'xlsx') return (
    <div className="min-h-0 overflow-auto rounded border" aria-label={location.sheet}>
      <table className="w-full border-collapse text-sm">
        <thead><tr className="bg-muted/50"><th scope="col" className="px-3 py-1">行</th>
          {source.columns.map((column) => <th scope="col" key={column} className="border-l px-3 py-1">{column}</th>)}
        </tr></thead>
        <tbody>{source.rows.map(({ row, cells }) => <tr key={row} className="border-t">
          <th scope="row" className="px-3 py-1 font-normal text-muted-foreground">{row}</th>
          {cells.map((cell, index) => {
            const { top, bottom, left, right } = source.bounds
            const highlighted = row >= top && row <= bottom && index >= left && index <= right
            return <td key={source.columns[index]} data-cell={source.columns[index] + row} data-evidence-highlight={highlighted || undefined}
              className={cn('whitespace-pre-wrap border-l px-3 py-1', highlighted && 'bg-primary/15 font-medium')}>{cell}</td>
          })}
        </tr>)}</tbody>
      </table>
    </div>
  )
  return <p role="alert">来源格式与引用不匹配。</p>
}

export function EvidenceSourceDialog({ sessionId, target, close, refresh }: {
  sessionId: string
  target: EvidenceSourceTarget | null
  close: () => void
  refresh: () => void
}) {
  return <Dialog open={!!target} onOpenChange={(open) => { if (!open) close() }}>
    <DialogContent className="flex h-[min(85vh,800px)] max-w-[min(96vw,960px)] flex-col sm:max-w-[min(96vw,960px)]">
      <DialogTitle className="shrink-0 break-all pr-8 text-sm">{target?.ref.path}{target?.ref.current && ` · ${evidenceLocationLabel(target.ref.current.locator)}`}</DialogTitle>
      {target && <SourcePreview key={target.ref.id + target.ref.version} sessionId={sessionId} target={target} refresh={refresh} />}
    </DialogContent>
  </Dialog>
}

export function EvidenceSection({ sessionId, active, children }: { sessionId: string; active: boolean; children: React.ReactNode }) {
  const [claims, setClaims] = useState<EvidenceClaim[]>([])
  const [notices, setNotices] = useState<EvidenceNotice[]>([])
  const [deckReview, setDeckReview] = useState<{ deckId: string; noticeKeys: string[] } | null>(null)
  const [openingDeck, setOpeningDeck] = useState(false)
  const [deckError, setDeckError] = useState('')
  const deckRequest = useRef<AbortController | null>(null)
  const [visible, setVisible] = useState(false)
  const [filter, setFilter] = useState<'all-pending' | EvidenceNotice | null>(null)
  const [target, setTarget] = useState<EvidenceSourceTarget | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState('')
  const requestId = useRef(0)
  const load = useCallback(async (force = false) => {
    const id = ++requestId.current
    try {
      const data = await evidenceApi.list(sessionId, force, true)
      if (id !== requestId.current) return
      setClaims(data.claims)
      setNotices(data.notices)
      setDeckReview(data.deckReview)
      setError('')
    } catch (error) {
      if (id === requestId.current) setError(messageOf(error))
    } finally {
      if (id === requestId.current) setLoading(false)
    }
  }, [sessionId])
  const refresh = useCallback(() => { void load(true) }, [load])
  useEffect(() => {
    if (!active) return
    setOpeningDeck(false)
    refresh()
    const timer = window.setInterval(() => { void load() }, 4000)
    return () => {
      window.clearInterval(timer)
      deckRequest.current?.abort()
      deckRequest.current = null
    }
  }, [active, load, refresh])

  const review = claims.filter(pending)
  const matchingClaims = (notice: EvidenceNotice) => review.filter((claim) => notice.claimIds.includes(claim.id)
    && claim.references.some((ref) => ref.reason && ref.noticeVersion === notice.version && ref.path === notice.path && ref.rootId === notice.rootId))
  const shown = filter === 'all-pending' ? review : filter ? matchingClaims(filter) : claims
  const liveNotices = notices.map((notice) => ({ ...notice, claimIds: matchingClaims(notice).map(({ id }) => id) }))
    .filter(({ claimIds }) => claimIds.length > 0)
  const activeDeckId = active ? loadActiveDeckId(sessionId) : null
  const linkedDeck = deckReview && (!activeDeckId || deckReview.deckId === activeDeckId) ? deckReview : null

  async function openAffectedPage(notice: EvidenceNotice) {
    if (!linkedDeck || deckRequest.current) return
    const controller = new AbortController()
    deckRequest.current = controller
    const { deckId } = linkedDeck
    setOpeningDeck(true)
    setDeckError('')
    try {
      const status = await deckEvidenceApi.status(sessionId, deckId, controller.signal)
      if (controller.signal.aborted) return
      const page = status.slides.find(({ items }) => items.some((item) => item.noticeKey === notice.key))
      const items = page?.items.filter((item) => item.noticeKey === notice.key) ?? []
      const item = items.find((entry) => entry.chartMismatch) ?? items[0]
      const currentDeckId = loadActiveDeckId(sessionId)
      if (!page || !item || (currentDeckId && currentDeckId !== deckId)) {
        throw new Error('演示或受影响页已变化，请重新查看资料提醒。')
      }
      useWorkbenchStore.setState({ deckEvidenceTarget: { sessionId, deckId, slideId: page.slideId, itemKey: item.key, noticeKey: notice.key } })
      useWorkbenchStore.getState().setTab('deck', sessionId)
    } catch (failure) {
      if (controller.signal.aborted) return
      setDeckError(messageOf(failure))
      refresh()
    } finally {
      if (deckRequest.current === controller) {
        deckRequest.current = null
        setOpeningDeck(false)
      }
    }
  }

  async function confirm(claim: EvidenceClaim) {
    setSaving(claim.id)
    try {
      await evidenceApi.confirm(sessionId, claim)
      await load()
    } catch (error) {
      await load()
      setError(messageOf(error))
    } finally {
      setSaving('')
    }
  }

  async function dismiss(key: string) {
    try {
      await evidenceApi.dismiss(sessionId, key)
      await load()
    } catch (error) {
      setError(messageOf(error))
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex shrink-0 items-center justify-between border-b pb-2">
        <Button variant="ghost" size="sm" onClick={() => { setVisible(!visible); setFilter(null) }}>
          {visible ? <ArrowLeft className="size-4" /> : <FileCheck2 className="size-4" />}
          {visible ? '返回资料' : '证据核验'}
        </Button>
        {review.length > 0 && <Button variant="outline" size="sm" onClick={() => {
          setFilter('all-pending')
          setVisible(true)
        }}>待重查 {review.length}</Button>}
      </div>
      {liveNotices.map((notice) => <div key={notice.key} role="status" className="flex shrink-0 items-center gap-1 rounded border bg-muted/30">
        <Button variant="ghost" size="sm" className="min-w-0 flex-1 justify-start" onClick={() => { setFilter(notice); setVisible(true) }}>
          <span className="truncate">{notice.path} 已更新 · {notice.claimIds.length} 条结论待重查</span>
        </Button>
        {linkedDeck?.noticeKeys.includes(notice.key) && <Button variant="ghost" size="sm" disabled={openingDeck}
          onClick={() => void openAffectedPage(notice)}>查看受影响页</Button>}
        <Button variant="ghost" size="icon-xs" aria-label={`关闭 ${notice.path} 的重查提醒`} onClick={() => void dismiss(notice.key)}><X className="size-3" /></Button>
      </div>)}
      {deckError && <p role="alert" className="px-2 py-1 text-caption text-destructive">{deckError}</p>}
      <div className={cn('min-h-0 flex-1', visible ? 'hidden' : 'flex flex-col')}>{children}</div>
      {visible && <div className="min-h-0 flex-1 overflow-auto">
        {filter && <Button variant="ghost" size="sm" onClick={() => setFilter(null)}>查看全部结论</Button>}
        {error && <p role="alert" className="px-2 py-1 text-caption text-destructive">{error}</p>}
        {shown.length === 0 && <p className="p-3 text-caption text-muted-foreground">
          {loading ? '正在加载结论…' : filter ? '眼下没有需要再核对的结论。' : '这里还没有结论。可以请 Pi 先读读资料，写下结论和出处。'}
        </p>}
        {shown.map((claim) => {
          const status = pending(claim) ? '待重查' : claim.confirmed ? '已核对' : claim.references.length ? '待核对' : '缺少可定位证据'
          return <article key={claim.id} className="space-y-2 border-b px-2 py-3" data-evidence-claim={claim.id}>
            <div className="flex items-start gap-2">
              <p className="flex-1 whitespace-pre-wrap break-words text-sm">{claim.text}</p>
              <span className="shrink-0 text-caption text-muted-foreground">{status}</span>
            </div>
            {claim.references.map((ref) => <div key={ref.id} className="space-y-1 rounded border p-2">
              {ref.current ? <button type="button" className="break-all text-left text-caption text-primary underline underline-offset-2"
                onClick={() => setTarget({ claimId: claim.id, ref })}>{ref.path} · {evidenceLocationLabel(ref.current.locator)}</button>
                : <p className="break-all text-caption">{ref.path}</p>}
              {ref.reason && <p className="text-caption text-muted-foreground">
                {reasonLabel[ref.reason]}{!ref.current && ref.reason === 'changed' ? '，无法重新定位摘录' : ''}
              </p>}
              {ref.reason && <div className="grid gap-2 sm:grid-cols-2">
                <div className="min-w-0"><p className="text-micro text-muted-foreground">上次保存的原文</p>
                  <pre className="whitespace-pre-wrap break-words text-caption">{ref.baseline.excerpt}</pre></div>
                <div className="min-w-0"><p className="text-micro text-muted-foreground">当前原文</p>
                  <pre className="whitespace-pre-wrap break-words text-caption">{ref.current?.excerpt ?? '无法定位'}</pre></div>
              </div>}
            </div>)}
            {status !== '已核对' && claim.references.length > 0 && claim.references.every((ref) => ref.current) &&
              <Button variant="outline" size="sm" disabled={!!saving} onClick={() => void confirm(claim)}>确认已核对</Button>}
          </article>
        })}
      </div>}
      <EvidenceSourceDialog sessionId={sessionId} target={active ? target : null} close={() => setTarget(null)} refresh={refresh} />
    </div>
  )
}
