/** 工具调用审批卡（approve / reject）。 */

import { useState } from 'react'
import { AlertTriangle, Check, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { approvalPayload } from '@/stores/cowork'
import type { CoworkApproval } from '@/types/cowork'

const RISK_LABELS: Record<string, string> = {
  low: '低',
  medium: '中',
  high: '高',
  critical: '极高',
}

function riskLabel(risk: string): string {
  return RISK_LABELS[risk] ?? risk
}

export function ToolApprovalCard({ approval, busy, onDecide }: {
  approval: CoworkApproval
  busy: boolean
  onDecide: (id: string, action: 'approve' | 'reject', options?: { reason?: string }) => void
}) {
  const payload = approvalPayload(approval)
  const question = typeof payload.question === 'string' ? payload.question : 'Agent 请求执行一个需要确认的操作'
  const toolName = typeof payload.tool_name === 'string' ? payload.tool_name : '未知工具'
  const risk = typeof payload.risk_level === 'string' ? payload.risk_level : 'medium'
  const toolInput = typeof payload.tool_input === 'string' ? payload.tool_input : ''
  const [reason, setReason] = useState('')

  return (
    <div className="border-l-2 border-destructive bg-[var(--nd-paper)] py-3 pl-4 pr-3">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center border border-[var(--nd-rule)]">
          <AlertTriangle className="size-3.5 text-destructive" aria-hidden />
        </div>
        <div className="min-w-0 flex-1">
          <p className="nd-eyebrow">工具待确认</p>
          <h3 className="mt-1 text-ui font-medium text-foreground">操作等待批准</h3>
          <p className="mt-1 whitespace-pre-wrap text-body leading-relaxed text-foreground">{question}</p>
          <p className="mt-1.5 font-mono text-micro text-muted-foreground">
            工具 <code className="border-b border-[var(--nd-rule)] px-2 py-1.5 font-mono text-foreground">{toolName}</code>
            <span className="mx-1.5" aria-hidden>·</span>
            风险 {riskLabel(risk)}
            <span className="mx-1.5" aria-hidden>·</span>
            5 分钟内有效
          </p>
        </div>
      </div>
      {toolInput && (
        <pre className="mt-3 max-h-40 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-background/60 px-3 py-2 text-caption text-muted-foreground">
          {toolInput}
        </pre>
      )}
      <Input
        className="mt-3"
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        placeholder="备注（可选）"
        aria-label="审批备注"
      />
      <div className="mt-3 flex gap-2">
        <Button size="sm" disabled={busy} onClick={() => onDecide(approval.id, 'approve', { reason })}>
          <Check className="size-3.5" aria-hidden />
          允许
        </Button>
        <Button size="sm" variant="destructive" disabled={busy} onClick={() => onDecide(approval.id, 'reject', { reason })}>
          <X className="size-3.5" aria-hidden />
          拒绝
        </Button>
      </div>
    </div>
  )
}
