/** 文件面板的文档内容检索条：输入、索引状态与命中列表（M3 拆分）。 */
import { FileSearch, RefreshCw, Search, X } from 'lucide-react'
import { useEffect, useRef } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { DocIndexRootStatus, DocSearchHit } from '@/types/workspace'
import type { DocSearchResult } from './useWorkspaceDocSearch'

interface DocSearchPanelProps {
  query: string
  onQueryChange: (value: string) => void
  onSearch: () => void
  onClose: () => void
  result: DocSearchResult
  onOpenHit: (hit: DocSearchHit) => void
  status: DocIndexRootStatus | null
  preparing: boolean
  onPrepare: () => void
}

export function DocSearchPanel({
  query,
  onQueryChange,
  onSearch,
  onClose,
  result,
  onOpenHit,
  status,
  preparing,
  onPrepare,
}: DocSearchPanelProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const searching = result.status === 'searching'
  const hits = result.status === 'ready' ? result.hits : null
  const ready = status?.status === 'ready'
  const busy = preparing
  useEffect(() => { inputRef.current?.focus() }, [])
  const action = ready ? onSearch : onPrepare
  const disabled = busy || searching || (ready && !query.trim())

  return (
    <div className="flex flex-col gap-1.5" onKeyDown={(event) => {
      if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }}>
      <div className="flex items-center gap-1">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2 top-1.5 size-3.5 text-muted-foreground" />
          <Input
            ref={inputRef}
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="输入正文里的一句话或关键词"
            className="h-7 pl-7 text-caption"
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return
              event.preventDefault()
              if (!disabled && query.trim()) action()
            }}
            aria-label="文档内容检索关键词"
          />
        </div>
        <Button size="sm" variant="outline" disabled={disabled} onClick={action}>
          {searching || busy ? <RefreshCw className="size-3.5 animate-spin motion-reduce:animate-none" /> : <Search className="size-3.5" />}
          {ready ? '搜索' : '准备搜索'}
        </Button>
        <Button size="icon-xs" variant="ghost" aria-label="关闭文档检索" onClick={onClose}>
          <X className="size-3.5" />
        </Button>
      </div>
      {ready ? (
        <div className="flex flex-wrap items-center justify-between gap-x-2 text-micro text-muted-foreground">
          <p role="status">{busy ? '正在更新可搜索的文档…' : `可搜索 ${status.fileCount} 份文档`}
            {status.unsupportedCount > 0 ? ` · ${status.unsupportedCount} 个扫描件未识别` : ''}
          </p>
          <Button size="xs" variant="ghost" disabled={busy || searching} onClick={onPrepare}>更新文档</Button>
        </div>
      ) : (
        <p role="status" className="text-micro text-muted-foreground">
          {busy ? '正在读取文档，关键词会留在这里。' : '第一次搜正文，先让 Maxma 读一遍这个文件夹里的文档。'}
        </p>
      )}
      {result.status === 'error' && <p role="alert" className="text-micro text-destructive">{result.message}</p>}
      {hits?.length === 0 && (
        <p role="status" className="text-micro text-muted-foreground">没有匹配的内容。新加入的文件需要先更新索引。</p>
      )}
      {hits && hits.length > 0 && (
        <ul className="max-h-44 overflow-y-auto border-y border-[var(--nd-rule)] bg-[var(--nd-paper)]">
          {hits.map((hit) => (
            <li key={`${hit.chunkId}-${hit.path}`} className="border-b border-border/60 last:border-b-0">
              <button type="button" className="flex w-full items-start gap-2 px-2 py-1.5 text-left hover:bg-accent/40" onClick={() => onOpenHit(hit)} title={hit.path}>
                <FileSearch className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-caption font-medium text-foreground">{hit.relPath}</span>
                    {hit.locatorLabel && <span className="shrink-0 rounded-sm border border-border bg-panel px-2 py-1.5 text-micro text-muted-foreground">{hit.locatorLabel}</span>}
                  </span>
                  <span className="mt-0.5 line-clamp-2 block text-micro text-muted-foreground">{hit.snippet}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
