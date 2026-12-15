import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'

export function ChatHeader({ title, fixed, onClose }: {
  title: string
  fixed?: boolean
  onClose?: () => void
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <h1 className="truncate text-ui font-medium" title={title}>{title}</h1>
      {fixed && <span className="shrink-0 text-caption text-muted-foreground">固定</span>}
      {onClose && (
        <Button variant="ghost" size="icon-sm" aria-label={'关闭会话 ' + title} onClick={onClose}>
          <X className="size-3.5 text-muted-foreground" />
        </Button>
      )}
    </div>
  )
}
