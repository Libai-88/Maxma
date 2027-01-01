/**
 * FilesToolbar — 工作区选择器 + 过滤 + 索引/检索按钮。
 *
 * 从 FilesPane 抽出来：组件文件要留给「预览与草稿」那套状态机，而这一块
 * 只接收值、回调，没有任何自有状态（重命名的输入框也由父级给值）。
 */
import { AlertCircle, ChevronDown, Database, FileSearch, FolderPlus, MoreHorizontal, Pencil, RefreshCw, Search, Trash2, X } from 'lucide-react'
import { useRef } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { DropdownMenu, DropdownMenuContent, DropdownMenuCheckboxItem, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { DocIndexRootStatus, WorkspaceRoot } from '@/types/workspace'
import { DocSearchPanel } from './DocSearchPanel'
import type { DocSearchHit } from '@/types/workspace'
import type { DocSearchResult } from './useWorkspaceDocSearch'

export interface FilesToolbarProps {
  roots: WorkspaceRoot[]
  activeRoot: WorkspaceRoot
  renaming: boolean
  renameValue: string
  onRenameValue: (value: string) => void
  onBeginRename: () => void
  onCommitRename: () => void
  onCancelRename: () => void
  onSwitchRoot: (id: string) => void
  onChooseRoot: () => void
  onRemoveRoot: () => void
  filter: string
  onFilter: (value: string) => void
  onRefresh: () => void
  indexing: boolean
  onBuildCodeIndex: () => void
  docIndexing: boolean
  onBuildDocIndex: () => void
  docStatus: DocIndexRootStatus | null
  docSearchOpen: boolean
  onToggleDocSearch: () => void
  showIgnored: boolean
  onToggleIgnored: () => void
  docQuery: string
  onDocQuery: (value: string) => void
  onSearchDocs: () => void
  onCloseDocSearch: () => void
  docSearchResult: DocSearchResult
  onOpenDocHit: (hit: DocSearchHit) => void
}

export function FilesToolbar({
  roots,
  activeRoot,
  renaming,
  renameValue,
  onRenameValue,
  onBeginRename,
  onCommitRename,
  onCancelRename,
  onSwitchRoot,
  onChooseRoot,
  onRemoveRoot,
  filter,
  onFilter,
  onRefresh,
  indexing,
  onBuildCodeIndex,
  docIndexing,
  onBuildDocIndex,
  docStatus,
  docSearchOpen,
  onToggleDocSearch,
  showIgnored,
  onToggleIgnored,
  docQuery,
  onDocQuery,
  onSearchDocs,
  onCloseDocSearch,
  docSearchResult,
  onOpenDocHit,
}: FilesToolbarProps) {
  const searchTrigger = useRef<HTMLButtonElement>(null)

  return (
    <>
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-1">
          {renaming ? (
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <Input
                value={renameValue}
                onChange={(event) => onRenameValue(event.target.value)}
                className="h-7 text-caption"
                autoFocus
                aria-label="工作区名称"
                onKeyDown={(event) => {
                  if (event.key === 'Enter') onCommitRename()
                  if (event.key === 'Escape') onCancelRename()
                }}
              />
              <Button size="icon-xs" variant="ghost" onClick={onCommitRename} aria-label="保存名称">✓</Button>
              <Button size="icon-xs" variant="ghost" onClick={onCancelRename} aria-label="取消重命名"><X className="size-3" /></Button>
            </div>
          ) : (
            <>
              <div className="relative min-w-0 flex-1">
                <select
                  aria-label="切换工作区"
                  value={activeRoot.id}
                  onChange={(event) => onSwitchRoot(event.target.value)}
                  className="h-7 w-full appearance-none truncate border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] pl-2 pr-7 font-mono text-micro outline-none focus-visible:border-brand"
                >
                  {roots.map((root) => (
                    <option key={root.id} value={root.id}>
                      {root.label}
                      {root.available === false ? '（不可用）' : ''}
                    </option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2 top-1.5 size-3.5 text-muted-foreground" />
              </div>
              <Button size="icon-xs" variant="ghost" onClick={onChooseRoot} aria-label="选择文件夹" title="选择文件夹"><FolderPlus className="size-3.5" /></Button>
            </>
          )}
        </div>
        {!renaming && <p className="truncate text-micro text-muted-foreground" title={activeRoot.path}>{activeRoot.path}</p>}
        {activeRoot.available === false && (
          <div className="flex items-center gap-1 rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-micro text-destructive">
            <AlertCircle className="size-3 shrink-0" />文件夹已不存在或不可访问；请重新选择或移除授权。
          </div>
        )}
      </div>

      <div className="flex items-center gap-1">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2 top-1.5 size-3.5 text-muted-foreground" />
          <Input value={filter} onChange={(event) => onFilter(event.target.value)} aria-label="筛选文件" placeholder="按文件名找…" className="h-7 pl-7 text-caption" />
        </div>
        <Button ref={searchTrigger} size="xs" variant={docSearchOpen ? 'secondary' : 'ghost'} aria-expanded={docSearchOpen} onClick={onToggleDocSearch}>
          <FileSearch aria-hidden />搜正文
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label="更多文件夹操作"><MoreHorizontal aria-hidden /></Button>} />
          <DropdownMenuContent align="end" className="min-w-40">
            <DropdownMenuItem onClick={onRefresh}><RefreshCw aria-hidden />刷新文件列表</DropdownMenuItem>
            <DropdownMenuItem onClick={onBeginRename}><Pencil aria-hidden />重命名工作区</DropdownMenuItem>
            <DropdownMenuItem onClick={onRemoveRoot}><Trash2 aria-hidden />移除工作区</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem checked={showIgnored} onCheckedChange={onToggleIgnored}>显示忽略项</DropdownMenuCheckboxItem>
            <DropdownMenuItem onClick={onBuildCodeIndex} disabled={indexing}><Database aria-hidden />{indexing ? '正在更新代码索引…' : '更新代码索引'}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {docSearchOpen && (
        <DocSearchPanel
          query={docQuery}
          onQueryChange={onDocQuery}
          onSearch={onSearchDocs}
          onClose={() => { onCloseDocSearch(); searchTrigger.current?.focus() }}
          result={docSearchResult}
          onOpenHit={onOpenDocHit}
          status={docStatus}
          preparing={docIndexing}
          onPrepare={onBuildDocIndex}
        />
      )}
    </>
  )
}
