/**
 * M4 跨任务审批中心。
 *
 * 只呈现后端 `cowwork_approvals` 的事实：批量能力也由后端 `batchable` 决定，
 * 前端不自行推断“低风险”。计划仍回任务详情审阅，避免在这里丢失计划正文。
 */
import { useEffect, useMemo, useState } from 'react'
import { Check, ClipboardList, Download, Loader2, RefreshCw, ShieldAlert, Trash2, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { COWORK_APPROVAL_LABELS, useCoworkStore } from '@/stores/cowork'
import type { CoworkApprovalView } from '@/types/cowork'

function KindIcon({ kind }: { kind: string }) {
  if (kind === 'export') return <Download className="size-4 text-muted-foreground" aria-hidden />
  if (kind === 'delete') return <Trash2 className="size-4 text-muted-foreground" aria-hidden />
  if (kind === 'plan') return <ClipboardList className="size-4 text-muted-foreground" aria-hidden />
  return <ShieldAlert className="size-4 text-muted-foreground" aria-hidden />
}

export function CoworkApprovalCenter({ open, onOpenChange, onOpenTask }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onOpenTask: (taskId: string) => void
}) {
  const approvals = useCoworkStore((state) => state.approvals)
  const loading = useCoworkStore((state) => state.approvalsLoading)
  const approvalsError = useCoworkStore((state) => state.approvalsError)
  const action = useCoworkStore((state) => state.action)
  const fetchApprovals = useCoworkStore((state) => state.fetchApprovals)
  const batchApprove = useCoworkStore((state) => state.batchApprove)
  const decideApproval = useCoworkStore((state) => state.decideApproval)
  const [selected, setSelected] = useState<string[]>([])
  const [note, setNote] = useState<{ text: string; tone: 'success' | 'error' } | null>(null)

  useEffect(() => {
    if (!open) return
    setNote(null)
    setSelected([])
    void fetchApprovals('pending')
    const timer = setInterval(() => { void fetchApprovals('pending') }, 5000)
    return () => clearInterval(timer)
  }, [open, fetchApprovals])

  const batchable = useMemo(() => approvals.filter((item) => item.batchable), [approvals])
  const selectedSafe = selected.filter((id) => batchable.some((item) => item.id === id))
  const busy = Boolean(action)

  function toggle(id: string): void {
    setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id])
  }

  async function approve(approval: CoworkApprovalView): Promise<void> {
    setNote(null)
    await decideApproval(approval.id, 'approve')
    const failure = useCoworkStore.getState().error
    setNote(failure
      ? { text: `处理失败：${failure}`, tone: 'error' }
      : { text: `已处理：${approval.title}`, tone: 'success' })
  }

  async function batch(): Promise<void> {
    if (selectedSafe.length === 0) return
    const count = selectedSafe.length
    setNote(null)
    const result = await batchApprove(selectedSafe)
    if (!result) {
      const failure = useCoworkStore.getState().error
      setNote({ text: failure ? `批量批准失败：${failure}` : '批量批准失败', tone: 'error' })
      return
    }
    setSelected([])
    if (result.failed.length > 0) {
      const reasons = result.failed.slice(0, 3)
        .map((item) => `${item.id.slice(0, 8)}：${item.error}`)
        .join('；')
      const prefix = result.approved > 0 ? `已批准 ${result.approved} 个，` : ''
      const suffix = result.failed.length > 3 ? ' 等' : ''
      setNote({ text: `${prefix}${result.failed.length} 个失败：${reasons}${suffix}`, tone: 'error' })
    } else if (result.approved === 0) {
      setNote({ text: `没有审批被处理（选中 ${count} 个）`, tone: 'error' })
    } else {
      setNote({ text: `已批量批准 ${result.approved} 个低风险只读操作。`, tone: 'success' })
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <div className="flex flex-wrap items-baseline gap-3">
            <DialogTitle className="nd-title-sm">审批中心</DialogTitle>
            {approvals.length > 0 && (
              <span className="font-mono text-micro text-muted-foreground">{approvals.length} 项待处理</span>
            )}
          </div>
          <DialogDescription className="max-w-[56ch] text-body leading-relaxed">
            跨任务查看所有待批准操作。只有低风险只读工具可以批量批准；计划、写入、导出和删除必须逐项确认。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center justify-between gap-2 border-y border-[var(--nd-rule)] py-2">
          <p className="font-mono text-micro text-muted-foreground">
            {approvalsError ? '读取失败' : `${approvals.length} 项待处理`} · {batchable.length > 0 ? `${batchable.length} 项可批量` : '无可批量项'}
          </p>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" disabled={loading || busy} onClick={() => void fetchApprovals('pending')}>
              {loading ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <RefreshCw className="size-3.5" aria-hidden />}
              刷新
            </Button>
            <Button size="sm" disabled={busy || selectedSafe.length === 0} onClick={() => void batch()}>
              <Check className="size-3.5" aria-hidden />
              批准选中（{selectedSafe.length}）
            </Button>
          </div>
        </div>

        {note && (
          <p className={note.tone === 'error'
            ? 'border-l-2 border-destructive pl-3 text-meta text-destructive'
            : 'border-l-2 border-success pl-3 text-meta text-success'}
          >
            {note.text}
          </p>
        )}

        <div className="max-h-[55vh] overflow-y-auto scrollbar-thin border-t border-[var(--nd-rule)]">
          {loading && approvals.length === 0 ? (
            <div className="flex items-center gap-2 px-4 py-8 text-caption text-muted-foreground" role="status">
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
              正在读取待批准操作…
            </div>
          ) : approvalsError ? (
            <div className="px-4 py-8" role="alert">
              <p className="nd-title-sm text-destructive">读取待批准操作失败</p>
              <p className="mt-2 max-w-[52ch] text-caption leading-relaxed text-muted-foreground">{approvalsError}</p>
              <Button variant="outline" size="sm" className="mt-3" onClick={() => void fetchApprovals('pending')}>
                <RefreshCw data-icon="inline-start" aria-hidden />
                重试
              </Button>
            </div>
          ) : approvals.length === 0 ? (
            <div className="py-8">
              <div className="flex items-center gap-2 border-b border-[var(--nd-rule)] pb-2">
                <ClipboardList className="size-3.5 text-muted-foreground" aria-hidden />
                <span className="nd-eyebrow">待处理队列</span>
              </div>
              <p className="nd-title-sm mt-4">没有待批准的操作</p>
              <p className="mt-2 max-w-[52ch] text-caption leading-relaxed text-muted-foreground">任务需要你确认时会出现在这里。</p>
            </div>
          ) : (
            approvals.map((approval) => (
              <article key={approval.id} className="border-b border-[var(--nd-rule)] py-3 last:border-b-0">
                <div className="flex items-start gap-3">
                  {approval.batchable ? (
                    <input
                      type="checkbox"
                      className="mt-1 size-4 shrink-0"
                      aria-label={`选择 ${approval.title}`}
                      checked={selected.includes(approval.id)}
                      onChange={() => toggle(approval.id)}
                    />
                  ) : (
                    <span className="mt-0.5 shrink-0">
                      <KindIcon kind={approval.kind} />
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-micro text-muted-foreground">
                      <span>{COWORK_APPROVAL_LABELS[approval.kind] ?? approval.kind}</span>
                      {approval.batchable && <span className="text-success">可批量</span>}
                      <span className="truncate">{approval.task_title}</span>
                    </div>
                    <h3 className="mt-1 text-ui font-medium text-foreground">{approval.title}</h3>
                    {approval.detail && (
                      <p className="mt-0.5 whitespace-pre-wrap break-words text-caption leading-relaxed text-muted-foreground">
                        {approval.detail}
                      </p>
                    )}
                    <p className="mt-1 font-mono text-micro text-muted-foreground">
                      风险 {approval.risk_level}
                      {approval.expires_at && <> · {new Date(approval.expires_at).toLocaleString('zh-CN')} 前有效</>}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
                    {approval.kind === 'plan' ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => { onOpenChange(false); onOpenTask(approval.task_id) }}
                      >
                        审阅计划
                      </Button>
                    ) : (
                      <>
                        <Button size="sm" disabled={busy} onClick={() => void approve(approval)}>
                          <Check className="size-3.5" aria-hidden />
                          允许
                        </Button>
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={busy}
                          onClick={() => { void decideApproval(approval.id, 'reject') }}
                        >
                          <X className="size-3.5" aria-hidden />
                          拒绝
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              </article>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
