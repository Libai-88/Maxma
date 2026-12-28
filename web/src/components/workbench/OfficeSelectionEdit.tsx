import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, FileText, Loader2, PencilLine, Table2 } from 'lucide-react'
import { request } from '@/api'
import { evidenceApi } from '@/api/evidence'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { getModelSelection } from '@/lib/modelSelection'
import { EvidenceSourceDialog, evidenceLocationLabel, type EvidenceSourceTarget } from './EvidenceSection'
import type { OfficeSelection } from './OfficePreview'

interface Proposal {
  token: string
  before: string
  after: string | number
  location: string
  impact: { count: number; affected: string[] } | null
  rounds: number
}

const noRefresh = () => {}

function changedText(before: string, after: string) {
  const original = Array.from(before)
  const revised = Array.from(after)
  let start = 0
  while (start < original.length && start < revised.length && original[start] === revised[start]) start++
  let suffix = 0
  while (suffix < original.length - start && suffix < revised.length - start && original.at(-suffix - 1) === revised.at(-suffix - 1)) suffix++
  const parts = (value: string[]) => [value.slice(0, start).join(''), value.slice(start, value.length - suffix).join(''), value.slice(value.length - suffix).join('')]
  return [parts(original), parts(revised)]
}

export function OfficeSelectionEdit({ sessionId, rootId, path, version, selection, word, close, saved }: {
  sessionId: string; rootId: string; path: string; version: string; selection: OfficeSelection; word: boolean
  close: () => void; saved: (undoToken?: string) => void
}) {
  const [instruction, setInstruction] = useState('')
  const [busy, setBusy] = useState<'generate' | 'apply' | null>(null)
  const [error, setError] = useState('')
  const [proposal, setProposal] = useState<Proposal | null>(null)
  const [sources, setSources] = useState<EvidenceSourceTarget[]>([])
  const [sourceId, setSourceId] = useState('')
  const [reading, setReading] = useState<EvidenceSourceTarget | null>(null)
  const controller = useRef<AbortController | null>(null)
  const instructionRef = useRef<HTMLTextAreaElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const source = sources.find((entry) => `${entry.claimId}/${entry.ref.id}` === sourceId)
  const location = proposal?.location ?? (selection.sheet && selection.cell ? `${selection.sheet}!${selection.cell}` : '')
  const change = proposal && changedText(proposal.before, String(proposal.after))
  const Icon = word ? PencilLine : Table2

  useEffect(() => {
    if (proposal) titleRef.current?.focus({ preventScroll: true })
    else if (!busy) instructionRef.current?.focus({ preventScroll: true })
  }, [proposal, busy])

  useEffect(() => {
    let active = true
    void evidenceApi.list(sessionId).then(({ claims }) => {
      if (active) setSources(claims.flatMap((claim) => claim.references
        .filter((ref) => !ref.reason && ref.current?.locator.kind === 'pdf')
        .map((ref) => ({ claimId: claim.id, ref }))))
    }).catch(() => { if (active) setError('无法加载本会话的 PDF 证据。') })
    return () => { active = false; controller.current?.abort() }
  }, [sessionId])

  function stopGenerating() {
    controller.current?.abort()
    controller.current = null
    setBusy(null)
  }

  async function generate() {
    if (busy || controller.current || !instruction.trim()) return
    setBusy('generate'); setError(''); setProposal(null)
    const requestController = new AbortController()
    controller.current = requestController
    try {
      const { providerId, modelName } = getModelSelection()
      const next = await request<Proposal>(`/sessions/${encodeURIComponent(sessionId)}/office-selection/propose`, {
        method: 'POST', signal: requestController.signal,
        body: JSON.stringify({ rootId, path, version, target: selection, instruction, provider: providerId, model: modelName,
          claimId: source?.claimId, referenceId: source?.ref.id }),
      })
      if (controller.current === requestController) setProposal(next)
    } catch (error) {
      if (!requestController.signal.aborted) setError((error as Error).message)
    } finally {
      if (controller.current === requestController) {
        controller.current = null
        setBusy(null)
      }
    }
  }

  async function apply() {
    if (!proposal || busy) return
    setBusy('apply'); setError('')
    try {
      const result = await request<{ undoToken?: string }>(`/sessions/${encodeURIComponent(sessionId)}/office-selection/apply`, {
        method: 'POST', body: JSON.stringify({ token: proposal.token }),
      })
      saved(result.undoToken)
    } catch (error) {
      setError((error as Error).message)
    } finally { setBusy(null) }
  }

  return <section aria-label="Pi 局部改稿" className="@container/office shrink-0 space-y-2.5 rounded-lg border border-border bg-[var(--nd-paper-raised)] p-2.5 text-caption"
    onKeyDown={(event) => {
      if (reading || event.key !== 'Escape' || busy === 'apply') return
      event.preventDefault()
      event.stopPropagation()
      if (busy === 'generate') stopGenerating()
      else if (proposal) setProposal(null)
      else close()
    }}>
    <header className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <h3 ref={titleRef} tabIndex={-1} className="flex min-w-0 items-center gap-1.5 font-medium text-foreground outline-none">
        <Icon className="size-3.5 shrink-0 text-link" aria-hidden />
        <span>{proposal ? '改稿预览' : word ? '段落改稿' : '单元格改稿'}</span>
        {location && <span className="truncate font-normal text-muted-foreground" title={location}>{location}</span>}
      </h3>
      {proposal && <span className="shrink-0 text-micro text-muted-foreground" title={`Pi ${proposal.rounds} 次请求`}>待确认</span>}
    </header>
    {!proposal ? <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void generate() }}>
      <blockquote className="max-h-16 overflow-auto rounded-sm border-l-2 border-link/40 bg-muted/25 px-2 py-1.5 whitespace-pre-wrap [overflow-wrap:anywhere] text-muted-foreground">{selection.text}</blockquote>
      <Textarea ref={instructionRef} aria-label="Office 改稿要求" placeholder={word ? '例如：压缩成一句话，保留数字和结论' : '例如：把确认订单数改为 94'} value={instruction}
        className="min-h-16 resize-y" maxLength={1000} readOnly={busy === 'generate'} onChange={(event) => setInstruction(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
            event.preventDefault()
            void generate()
          }
        }} />
      {sources.length > 0 && <div className="flex flex-wrap items-center gap-1">
        <select value={sourceId} aria-label="选用 PDF 原文" className="min-w-0 max-w-full flex-1 truncate rounded-md border border-border bg-background px-2 py-1" disabled={Boolean(busy)}
          onChange={(event) => setSourceId(event.target.value)}>
          <option value="">选用 PDF 原文</option>
          {sources.map(({ claimId, ref }) => <option key={`${claimId}/${ref.id}`} value={`${claimId}/${ref.id}`}>
            {ref.path} · {ref.current && evidenceLocationLabel(ref.current.locator)} · {ref.current?.excerpt.slice(0, 45)}
          </option>)}
        </select>
        {source && <Button type="button" size="xs" variant="ghost" onClick={() => setReading(source)}>查看 PDF 原文</Button>}
      </div>}
      <div className="flex flex-wrap items-center justify-end gap-1">
        <Button type="button" size="xs" variant="ghost" onClick={busy === 'generate' ? stopGenerating : close}>
          {busy === 'generate' ? '停止生成' : '取消改稿'}
        </Button>
        <Button type="submit" size="xs" disabled={Boolean(busy) || !instruction.trim()} title="Ctrl / ⌘ + Enter">
          {busy === 'generate' ? <><Loader2 className="size-3 animate-spin" aria-hidden />Pi 改稿中…</> : '生成改稿预览'}
        </Button>
      </div>
    </form> : <>
      <div className="grid max-h-40 gap-1.5 overflow-auto scrollbar-thin @min-[36rem]/office:grid-cols-2">
        {change?.map(([prefix, middle, suffix], index) => <div key={index} className="min-w-0 rounded-md border border-border/70 bg-background/60 px-2 py-1.5">
          <p className="mb-0.5 text-micro text-muted-foreground">{index === 0 ? (word ? '原文' : '原值') : (word ? '改稿' : '新值')}</p>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere] leading-relaxed text-foreground">
            {prefix}{middle && <mark className={index === 0 ? 'rounded-sm bg-destructive/10 text-inherit' : 'rounded-sm bg-link/15 text-inherit'}>{middle}</mark>}{suffix}
          </p>
        </div>)}
      </div>
      {proposal.impact && <div>
        <p className="max-h-14 overflow-auto text-muted-foreground [overflow-wrap:anywhere]" title="仅统计可定位的 A1 单元格或范围引用">
          识别到 A1 单元格或范围引用公式 {proposal.impact.count} 处{proposal.impact.affected.length ? ` · ${proposal.impact.affected.join('、')}` : ''}
          {proposal.impact.count > 0 && ' · 由表格应用重算'}
        </p>
      </div>}
      <div className="flex flex-wrap items-center justify-between gap-1 border-t border-border/70 pt-2">
        {source && <Button type="button" size="xs" variant="ghost" className="min-w-0 max-w-full justify-start px-1" aria-label="查看 PDF 原文" onClick={() => setReading(source)}>
          <FileText className="size-3 shrink-0 text-link" aria-hidden />
          <span className="truncate">{source.ref.path} · {source.ref.current && evidenceLocationLabel(source.ref.current.locator)}</span>
          <ArrowUpRight className="size-3 shrink-0" aria-hidden />
        </Button>}
        <div className="ml-auto flex flex-wrap justify-end gap-1">
          <Button size="xs" variant="ghost" disabled={Boolean(busy)} onClick={() => setProposal(null)}>返回修改要求</Button>
          <Button size="xs" disabled={Boolean(busy)} onClick={() => void apply()}>
            {busy ? <><Loader2 className="size-3 animate-spin" aria-hidden />写入中…</> : '确认写入'}
          </Button>
        </div>
      </div>
    </>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <EvidenceSourceDialog sessionId={sessionId} target={reading} close={() => setReading(null)} refresh={noRefresh} />
  </section>
}
