/**
 * FileTree — 工作区文件树（P1）。
 *
 * 只加载用户展开的目录，避免一次遍历整棵仓库；键盘遵循文件树惯例：
 * ↑↓ 移动，→ 展开/进入，← 折叠/回父级，Enter 打开，Backspace 回父级。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
import { ChevronRight, File, FileCode2, FileText, Folder, FolderOpen, Image as ImageIcon, Loader2 } from 'lucide-react'

import { extOf, formatBytes } from '@/lib/fileMeta'
import { api } from '@/api'
import { cn } from '@/lib/utils'
import type { WorkspaceRoot, WorkspaceTreeEntry } from '@/types/workspace'
import { ancestorsOf, buildTreeRows, filterTreeRows, parentPath, resolveTreeKey, windowRange, type TreeRow } from './fileTreeModel'

interface NodeState {
  entries: WorkspaceTreeEntry[]
  truncated?: boolean
  loading?: boolean
  error?: string
}

interface FileTreeProps {
  root: WorkspaceRoot
  showIgnored: boolean
  filter: string
  refreshToken: number
  currentPath: string
  revealPath: { path: string; token: number } | null
  /** 保存/重新加载后只更新对应文件行的 size/mtime，不重载整棵树。 */
  statPatch?: { path: string; size: number; mtime: number; token: number } | null
  onOpenFile: (entry: WorkspaceTreeEntry) => void
  onContextMenu: (entry: WorkspaceTreeEntry, event: ReactMouseEvent) => void
}

const CODE_EXT = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'css', 'scss', 'html', 'py', 'go', 'rs', 'sh', 'bash', 'yml', 'yaml', 'toml', 'sql'])
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'svg'])

function iconOf(entry: WorkspaceTreeEntry) {
  if (entry.type === 'dir') return <Folder className="size-3.5 shrink-0 text-muted-foreground" />
  if (IMAGE_EXT.has(extOf(entry.name))) return <ImageIcon className="size-3.5 shrink-0 text-muted-foreground" />
  if (CODE_EXT.has(extOf(entry.name))) return <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" />
  if (entry.type === 'file') return <FileText className="size-3.5 shrink-0 text-muted-foreground" />
  return <File className="size-3.5 shrink-0 text-muted-foreground" />
}

