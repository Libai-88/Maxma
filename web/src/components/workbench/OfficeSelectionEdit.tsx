import { useEffect, useRef, useState } from 'react'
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

export function OfficeSelectionEdit({ sessionId, rootId, path, version, selection, word, close, saved }: {
  sessionId: string; rootId: string; path: string; version: string; selection: OfficeSelection; word: boolean
  close: () => void; saved: () => void
}) {
  const [instruction, setInstruction] = useState('')
  const [busy, setBusy] = useState<'generate' | 'apply' | null>(null)
  const [error, setError] = useState('')
  const [proposal, setProposal] = useState<Proposal | null>(null)
  const [sources, setSources] = useState<EvidenceSourceTarget[]>([])
  const [sourceId, setSourceId] = useState('')
  const [reading, setReading] = useState<EvidenceSourceTarget | null>(null)
  const controller = useRef<AbortController | null>(null)
  const source = sources.find((entry) => `${entry.claimId}/${entry.ref.id}` === sourceId)

  useEffect(() => {
    let active = true
    void evidenceApi.list(sessionId).then(({ claims }) => {
      if (active) setSources(claims.flatMap((claim) => claim.references
        .filter((ref) => !ref.reason && ref.current?.locator.kind === 'pdf')
        .map((ref) => ({ claimId: claim.id, ref }))))
    }).catch(() => { if (active) setError('无法加载本会话的 PDF 证据。') })
    return () => { active = false; controller.current?.abort() }
  }, [sessionId, word])

  async function generate() {
    if (busy || !instruction.trim()) return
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
      setProposal(next)
    } catch (error) {
      if (!requestController.signal.aborted) setError((error as Error).message)
    } finally { setBusy(null) }
  }

  async function apply() {
    if (!proposal || busy) return
    setBusy('apply'); setError('')
    try {
      await request(`/sessions/${encodeURIComponent(sessionId)}/office-selection/apply`, {
        method: 'POST', body: JSON.stringify({ token: proposal.token }),
      })
      saved()
    } catch (error) {
      setProposal(null)
      setError((error as Error).message)
    } finally { setBusy(null) }
  }

  return <div className="shrink-0 space-y-2 rounded-md border border-border p-2 text-caption">
    {!proposal ? <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void generate() }}>
      <p className="max-h-20 overflow-auto whitespace-pre-wrap text-muted-foreground">{selection.text}</p>
      <Textarea aria-label="Office 改稿要求" placeholder={word ? '说明如何修改所选段落' : '说明如何修改所选单元格'} value={instruction}
        maxLength={1000} disabled={Boolean(busy)} onChange={(event) => setInstruction(event.target.value)} />
      {sources.length > 0 && <div className="flex flex-wrap items-center gap-1">
        <select value={sourceId} aria-label="选用 PDF 原文" className="max-w-full rounded border border-border bg-background px-2 py-1" disabled={Boolean(busy)}
          onChange={(event) => setSourceId(event.target.value)}>
          <option value="">选用 PDF 原文</option>
          {sources.map(({ claimId, ref }) => <option key={`${claimId}/${ref.id}`} value={`${claimId}/${ref.id}`}>
            {ref.path} · {ref.current && evidenceLocationLabel(ref.current.locator)} · {ref.current?.excerpt.slice(0, 45)}
          </option>)}
        </select>
        {source && <Button type="button" size="xs" variant="ghost" onClick={() => setReading(source)}>查看 PDF 原文</Button>}
      </div>}
      <div className="flex justify-end gap-1">
        <Button type="button" size="xs" variant="ghost" onClick={close}>取消改稿</Button>
        <Button type="submit" size="xs" disabled={Boolean(busy) || !instruction.trim()}>{busy ? 'Pi 改稿中…' : '生成改稿预览'}</Button>
      </div>
    </form> : <>
      <p>{proposal.location} · Pi {proposal.rounds} 次请求</p>
      <div className="grid max-h-48 gap-1 overflow-auto sm:grid-cols-2">
        <div className="rounded bg-muted/40 p-2"><p className="text-muted-foreground">原值</p><p className="whitespace-pre-wrap break-words">{proposal.before}</p></div>
        <div className="rounded bg-link/10 p-2"><p className="text-muted-foreground">新值</p><p className="whitespace-pre-wrap break-words">{String(proposal.after)}</p></div>
      </div>
      {proposal.impact && <div>
        <p>识别到 A1 单元格或范围引用公式 {proposal.impact.count} 处{proposal.impact.affected.length ? ` · ${proposal.impact.affected.join('、')}` : ''}</p>
        <p className="text-muted-foreground">公式保留，结果由表格应用重新计算。列表仅含可直接定位的引用。</p>
      </div>}
      {source && <Button type="button" size="xs" variant="ghost" onClick={() => setReading(source)}>查看 PDF 原文</Button>}
      <div className="flex justify-end gap-1">
        <Button size="xs" variant="ghost" disabled={Boolean(busy)} onClick={() => setProposal(null)}>放弃预览</Button>
        <Button size="xs" disabled={Boolean(busy)} onClick={() => void apply()}>{busy ? '写入中…' : '确认写入'}</Button>
      </div>
    </>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <EvidenceSourceDialog sessionId={sessionId} target={reading} close={() => setReading(null)} refresh={() => {}} />
  </div>
}
