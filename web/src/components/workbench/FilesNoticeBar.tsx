/**
 * 文件面板的临时提示条：错误优先于普通提示，关闭时两者一起清除。
 */
import { X } from 'lucide-react'

import { cn } from '@/lib/utils'

export function FilesNoticeBar({
  error,
  notice,
  onClose,
}: {
  error: string
  notice: string
  onClose: () => void
}) {
  if (!error && !notice) return null
  return (
    <div role={error ? 'alert' : 'status'} className={cn(
      'flex items-start justify-between gap-2 rounded-md border px-2 py-1.5 text-micro',
      error ? 'border-destructive/40 bg-destructive/10 text-destructive' : 'border-border bg-accent/40 text-muted-foreground',
    )}>
      <span className="min-w-0 flex-1">{error || notice}</span>
      <button type="button" aria-label="关闭提示" onClick={onClose}><X className="size-3" /></button>
    </div>
  )
}
