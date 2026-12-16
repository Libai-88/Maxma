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
  return (
    <div className="m-auto max-w-lg px-6 py-10 text-center">
      <ClipboardList className="mx-auto mb-4 size-7 text-link" aria-hidden />
      <h1 className="font-heading text-title font-semibold tracking-[-0.01em]">创建第一个任务</h1>
      <p className="mt-3 text-body text-muted-foreground">选择工作目录，写下目标。确认计划后，Maxma 会在独立目录中生成交付物。</p>
      <Button className="mt-6" onClick={onCreate}><Plus aria-hidden />新建任务</Button>
    </div>
  )
}
