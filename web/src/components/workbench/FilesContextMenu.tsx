import type { WorkspaceTreeEntry } from '@/types/workspace'

export type FilesMenuAction =
  | 'open'
  | 'asset'
  | 'reveal'
  | 'copy'
  | 'chat'
  | 'new-file'
  | 'new-folder'
  | 'rename'
  | 'delete'

export function FilesContextMenu({
  entry,
  x,
  y,
  onAction,
}: {
  entry: WorkspaceTreeEntry
  x: number
  y: number
  onAction: (action: FilesMenuAction, entry: WorkspaceTreeEntry) => void
}) {
  const limitX = typeof window === 'undefined' ? x : window.innerWidth - 180
  const limitY = typeof window === 'undefined' ? y : window.innerHeight - 260
  const isFile = entry.type === 'file'
  // 新建位置跟随当前条目：文件就建在它旁边，目录就建在里面。
  const newParent = isFile ? entry.path.replace(/[^/]*$/, '') : `${entry.path.replace(/\/$/, '')}/`
  const baseClass = 'flex w-full rounded-md px-2 py-1.5 text-left hover:bg-accent'
  return (
    <div
      className="fixed z-50 min-w-40 rounded-lg border border-border bg-popover p-2 text-caption"
      style={{ left: Math.min(x, limitX), top: Math.min(y, limitY) }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {isFile && <button type="button" className={baseClass} onClick={() => onAction('open', entry)}>打开</button>}
      {isFile && <button type="button" className={baseClass} onClick={() => onAction('asset', entry)}>收藏到资料</button>}
      <button type="button" className={baseClass} onClick={() => onAction('new-file', { ...entry, path: newParent })}>新建文件</button>
      <button type="button" className={baseClass} onClick={() => onAction('new-folder', { ...entry, path: newParent })}>新建文件夹</button>
      <button type="button" className={baseClass} onClick={() => onAction('rename', entry)}>重命名</button>
      <button
        type="button"
        className={`${baseClass} text-destructive hover:bg-destructive/15`}
        onClick={() => onAction('delete', entry)}
      >
        删除
      </button>
      <div className="my-1 border-t border-border/70" />
      <button type="button" className={baseClass} onClick={() => onAction('reveal', entry)}>在资源管理器显示</button>
      <button type="button" className={baseClass} onClick={() => onAction('copy', entry)}>复制相对路径</button>
      {isFile && <button type="button" className={baseClass} onClick={() => onAction('chat', entry)}>加入对话</button>}
    </div>
  )
}
