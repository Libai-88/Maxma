import { cn } from '@/lib/utils'

/**
 * 通用状态点。
 *
 * 站内原本散着十来处 `size-1.5 rounded-full bg-xxx`：尺寸靠手写、颜色各写各的
 * （`bg-muted-foreground/50`、`bg-foreground`、`bg-success`…），同一个"运行中"
 * 在侧栏是黑点、在任务卡是主色点。这里收成两档尺寸 + 六档语义色，
 * 需要强调的呼吸只用 `pulse` 一个开关。
 */
export type DotTone = 'primary' | 'success' | 'warning' | 'error' | 'muted' | 'foreground'

const TONE_CLASS: Record<DotTone, string> = {
  primary: 'bg-primary',
  success: 'bg-success',
  warning: 'bg-warning',
  error: 'bg-destructive',
  muted: 'bg-muted-foreground/45',
  foreground: 'bg-foreground',
}

export interface StatusDotProps {
  /** 语义色，默认 muted（低存在感的占位）。 */
  tone?: DotTone
  /** sm = 6px（列表/正文旁），md = 8px（卡片标题旁）。 */
  size?: 'sm' | 'md'
  /** 进行中的呼吸效果。 */
  pulse?: boolean
  /** 有语义时传，会把点当成图形暴露给读屏。 */
  label?: string
  className?: string
}

export function StatusDot({ tone = 'muted', size = 'sm', pulse = false, label, className }: StatusDotProps) {
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn(
        'inline-block shrink-0 rounded-full align-middle',
        size === 'sm' ? 'size-1.5' : 'size-2',
        TONE_CLASS[tone],
        pulse && 'animate-pulse',
        className,
      )}
    />
  )
}
