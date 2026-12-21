import type { WorkspaceTreeEntry } from '@/types/workspace'

export function FilesContextMenu({
  entry,
  x,
  y,
  onAction,
}: {
  entry: WorkspaceTreeEntry
  x: number
  y: number
  onAction: (action: 'open' | 'reveal' | 'copy' | 'chat', entry: WorkspaceTreeEntry) => void
}) {
  const limitX = typeof window === 'undefined' ? x : window.innerWidth - 180
  const limitY = typeof window === 'undefined' ? y : window.innerHeight - 150
  return (
    <div
      className="fixed z-50 min-w-40 rounded-lg border border-border bg-popover p-2 text-caption"
      style={{ left: Math.min(x, limitX), top: Math.min(y, limitY) }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {entry.type === 'file' && <button type="button" className="flex w-full rounded-md px-2 py-1.5 text-left hover:bg-accent" onClick={() => onAction('open', entry)}>打开</button>}
      <button type="button" className="flex w-full rounded-md px-2 py-1.5 text-left hover:bg-accent" onClick={() => onAction('reveal', entry)}>在资源管理器显示</button>
      <button type="button" className="flex w-full rounded-md px-2 py-1.5 text-left hover:bg-accent" onClick={() => onAction('copy', entry)}>复制相对路径</button>
      {entry.type === 'file' && <button type="button" className="flex w-full rounded-md px-2 py-1.5 text-left hover:bg-accent" onClick={() => onAction('chat', entry)}>加入对话</button>}
    </div>
  )
}
