/**
 * 两类审批卡：计划批准（approve / modify / reject）与工具调用批准（approve / reject）。
 *
 * 从 `TaskDetailPane.tsx` 搬出来：那个文件已经越过 800 行上限，而这两块只依赖
 * `approvalPayload` 与几个基础控件，和详情页其余状态没有交集。
 */

import { useState } from 'react'
import { AlertTriangle, Check, ClipboardList, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { approvalPayload } from '@/stores/cowork'
import type { CoworkApproval } from '@/types/cowork'

export function PlanApprovalCard({ approval, busy, onDecide }: {
  approval: CoworkApproval
  busy: boolean
  onDecide: (id: string, action: 'approve' | 'reject' | 'modify', options?: { reason?: string; modified_plan?: string }) => void
}) {
  const payload = approvalPayload(approval)
  const planText = typeof payload.plan_text === 'string' ? payload.plan_text : ''
  const steps = Array.isArray(payload.steps) ? payload.steps.map(String) : []
  const [reason, setReason] = useState('')
  const [editing, setEditing] = useState(false)
  const [showRaw, setShowRaw] = useState(false)
  const [draft, setDraft] = useState(planText)

  return (
    <div className="border-l-2 border-link bg-[var(--nd-paper)] py-3 pl-4 pr-3">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center border border-[var(--nd-rule)]">
          <ClipboardList className="size-3.5 text-link" aria-hidden />
        </div>
        <div className="min-w-0 flex-1">
          <p className="nd-eyebrow">计划待确认</p>
          <h3 className="mt-1 text-ui font-medium text-foreground">计划等待批准</h3>
          <p className="mt-1 font-mono text-micro text-muted-foreground">
            批准后才会开始写产物。计划 10 分钟内有效。
          </p>
        </div>
      </div>

      {editing ? (
        <Textarea
          className="mt-3 min-h-44 font-mono text-xs leading-relaxed"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          aria-label="修改后的计划"
        />
      ) : steps.length > 0 ? (
        <div className="mt-3">
          <ol className="space-y-1.5">
            {steps.map((step, index) => (
              <li key={`${index}-${step}`} className="flex gap-2 text-sm text-foreground">
                <span className="w-5 shrink-0 text-right font-mono text-xs text-muted-foreground">{index + 1}</span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
          <button
            type="button"
            className="mt-2 text-caption text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            onClick={() => setShowRaw((value) => !value)}
          >
            {showRaw ? '收起原始计划' : '查看原始计划'}
          </button>
          {showRaw && (
            <div className="mt-2 whitespace-pre-wrap border-y border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] px-3 py-2.5 font-mono text-micro leading-relaxed text-muted-foreground">
              {planText}
            </div>
          )}
        </div>
      ) : planText ? (
        <div className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap border-y border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] px-3 py-2.5 text-body leading-relaxed text-foreground">
          {planText}
        </div>
      ) : (
        <div className="mt-3 whitespace-pre-wrap border-y border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] px-3 py-2.5 text-body leading-relaxed text-foreground">
          模型没有附带计划正文；步骤见下方。
        </div>
      )}

      <Input
        className="mt-3"
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        placeholder="备注（可选，例如拒绝原因）"
        aria-label="审批备注"
      />

      <div className="mt-3 flex flex-wrap gap-2">
        {editing ? (
          <>
            <Button
              size="sm"
              disabled={busy || !draft.trim()}
              onClick={() => onDecide(approval.id, 'modify', { modified_plan: draft, reason })}
            >
              保存并执行修改后的计划
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>
              取消修改
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" disabled={busy} onClick={() => onDecide(approval.id, 'approve', { reason })}>
              <Check className="size-3.5" aria-hidden />
              批准并执行
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => { setDraft(planText); setEditing(true) }}>
              修改计划
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={busy}
              onClick={() => onDecide(approval.id, 'reject', { reason })}
            >
              拒绝
            </Button>
          </>
        )}
      </div>
    </div>
  )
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
            风险 {risk}
            <span className="mx-1.5" aria-hidden>·</span>
            5 分钟内有效
          </p>
        </div>
      </div>
      {toolInput && (
        <pre className="mt-3 max-h-40 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-background/60 px-3 py-2 text-xs text-muted-foreground">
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