export function FileTree({ root, showIgnored, filter, refreshToken, currentPath, revealPath, statPatch, onOpenFile, onContextMenu }: FileTreeProps) {
  const [nodes, setNodes] = useState<Record<string, NodeState>>({})
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [focusedPath, setFocusedPath] = useState('')
  const [activePath, setActivePath] = useState('')
  const treeRef = useRef<HTMLDivElement>(null)
  const nodesRef = useRef(nodes)
  nodesRef.current = nodes
  const loadEpochRef = useRef(0)
  const loadSeqRef = useRef<Map<string, number>>(new Map())

  useEffect(() => {
    if (!statPatch) return
    setNodes((current) => {
      let changed = false
      const next: Record<string, NodeState> = { ...current }
      for (const [key, state] of Object.entries(current)) {
        if (!state.entries.some((entry) => entry.path === statPatch.path)) continue
        next[key] = {
          ...state,
          entries: state.entries.map((entry) => entry.path === statPatch.path
            ? { ...entry, size: statPatch.size, mtime: statPatch.mtime }
            : entry),
        }
        changed = true
      }
      return changed ? next : current
    })
  }, [statPatch])

  const loadDir = useCallback(async (path: string) => {
    const epoch = loadEpochRef.current
    const seq = (loadSeqRef.current.get(path) ?? 0) + 1
    loadSeqRef.current.set(path, seq)
    const stale = () => epoch !== loadEpochRef.current || seq !== loadSeqRef.current.get(path)
    setNodes((current) => ({ ...current, [path]: { ...(current[path] ?? { entries: [] }), loading: true, error: undefined } }))
    try {
      const result = await api.workspaceTree(root.id, path, showIgnored)
      if (stale()) return
      setNodes((current) => ({ ...current, [path]: { entries: result.entries, truncated: result.truncated } }))
    } catch (error) {
      if (stale()) return
      setNodes((current) => ({
        ...current,
        [path]: {
          entries: current[path]?.entries ?? [],
          error: error instanceof Error ? error.message : String(error),
        },
      }))
    }
  }, [root.id, showIgnored])

  useEffect(() => {
    loadEpochRef.current += 1
    loadSeqRef.current.clear()
    setNodes({})
    setExpanded(new Set())
    setFocusedPath('')
    void loadDir('')
  }, [loadDir, refreshToken])

  const toggleDir = useCallback((path: string) => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(path)) {
        next.delete(path)
      } else {
        next.add(path)
        if (!nodes[path]) void loadDir(path)
      }
      return next
    })
  }, [loadDir, nodes])

  const rows = useMemo(() => buildTreeRows(nodes, expanded), [expanded, nodes])
  const query = filter.trim()
  const search = useMemo(() => ({ query, rootId: root.id, showIgnored, refreshToken }), [query, root.id, showIgnored, refreshToken])
  const [searchResult, setSearchResult] = useState<
    { search: typeof search; rows: TreeRow[]; truncated: boolean } | { search: typeof search; error: string } | null
  >(null)
  const currentResult = query.length >= 2 && searchResult?.search === search ? searchResult : null
  const remoteRows = currentResult && 'rows' in currentResult ? currentResult.rows : null
  const searching = query.length >= 2 && !currentResult
  const searchError = currentResult && 'error' in currentResult ? currentResult.error : ''
  const searchTruncated = currentResult && 'truncated' in currentResult && currentResult.truncated
  const visibleRows = useMemo(() => filterTreeRows(rows, query), [query, rows])
  const displayRows = remoteRows ?? visibleRows

  // ── 窗口化渲染：行高固定，超过阈值时只渲染视口附近的行 ──
  const ROW_HEIGHT = 28
  const OVERSCAN = 8
  const VIRTUAL_THRESHOLD = 200
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportH, setViewportH] = useState(0)
  const rafRef = useRef<number | null>(null)

  const onScroll = (event: ReactMouseEvent<HTMLDivElement>) => {
    const top = event.currentTarget.scrollTop
    if (rafRef.current !== null) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null
      setScrollTop(top)
    })
  }

  useEffect(() => {
    const el = treeRef.current
    if (!el) return
    const measure = () => setViewportH(el.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const range = windowRange(displayRows.length, scrollTop, viewportH, ROW_HEIGHT, OVERSCAN, VIRTUAL_THRESHOLD)
  const hasRowErrors = displayRows.some((row) => nodes[row.entry.path]?.error)
  const useVirtual = range !== null && !hasRowErrors
  const windowStart = range?.start ?? 0
  const windowEnd = range?.end ?? displayRows.length
  const windowRows = useMemo(() => displayRows.slice(windowStart, windowEnd), [displayRows, windowStart, windowEnd])

  // 键盘/面包屑把焦点移到窗口外时，滚动到视口中央
  useEffect(() => {
    if (!useVirtual) return
    const index = displayRows.findIndex((row) => row.entry.path === focusedPath)
    if (index < 0) return
    const el = treeRef.current
    if (!el) return
    const top = index * ROW_HEIGHT - el.clientHeight / 2
    el.scrollTop = Math.max(0, Math.min(top, el.scrollHeight - el.clientHeight))
  }, [focusedPath, displayRows, useVirtual])

  useEffect(() => {
    if (search.query.length < 2) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      const timeout = setTimeout(() => {
        controller.abort()
        setSearchResult({ search, error: '文件搜索超时，请重试' })
      }, 30_000)
      void api.workspaceSearch(search.rootId, search.query, search.showIgnored, controller.signal)
        .then((result) => {
          if (controller.signal.aborted) return
          setSearchResult({ search, rows: result.entries.map((entry) => ({ entry, depth: 0 })), truncated: result.truncated })
        })
        .catch((error) => {
          if (controller.signal.aborted) return
          setSearchResult({ search, error: error instanceof Error ? error.message : String(error) })
        })
        .finally(() => clearTimeout(timeout))
      controller.signal.addEventListener('abort', () => clearTimeout(timeout), { once: true })
    }, 220)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [search])

  useEffect(() => {
    if (!focusedPath && displayRows[0]) setFocusedPath(displayRows[0].entry.path)
  }, [focusedPath, displayRows])

  useEffect(() => {
    setActivePath(currentPath)
    if (currentPath) setFocusedPath(currentPath)
  }, [currentPath])

  // 面包屑点击目录/文件：展开祖先目录并聚焦目标，不改变当前打开的预览。
  useEffect(() => {
    if (!revealPath) return
    if (!revealPath.path) {
      setExpanded(new Set())
      setFocusedPath('')
      return
    }
    const ancestors = ancestorsOf(revealPath.path)
    setExpanded((current) => {
      const next = new Set(current)
      for (const ancestor of ancestors) next.add(ancestor)
      return next
    })
    for (const ancestor of ancestors) {
      if (!nodesRef.current[ancestor]) void loadDir(ancestor)
    }
    setFocusedPath(revealPath.path)
  }, [loadDir, revealPath])

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const action = resolveTreeKey(displayRows, focusedPath, event.key, expanded)
    if (action.type === 'none') return
    event.preventDefault()
    if (action.type === 'move') setFocusedPath(action.path)
    else if (action.type === 'toggle') toggleDir(action.path)
    else if (action.type === 'open') {
      setActivePath(action.entry.path)
      onOpenFile(action.entry)
    }
  }

  const rootNode = nodes['']

  const renderRow = ({ entry, depth }: TreeRow) => {
    const isDir = entry.type === 'dir'
    const isOpen = isDir && expanded.has(entry.path)
    const isFocused = entry.path === focusedPath
    const isActive = entry.path === activePath
    const node = nodes[entry.path]
    return (
      <div key={entry.path}>
        <button
          type="button"
          role="treeitem"
          aria-expanded={isDir ? isOpen : undefined}
          aria-selected={isActive}
          className={cn(
            'flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-caption',
            isFocused && 'bg-accent/70 text-foreground',
            isActive && !isFocused && 'bg-accent/40 text-foreground',
            !isFocused && !isActive && 'text-muted-foreground hover:bg-accent/30 hover:text-foreground',
          )}
          style={{ paddingLeft: 8 + depth * 12 } as CSSProperties}
          onClick={() => {
            setFocusedPath(entry.path)
            if (isDir) toggleDir(entry.path)
            else { setActivePath(entry.path); onOpenFile(entry) }
          }}
          onContextMenu={(event) => {
            event.preventDefault()
            setFocusedPath(entry.path)
            onContextMenu(entry, event)
          }}
        >
          {isDir ? (
            <>
              <ChevronRight className={cn('size-3 shrink-0 transition-transform duration-fast', isOpen && 'rotate-90')} />
              {isOpen ? <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" /> : iconOf(entry)}
            </>
          ) : iconOf(entry)}
          <span className="min-w-0 flex-1 truncate">
            {entry.name}
            {remoteRows && parentPath(entry.path) && (
              <span className="text-muted-foreground/70"> · {parentPath(entry.path)}</span>
            )}
          </span>
          {entry.type === 'symlink' && <span className="shrink-0 text-micro text-muted-foreground">链接</span>}
          {!isDir && <span className="shrink-0 text-micro tabular-nums text-muted-foreground/70">{formatBytes(entry.size)}</span>}
          {node?.loading && <Loader2 className="size-3 animate-spin text-muted-foreground" />}
        </button>
        {node?.error && <p className="px-3 py-1 text-micro text-destructive" style={{ paddingLeft: 20 + depth * 12 }}>{node.error}</p>}
      </div>
    )
  }

  return (
    <div
      ref={treeRef}
      role="tree"
      tabIndex={0}
      aria-label="工作区文件树"
      className="min-h-0 flex-1 overflow-y-auto scrollbar-thin border-y border-[var(--nd-rule)] bg-[var(--nd-paper)] py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onKeyDown={handleKeyDown}
      onScroll={onScroll}
    >
      {rootNode?.loading && <div className="flex items-center gap-2 px-3 py-2 text-caption text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />加载中…</div>}
      {rootNode?.error && <p className="px-3 py-2 text-caption text-destructive">{rootNode.error}</p>}
      {searching && <div className="flex items-center gap-2 px-3 py-2 text-caption text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />递归搜索中…</div>}
      {searchError && <p className="px-3 py-2 text-caption text-destructive">{searchError}</p>}
      {remoteRows && !searching && !searchError && (
        <p className="px-3 py-1.5 text-micro text-muted-foreground">
          {remoteRows.length > 0 ? `递归搜索：${remoteRows.length} 个文件${searchTruncated ? '（已截断）' : ''}` : '没有匹配的文件'}
        </p>
      )}
      {!rootNode?.loading && !rootNode?.error && !searching && !remoteRows && !searchError && displayRows.length === 0 && (
        <p className="px-3 py-4 text-center text-caption text-muted-foreground">{filter ? '没有匹配的文件' : '空文件夹'}</p>
      )}
      {useVirtual ? (
        <>
          <div style={{ height: windowStart * ROW_HEIGHT }} aria-hidden />
          {windowRows.map(renderRow)}
          <div style={{ height: (displayRows.length - windowEnd) * ROW_HEIGHT }} aria-hidden />
        </>
      ) : (
        displayRows.map(renderRow)
      )}
      {rootNode?.truncated && <p className="px-3 py-2 text-micro text-muted-foreground">仅显示前 2000 项，请用文件名过滤。</p>}
    </div>
  )
}
