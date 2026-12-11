import { CheckCircle2, Circle, CircleDashed, Loader2, XCircle } from 'lucide-react'

import { cn } from '@/lib/utils'

/**
 * 状态标记：完成/进行中/失败/待确认/跳过/待办 一套口径。
 * 之前 cowork 列表、任务面板、项目任务各画一套，同一个「完成」出现绿勾/灰勾/半透明勾。
 */
export function StatusMark({ status, size = 'sm', className }: {
  status: string
  size?: 'sm' | 'md'
  className?: string
}) {
  const cls = cn(size === 'md' ? 'size-4' : 'size-3.5', 'shrink-0', className)
  if (status === 'completed' || status === 'done' || status === 'review') {
    return <CheckCircle2 className={cn(cls, 'text-success')} aria-hidden />
  }
  if (status === 'running' || status === 'planning' || status === 'in_progress') {
    return <Loader2 className={cn(cls, 'animate-spin text-link')} aria-hidden />
  }
  if (status === 'failed' || status === 'deleted' || status === 'cancelled') {
    return <XCircle className={cn(cls, 'text-destructive')} aria-hidden />
  }
  if (status === 'awaiting_plan' || status === 'awaiting_approval') {
    return <CircleDashed className={cn(cls, 'text-[var(--clash,var(--primary))]')} aria-hidden />
  }
  if (status === 'skipped') {
    return <Circle className={cn(cls, 'text-muted-foreground/50')} aria-hidden />
  }
  return <Circle className={cn(cls, 'text-muted-foreground')} aria-hidden />
}
