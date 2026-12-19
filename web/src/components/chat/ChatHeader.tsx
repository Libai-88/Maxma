import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { DotTone } from '@/components/ui/status-dot'

export function ChatHeader({ title, fixed, onClose, statusLabel, statusTone, onRename }: {
  title: string
  fixed?: boolean
  onClose?: () => void
  statusLabel?: string | null
  statusTone?: DotTone | null
  onRename?: () => void
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <h1
        id="session-title"
        tabIndex={onRename ? 0 : undefined}
        className={cn('truncate text-ui font-medium', onRename && 'cursor-text')}
        title={onRename ? `${title} · 双击重命名` : title}
        onDoubleClick={onRename}
        onKeyDown={(event) => {
          if (event.key !== 'F2' || !onRename) return
          event.preventDefault()
          onRename()
        }}
      >
        {title}
      </h1>
      {statusLabel && (
        <span className="session-tab-state shrink-0" data-tone={statusTone ?? 'muted'}>
          {statusLabel}
        </span>
      )}
      {fixed && <span className="shrink-0 text-caption text-muted-foreground">固定</span>}
      {onClose && (
        <Button variant="ghost" size="icon-sm" aria-label={'关闭会话 ' + title} onClick={onClose}>
          <X className="size-3.5 text-muted-foreground" />
        </Button>
      )}
    </div>
  )
}
