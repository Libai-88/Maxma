import type { ReactNode } from 'react'
import { ClipboardList, Plus } from 'lucide-react'

import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { StatusMark } from '@/components/ui/status-mark'
import { StatusDot, type DotTone } from '@/components/ui/status-dot'
import { coworkStatusLabel } from '@/stores/cowork'
import type { CoworkTask } from '@/types/cowork'

/** 有界缓存：同一条 step/event 的 detail_json 每次渲染都重复 parse，命中即复用。 */
const cowokJsonCache = new Map<string, Record<string, unknown>>()

export function parseCoworkJson(json: string | undefined): Record<string, unknown> {
  if (!json) return {}
  const hit = cowokJsonCache.get(json)
  if (hit) return hit
  let value: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(json)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) value = parsed as Record<string, unknown>
  } catch {
    /* 脏数据当空对象 */
  }
  if (cowokJsonCache.size >= 256) {
    const oldest = cowokJsonCache.keys().next().value
    if (oldest !== undefined) cowokJsonCache.delete(oldest)
  }
  cowokJsonCache.set(json, value)
  return value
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

export { formatBytes } from '@/lib/fileMeta'

/** 解析项目 `roots` 字段（JSON 数组字符串）；脏数据一律当空数组，不抛。 */
export function parseRoots(json: string): string[] {
  try {
    const parsed = JSON.parse(json)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

export function baseName(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const tail = normalized.split('/').filter(Boolean).pop()
  return tail || path
}

function statusDotTone(status: string): DotTone {
  if (status === 'completed' || status === 'review') return 'success'
  if (status === 'running' || status === 'planning') return 'primary'
  if (status === 'failed') return 'error'
  if (status === 'awaiting_plan' || status === 'awaiting_approval') return 'warning'
  return 'muted'
}

export function StatusPill({ status }: { status: string }) {
  return (
    <span className="nd-status">
      <StatusDot tone={statusDotTone(status)} pulse={status === 'running' || status === 'planning'} />
      {coworkStatusLabel(status)}
    </span>
  )
}

export function StepIcon({ status }: { status: string }) {
  return <StatusMark status={status} size="md" />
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
          <StatusDot tone={statusDotTone(task.status)} pulse={task.status === 'running' || task.status === 'planning'} />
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
