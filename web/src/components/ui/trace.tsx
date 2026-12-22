import * as React from 'react'
import {
  Check,
  ChevronRight,
  Circle,
  CircleDashed,
  LoaderCircle,
  Minus,
  X,
} from 'lucide-react'

import { Disclosure } from '@/components/ui/disclosure'
import { cn } from '@/lib/utils'

export type TraceStatus = 'pending' | 'running' | 'done' | 'error' | 'denied' | 'skipped'

const STATUS_TEXT: Record<TraceStatus, string> = {
  pending: '待处理',
  running: '进行中',
  done: '已完成',
  error: '失败',
  denied: '已拒绝',
  skipped: '已跳过',
}

function StatusIcon({ status }: { status: TraceStatus }) {
  const cls = 'size-3.5'
  if (status === 'running') return <LoaderCircle className={cn(cls, 'animate-spin text-muted-foreground')} />
  if (status === 'error') return <X className={cn(cls, 'text-destructive')} />
  if (status === 'denied') return <CircleDashed className={cn(cls, 'text-[var(--clash,var(--primary))]')} />
  if (status === 'skipped') return <Minus className={cn(cls, 'text-muted-foreground/55')} />
  if (status === 'pending') return <Circle className={cn(cls, 'text-muted-foreground/65')} />
  return <Check className={cn(cls, 'text-success')} />
}

export function Trace({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="trace"
      className={cn('flex min-w-0 flex-col gap-1.5', className)}
      {...props}
    />
  )
}

export function TraceLine({
  status = 'done',
  title,
  description,
  icon,
  trailing,
  wrapTitle = false,
  className,
  titleClassName,
  descriptionClassName,
}: {
  status?: TraceStatus
  title: React.ReactNode
  description?: React.ReactNode
  icon?: React.ReactNode
  trailing?: React.ReactNode
  wrapTitle?: boolean
  className?: string
  titleClassName?: string
  descriptionClassName?: string
}) {
  return (
    <span
      data-slot="trace-line"
      data-status={status}
      className={cn(
        'flex w-fit max-w-full min-w-0 items-center gap-2 text-ui text-muted-foreground transition-colors duration-fast ease-standard',
        status === 'error' && 'text-destructive',
        status === 'pending' && 'text-muted-foreground/70',
        status === 'skipped' && 'text-muted-foreground/55',
        className,
      )}
    >
      <span key={status} data-slot="trace-icon" aria-hidden className="trace-icon-enter flex size-4 shrink-0 items-center justify-center">
        {icon ?? <StatusIcon status={status} />}
      </span>
      <span className="sr-only">{STATUS_TEXT[status]}：</span>
      <span
        data-slot="trace-title"
        className={cn(
          'min-w-0 text-ui',
          wrapTitle ? 'whitespace-normal break-words' : 'truncate',
          status === 'running' && 'status-shimmer',
          titleClassName,
        )}
      >
        {title}
      </span>
      {description != null && description !== '' && (
        <span
          data-slot="trace-description"
          className={cn(
            'shrink-0 font-mono text-micro tabular-nums text-muted-foreground/75',
            descriptionClassName,
          )}
        >
          {description}
        </span>
      )}
      {trailing}
    </span>
  )
}

/**
 * 自动状态只在用户没有手动开关时生效：运行中/失败自动展开，完成后自动收起。
 * 一旦用户点击过，之后的状态变化不再覆盖用户选择。
 */
export function useTraceOpen(autoOpen: boolean) {
  const [manualOpen, setManualOpen] = React.useState<boolean | null>(null)
  const setOpen = React.useCallback((next: boolean) => setManualOpen(next), [])
  const toggle = React.useCallback(() => setManualOpen((value) => !(value ?? autoOpen)), [autoOpen])
  return {
    open: manualOpen ?? autoOpen,
    setOpen,
    toggle,
    manuallyControlled: manualOpen !== null,
  }
}

export function TraceCollapsible({
  open,
  onOpenChange,
  trigger,
  triggerTitle,
  disabled = false,
  children,
  className,
  triggerClassName,
  contentClassName,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  trigger: React.ReactNode
  triggerTitle?: string
  disabled?: boolean
  children: React.ReactNode
  className?: string
  triggerClassName?: string
  contentClassName?: string
}) {
  if (disabled) {
    return (
      <div data-slot="trace-collapsible" className={cn('flex min-w-0 flex-col', className)}>
        <div className={cn('flex w-fit max-w-full items-center gap-1.5 text-left', triggerClassName)}>
          {trigger}
        </div>
      </div>
    )
  }

  return (
    <div data-slot="trace-collapsible" className={cn('flex min-w-0 flex-col', className)}>
      <button
        type="button"
        aria-expanded={open}
        title={triggerTitle}
        onClick={() => onOpenChange(!open)}
        className={cn(
          'group/trace-trigger flex w-fit max-w-full cursor-pointer items-center gap-1.5 rounded-lg text-left outline-none transition-colors duration-fast ease-standard hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/45',
          triggerClassName,
        )}
      >
        {trigger}
        <ChevronRight
          aria-hidden
          className={cn(
            'size-3.5 shrink-0 text-muted-foreground transition-transform duration-base ease-out-quint',
            open && 'rotate-90',
          )}
        />
      </button>
      <Disclosure open={open}>
        <div
          data-slot="trace-collapsible-content"
          className={cn('ml-2 min-w-0 border-l border-[var(--nd-rule)] pr-1 pl-3.5', contentClassName)}
        >
          {children}
        </div>
      </Disclosure>
    </div>
  )
}
