import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { deckEvidenceApi, type DeckEvidenceItem, type DeckEvidenceSlide, type DeckEvidenceStatus } from '@/api/deckEvidence'
import { evidenceApi, type EvidenceClaim } from '@/api/evidence'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import type { DeckDoc, DeckElement, DeckEvidencePointer, DeckSlide } from '@/types/deck'
import { chartEvidenceKey } from '@/lib/deckComposition'
import { EvidenceSourceDialog, evidenceLocationLabel, type EvidenceSourceTarget } from '../EvidenceSection'

export function useDeckEvidence(sessionId: string | undefined, deck: DeckDoc | null, visible: boolean) {
  const id = deck?.id
  const revision = deck?.revision
  const hasEvidence = useMemo(() => deck?.slides.some((slide) => slide.elements.some((element) => element.evidence?.length)), [deck])
  const [result, setResult] = useState<{ key: string; status: DeckEvidenceStatus }>()
  const request = useRef(0)
  const key = sessionId && id ? sessionId + ':' + id : ''
  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!sessionId || !id || !key || !hasEvidence) return
    const seq = ++request.current
    try {
      const status = await deckEvidenceApi.status(sessionId, id, signal)
      if (!signal?.aborted && seq === request.current) setResult((previous) => {
        if (previous?.key === key && previous.status.revision === status.revision &&
            previous.status.slides.length === status.slides.length &&
            status.slides.every((slide, index) => slide.token === previous.status.slides[index]?.token)) return previous
        return { key, status }
      })
      return status
    } catch (error) {
      if (signal) return
      throw error
    }
  }, [sessionId, id, key, hasEvidence])

  useEffect(() => {
    if (!visible || !hasEvidence) return
    const controller = new AbortController()
    const load = () => { void refresh(controller.signal) }
    load()
    const timer = window.setInterval(load, 3000)
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [refresh, revision, visible, hasEvidence])

  const status = hasEvidence && result?.key === key ? result.status : undefined
  return { status, refresh }
}

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

