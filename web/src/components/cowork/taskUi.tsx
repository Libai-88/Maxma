import type { ReactNode } from 'react'
import {
  CheckCircle2,
  Circle,
  ClipboardList,
  Loader2,
  Plus,
  XCircle,
} from 'lucide-react'

import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { coworkStatusLabel } from '@/stores/cowork'
import type { CoworkTask } from '@/types/cowork'

export function parseCoworkJson(json: string | undefined): Record<string, unknown> {
  if (!json) return {}
  try {
    const value = JSON.parse(json)
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

export function relativeTime(iso: string): string {
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return '—'
  const diff = Date.now() - ts
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return `${Math.floor(diff / 86_400_000)} 天前`
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function baseName(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const tail = normalized.split('/').filter(Boolean).pop()
  return tail || path
}

export function statusColor(status: string): string {
  if (status === 'completed' || status === 'review') return 'text-success'
  if (status === 'running' || status === 'planning') return 'text-primary'
  if (status === 'failed') return 'text-destructive'
  if (status === 'awaiting_plan' || status === 'awaiting_approval') return 'text-status-interrupted'
  return 'text-muted-foreground'
}

/** Kept for the few places that still pass a tone string into a legacy surface. */
export function statusTone(status: string): string {
  return statusColor(status)
}

function statusDotColor(status: string): string {
  if (status === 'completed' || status === 'review') return 'bg-success'
  if (status === 'running' || status === 'planning') return 'bg-primary'
  if (status === 'failed') return 'bg-destructive'
  if (status === 'awaiting_plan' || status === 'awaiting_approval') return 'bg-status-interrupted'
  return 'bg-muted-foreground'
}

export function StatusPill({ status }: { status: string }) {
  return (
    <span className="nd-status">
      <span className={cn('size-1.5 shrink-0 rounded-full', statusDotColor(status))} aria-hidden />
      {coworkStatusLabel(status)}
    </span>
  )
}

export function StepIcon({ status }: { status: string }) {
  if (status === 'completed') return <CheckCircle2 className="size-4 text-success" aria-hidden />
  if (status === 'running') return <Loader2 className="size-4 animate-spin text-primary" aria-hidden />
  if (status === 'failed') return <XCircle className="size-4 text-destructive" aria-hidden />
  if (status === 'skipped') return <Circle className="size-4 text-muted-foreground/50" aria-hidden />
  return <Circle className="size-4 text-muted-foreground" aria-hidden />
}

export function SectionCard({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="nd-section">
      <header className="nd-section-head">
        <h2 className="nd-section-title">{title}</h2>
        {extra}
      </header>
      {children}
    </section>
  )
}

export function ConnectBadge({ connection }: { connection: string }) {
  const text = connection === 'open'
    ? '实时事件已连接'
    : connection === 'connecting'
      ? '正在连接事件流'
      : connection === 'reconnecting'
        ? '事件流重连中'
        : '事件流未连接'
  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-micro text-muted-foreground">
      <span className={cn(
        'size-1 rounded-full',
        connection === 'open' ? 'bg-success' : connection === 'reconnecting' ? 'bg-destructive' : 'bg-muted-foreground',
      )} />
      {text}
    </span>
  )
}

export function TaskListItem({ task, active, onSelect }: { task: CoworkTask; active: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      aria-current={active ? 'true' : undefined}
      data-selected={active ? 'true' : undefined}
      onClick={onSelect}
      className="nd-row w-full px-3.5 py-2.5"
    >
      <div className="flex items-start justify-between gap-3">
        <span className="line-clamp-2 pr-1 text-ui font-medium leading-snug text-foreground">{task.title}</span>
        <span className="mt-0.5 flex shrink-0 items-center gap-1.5 font-mono text-micro text-muted-foreground">
          <span className={cn('size-1 shrink-0 rounded-full', statusDotColor(task.status))} aria-hidden />
          {coworkStatusLabel(task.status)}
        </span>
      </div>
      <div className="mt-1.5 flex items-center gap-2 font-mono text-micro text-muted-foreground">
        <span className="truncate">{baseName(task.workspace_root)}</span>
        <span aria-hidden>·</span>
        <span className="shrink-0">{relativeTime(task.updated_at)}</span>
      </div>
    </button>
  )
}

export function EmptyState({ onCreate }: { onCreate: () => void }) {
  const steps = [
    { title: '选一个文件夹', detail: '只读取这里；源文件不会被直接改。' },
    { title: '写一句目标', detail: '可以直接套用周报、论文摘要或表格汇总模板。' },
    { title: '批准计划，再看产物', detail: '先批准再执行；产物在独立 staging，验收后才交付。' },
  ]
  return (
    <div className="flex h-full items-start p-6">
      <div className="w-full max-w-2xl">
        <div className="flex items-start gap-4 border-b border-[var(--nd-rule-strong)] pb-6">
          <span className="nd-index pt-1">01</span>
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-mono text-micro text-muted-foreground">
              <ClipboardList className="size-3.5" aria-hidden />
              还没有任务
            </div>
            <h2 className="nd-title mt-3">第一条任务，<br />从一句话开始。</h2>
            <p className="mt-3 max-w-[52ch] text-body leading-relaxed text-muted-foreground">
              不需要配置模型地址或权限文件。选文件夹、写目标、批准计划，就能拿到可回滚的产物。
            </p>
            <Button className="mt-5" onClick={onCreate}>
              <Plus className="size-4" aria-hidden />
              新建第一条任务
            </Button>
          </div>
        </div>
        <ol className="mt-6">
          {steps.map((step, index) => (
            <li key={step.title} className="grid grid-cols-[2rem_minmax(0,1fr)] gap-3 border-b border-[var(--nd-rule)] py-3">
              <span className="nd-index pt-1">0{index + 1}</span>
              <div>
                <p className="text-ui font-medium text-foreground">{step.title}</p>
                <p className="mt-1 text-caption leading-relaxed text-muted-foreground">{step.detail}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </div>
  )
}
