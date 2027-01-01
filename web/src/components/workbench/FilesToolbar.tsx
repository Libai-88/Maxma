/**
 * FilesToolbar — 工作区选择器 + 过滤 + 索引/检索按钮。
 *
 * 从 FilesPane 抽出来：组件文件要留给「预览与草稿」那套状态机，而这一块
 * 只接收值、回调，没有任何自有状态（重命名的输入框也由父级给值）。
 */
import { AlertCircle, ChevronDown, Database, FileSearch, FolderPlus, MoreHorizontal, Pencil, RefreshCw, Search, Trash2, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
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
              <Button size="icon-xs" variant="ghost" onClick={onBeginRename} aria-label="重命名工作区" title="重命名工作区"><Pencil className="size-3.5" /></Button>
              <Button size="icon-xs" variant="ghost" onClick={onRemoveRoot} aria-label="移除工作区" title="移除工作区"><Trash2 className="size-3.5" /></Button>
            </>
          )}
        </div>
        {!renaming && <p className="truncate text-micro text-muted-foreground" title={activeRoot.path}>{activeRoot.path}</p>}
        {!renaming && docStatus && docStatus.status !== 'idle' && (
          <p className="truncate text-micro text-muted-foreground" title={docStatus.error ?? undefined}>
            文档索引：
            {docStatus.status === 'ready'
              ? `${docStatus.fileCount} 文件 · ${docStatus.chunkCount} 块`
              : docStatus.status === 'error'
                ? docStatus.error ?? '失败'
                : docStatus.status === 'cancelled'
                  ? '已取消'
                  : `${docStatus.fileCount} 文件 · ${Math.round(docStatus.progress * 100)}%`}
          </p>
        )}
        {activeRoot.available === false && (
          <div className="flex items-center gap-1 rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-micro text-destructive">
            <AlertCircle className="size-3 shrink-0" />文件夹已不存在或不可访问；请重新选择或移除授权。
          </div>
        )}
      </div>

      <div className="flex items-center gap-1">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2 top-1.5 size-3.5 text-muted-foreground" />
          <Input value={filter} onChange={(event) => onFilter(event.target.value)} aria-label="筛选文件" placeholder="按文件名过滤…" className="h-7 pl-7 text-caption" />
        </div>
        <Button size="icon-xs" variant="ghost" onClick={onRefresh} aria-label="刷新文件树" title="刷新"><RefreshCw className="size-3.5" /></Button>
        <Button size="icon-xs" variant="ghost" disabled={indexing} onClick={onBuildCodeIndex} aria-label="重建代码索引" title="重建代码索引（供代码检索/符号工具使用）">
          <Database className={cn('size-3.5', indexing && 'animate-pulse text-muted-foreground')} />
        </Button>
        <Button size="icon-xs" variant="ghost" disabled={docIndexing} onClick={onBuildDocIndex} aria-label="建立文档索引" title="建立/更新文档索引（供 PDF/DOCX/XLSX 检索与页码引用使用）">
          <FileSearch className={cn('size-3.5', docIndexing && 'animate-pulse text-muted-foreground')} />
        </Button>
        <Button size="icon-xs" variant="ghost" aria-pressed={docSearchOpen} onClick={onToggleDocSearch} aria-label="文档内容检索" title="在已建索引的 PDF/DOCX/XLSX/MD/TXT 里搜内容与页码">
          <Search className={cn('size-3.5', docSearchOpen && 'text-foreground')} />
        </Button>
        <Button size="icon-xs" variant="ghost" aria-pressed={showIgnored} onClick={onToggleIgnored} aria-label={showIgnored ? '隐藏忽略项' : '显示忽略项'} title="显示忽略项">
          <MoreHorizontal className={cn('size-3.5', showIgnored && 'text-foreground')} />
        </Button>
      </div>

      {docSearchOpen && (
        <DocSearchPanel
          query={docQuery}
          onQueryChange={onDocQuery}
          onSearch={onSearchDocs}
          onClose={onCloseDocSearch}
          result={docSearchResult}
          onOpenHit={onOpenDocHit}
          status={docStatus}
        />
      )}
    </>
  )
}