export function DeckEvidenceControls({ sessionId, deck, slide, element, review, opened, setOpened, noticeElementId, refresh, flush, patchElement, patchGapTarget, onChartVerified }: {
  sessionId: string
  deck: DeckDoc
  slide: DeckSlide
  element: DeckElement | null
  review?: DeckEvidenceSlide
  opened: boolean
  setOpened: (open: boolean) => void
  noticeElementId: string | null
  refresh: () => Promise<DeckEvidenceStatus | undefined>
  flush: (deck: DeckDoc) => Promise<void>
  patchElement: (id: string, patch: Record<string, unknown>) => void
  patchGapTarget: (target: number) => void
  onChartVerified: (chartId: string, chartKey: string) => void
}) {
  const [target, setTarget] = useState<EvidenceSourceTarget | null>(null)
  const [picker, setPicker] = useState<DeckElement | null>(null)
  const [claims, setClaims] = useState<EvidenceClaim[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const active = useRef(true)
  const live = useRef({ deck, slide })
  live.current = { deck, slide }
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const items = review?.items ?? []
  const selectedItems = items.filter(({ elementId }) => elementId === element?.id)
  const scope = noticeElementId ?? selected
  const fields = items.filter(({ elementId }) => !scope || elementId === scope)
  const refreshSource = useCallback(() => { void refresh().catch(() => {}) }, [refresh])

  function openSource(item: DeckEvidenceItem) {
    if (item.ref?.current) setTarget({ claimId: item.claimId, ref: item.ref })
  }

  async function loadPicker() {
    if (element?.type !== 'text') return
    setSelected(element.id)
    setOpened(true)
    setError('')
    setPicker(element)
    setClaims([])
    setBusy(true)
    try { setClaims((await evidenceApi.list(sessionId)).claims) }
    catch (error) { setError(messageOf(error)) }
    finally { setBusy(false) }
  }

  async function attach(pointer: DeckEvidencePointer) {
    if (!picker || busy) return
    const id = picker.id
    setBusy(true)
    setError('')
    try {
      const { binding } = await deckEvidenceApi.bind(sessionId, pointer)
      if (!active.current) return
      const latest = live.current.slide.elements.find((item) => item.id === id)
      if (latest?.type !== 'text') throw new Error('文本对象已被移除')
      const existing = latest.evidence ?? []
      if (existing.some((item) => item.claimId === pointer.claimId && item.referenceId === pointer.referenceId)) {
        throw new Error('文本已经绑定这个出处')
      }
      if (existing.length >= 16) throw new Error('一条结论最多绑定 16 处出处')
      patchElement(id, { evidence: [...existing, binding] })
      setPicker(null)
    } catch (error) { setError(messageOf(error)) }
    finally { setBusy(false) }
  }

  async function confirm() {
    if (!review?.canConfirm || busy) return
    setBusy(true)
    setError('')
    try {
      await flush(deck)
      const current = await refresh()
      const page = current?.slides.find(({ slideId }) => slideId === slide.id)
      if (!page?.canConfirm || current?.revision !== deck.revision || page.token !== review.token) throw new Error('页面或资料已更新，请检查当前差异')
      await deckEvidenceApi.confirm(sessionId, deck.id, page, deck.revision)
      const chart = slide.elements.find((item) => item.type === 'chart' && page.items.some(({ elementId }) => elementId === item.id))
      if (chart?.type === 'chart') onChartVerified(chart.id, chartEvidenceKey(chart))
      await refresh()
      if (active.current) setOpened(false)
    } catch (error) {
      setError(messageOf(error))
      refreshSource()
    } finally { setBusy(false) }
  }

  async function adopt(item: DeckEvidenceItem) {
    const value = item.candidate
    if (!review || value === null || busy) return
    setBusy(true)
    setError('')
    try {
      await flush(deck)
      await deckEvidenceApi.checkValue(sessionId, deck.id, review, deck.revision, item.key)
      if (!active.current) return
      if (live.current.deck !== deck) throw new Error('页面已变化，请重新查看差异')
      if (item.gapTarget) {
        patchGapTarget(value)
        return
      }
      const chart = slide.elements.find((entry) => entry.id === item.elementId)
      if (chart?.type !== 'chart' || chart.series.length !== 1 || !item.point) return
      const series = chart.series[0]!
      const values = series.values.map((current, index) => chart.labels[index] === item.point ? value : current)
      patchElement(chart.id, { series: [{ ...series, values }] })
    } catch (failure) {
      if (active.current) setError(messageOf(failure))
      refreshSource()
    } finally {
      if (active.current) setBusy(false)
    }
  }

  return <>
    <div className="flex shrink-0 flex-wrap items-center gap-1">
      {(items.length > 0 || slide.elements.some((item) => item.evidence?.length)) && <Button variant="ghost" size="xs" onClick={() => {
        if (selectedItems.length === 1 && selectedItems[0]?.ref?.current && !selectedItems[0].point && !review?.pending) {
          openSource(selectedItems[0])
          return
        }
        setSelected(selectedItems.length ? element?.id ?? null : null)
        setOpened(true)
      }}>查看原文</Button>}
      {element?.type === 'text' && <Button variant="ghost" size="xs" onClick={() => void loadPicker()}>绑定证据</Button>}
      {!!review?.pending && <Button variant="outline" size="xs" onClick={() => { setSelected(null); setOpened(true) }}>本页待重查</Button>}
    </div>
    <Dialog open={opened && !target} onOpenChange={(open) => { if (!open && !target) { setOpened(false); setPicker(null); setError('') } }}>
      <DialogContent className="flex max-h-[80vh] flex-col sm:max-w-[min(94vw,720px)]">
        <DialogTitle className="pr-8">{picker ? '绑定本会话证据' : '本页证据'}</DialogTitle>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="min-h-0 space-y-2 overflow-auto">
          {picker ? (
            busy && !claims.length ? <p className="text-caption">正在加载证据…</p>
              : claims.length ? claims.map((claim) => <div key={claim.id} className="space-y-1 border-b pb-2">
                <p className="break-words text-sm">{claim.text}</p>
                {claim.references.filter((ref) => ref.current).map((ref) => <div key={ref.id}>
                  <Button size="xs" variant="ghost" disabled={busy} onClick={() => void attach({ claimId: claim.id, referenceId: ref.id })}>
                    {ref.path} · {evidenceLocationLabel(ref.current!.locator)}
                  </Button>
                  <p className="line-clamp-2 whitespace-pre-wrap break-words text-caption text-muted-foreground">{ref.current!.excerpt}</p>
                </div>)}
              </div>) : <p className="text-caption text-muted-foreground">本会话暂无可绑定的证据。</p>
          ) : <>
            {scope && <Button size="xs" variant="ghost" onClick={() => { setSelected(null); setOpened(true) }}>查看本页全部证据</Button>}
            {!fields.length && <p className="text-caption text-muted-foreground">正在同步证据…</p>}
            {fields.map((item) => <div key={item.key} className="space-y-1.5 rounded border p-2" data-deck-evidence-item={item.point ?? 'statement'}>
              <p className="break-words text-sm">{item.elementLabel}{item.point && ` · ${item.point}`}</p>
              {item.ref?.current && <Button variant="link" size="xs" onClick={() => openSource(item)}>
                {item.ref.path} · {evidenceLocationLabel(item.ref.current.locator)}
              </Button>}
              {item.reason && <p className="text-caption text-muted-foreground">
                {item.reason === 'ambiguous' ? '存在多处匹配' : item.ref?.current ? '原文已变更' : '来源无法定位'}
              </p>}
              {(item.reason || item.chartMismatch) && <div className="grid gap-2 sm:grid-cols-2">
                <div className="min-w-0"><p className="text-micro text-muted-foreground">上次采用的原文</p>
                  <pre className="whitespace-pre-wrap break-words text-caption">{item.previousExcerpt}</pre></div>
                <div className="min-w-0"><p className="text-micro text-muted-foreground">当前原文</p>
                  <pre className="whitespace-pre-wrap break-words text-caption">{item.ref?.current?.excerpt ?? '无法定位'}</pre></div>
              </div>}
              {item.chartMismatch && <div className="flex flex-wrap items-center gap-2">
                {item.chartValue !== null && <span className="text-caption">{item.gapTarget ? '当前门槛' : '图表当前值'} {item.chartValue}</span>}
                {item.candidate !== null ? <Button variant="outline" size="xs" disabled={busy} onClick={() => void adopt(item)}>采用当前值 {item.candidate}</Button>
                  : <span className="text-caption text-muted-foreground">请核对图表的标签、指标和单位</span>}
              </div>}
            </div>)}
          </>}
        </div>
        {!picker && review?.pending && <Button variant="outline" size="sm" className="self-end" disabled={busy || !review.canConfirm}
          onClick={() => void confirm()}>确认本页已重查</Button>}
      </DialogContent>
    </Dialog>
    <EvidenceSourceDialog sessionId={sessionId} target={target} close={() => setTarget(null)} refresh={refreshSource} />
  </>
}
