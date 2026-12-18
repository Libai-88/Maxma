import { Loader2 } from 'lucide-react'

import { cn } from '@/lib/utils'

/** 纸面卡片：全站最常用的视觉单元，className 只补内边距/布局。 */
export const surfaceCard = 'rounded-[14px] bg-[var(--nd-surface)] shadow-[var(--nd-shadow-soft)]'

/** 统一的加载态：spinner + 一句人话，标点与字号一致。 */
export function LoadingState({ label = '加载中…', className }: { label?: string; className?: string }) {
  return (
    <div role="status" className={cn('flex items-center gap-2 font-mono text-micro text-muted-foreground', className)}>
      <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
      {label}
    </div>
  )
}
