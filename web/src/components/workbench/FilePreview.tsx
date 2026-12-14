/**
 * FilePreview — 只读文本/Markdown/图片/PDF 预览 + 多文件 tab（P1）。
 *
 * 不把 HTML 注入主 React DOM；HTML 只显示源码。图片/PDF 用 blob URL，
 * 组件卸载或切换 tab 时由父级统一 revoke。代码高亮用轻量 tokenizer，
 * 不引入完整 highlight.js，避免为右侧预览增加启动成本。
 */

import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Copy, ExternalLink, FileWarning, FolderOpen, Pencil, Plus, Save, X } from 'lucide-react'

import { LoadingState } from '@/components/ui/surface'
import { StatusDot } from '@/components/ui/status-dot'
import { extOf, formatBytes } from '@/lib/fileMeta'
import { formatDate } from '@/lib/datetime'
import { Markdown } from '@/components/common/Markdown'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { WorkspaceTreeEntry } from '@/types/workspace'
import { breadcrumbSegments, windowRange } from './fileTreeModel'
import { OfficePreview, type OfficeFormat } from './OfficePreview'

// CodeMirror 只在进入编辑态才加载，避免拖慢聊天主包。
const FileEditor = lazy(() => import('./FileEditor').then((module) => ({ default: module.FileEditor })))

export interface PreviewTab {
  path: string
  name: string
  size: number
  mtime: number
  type: WorkspaceTreeEntry['type']
}

export type PreviewData =
  | { kind: 'loading' }
  | { kind: 'text'; content: string; hash?: string; truncated?: boolean }
  | { kind: 'markdown'; content: string; hash?: string; truncated?: boolean }
  | { kind: 'image'; url: string; size: number; mime: string }
  | { kind: 'pdf'; url: string; size: number }
  | { kind: 'office'; format: OfficeFormat; blob: Blob }
  | { kind: 'binary'; message: string }
  | { kind: 'error'; message: string }

export interface EditorDraft {
  content: string
  original: string
  baseHash: string
  dirty: boolean
  saving: boolean
  error: string
  conflict: boolean
}

interface FilePreviewProps {
  tabs: PreviewTab[]
  activePath: string
  rootLabel: string
  preview: PreviewData | null
  editing: boolean
  draft: EditorDraft | null
  dirtyPaths: Set<string>
  onSelect: (path: string) => void
  onClose: (path: string) => void
  onNavigate: (path: string) => void
  onAddToChat: (tab: PreviewTab) => void
  onReveal: (tab: PreviewTab) => void
  onCopyPath: (tab: PreviewTab) => void
  onOpenExternal?: (tab: PreviewTab) => void
  onToggleEdit: () => void
  onChangeDraft: (content: string) => void
  onSave: () => void
  onReload: () => void
}

const LANGS = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'css', 'scss', 'html', 'py', 'go', 'rs', 'sh', 'bash', 'yml', 'yaml', 'toml', 'sql', 'md'])

const KEYWORDS = new Set([
  'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'delete',
  'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'from', 'function', 'if',
  'implements', 'import', 'in', 'instanceof', 'interface', 'let', 'new', 'null', 'of', 'return',
  'static', 'super', 'switch', 'this', 'throw', 'true', 'try', 'type', 'typeof', 'undefined',
  'var', 'void', 'while', 'with', 'yield', 'def', 'elif', 'except', 'lambda', 'None', 'True',
  'False', 'pass', 'raise', 'and', 'or', 'not', 'fn', 'pub', 'match', 'mut', 'impl', 'use',
  'struct', 'trait', 'where', 'func', 'package', 'range', 'chan', 'select', 'go', 'defer',
])

/** 正则按 ext 缓存：此前每个可见行都 new RegExp + 拼关键词表，滚动大文件时每帧编译几十次。 */
const TOKEN_PATTERNS = new Map<string, RegExp>()
function tokenPattern(ext: string): RegExp {
  const cached = TOKEN_PATTERNS.get(ext)
  if (cached) return cached
  const allowHashComment = ['py', 'sh', 'bash', 'yml', 'yaml', 'toml'].includes(ext)
  const allowSlashComment = ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'css', 'scss', 'go', 'rs', 'sql'].includes(ext)
  const slashComment = '//.*|/\\*.*?\\*/'
  const hashComment = '#.*'
  const commentPattern = [allowSlashComment ? slashComment : '', allowHashComment ? hashComment : '']
    .filter(Boolean)
    .join('|')
  const keywordPattern = [...KEYWORDS].join('|')
  const pattern = new RegExp(
    (commentPattern ? `(?<comment>${commentPattern})|` : '')
    + `(?<string>"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\`(?:\\\\.|[^\`\\\\])*\`)`
    + `|(?<keyword>\\b(${keywordPattern})\\b)`
    + `|(?<number>\\b\\d+(?:\\.\\d+)?\\b)`,
    'g',
  )
  TOKEN_PATTERNS.set(ext, pattern)
  return pattern
}

function tokenizeLine(line: string, ext: string) {
  const pattern = tokenPattern(ext)
  const parts: Array<{ text: string; cls?: string }> = []
  let last = 0
  for (const match of line.matchAll(pattern)) {
    if (match.index > last) parts.push({ text: line.slice(last, match.index) })
    const cls = match.groups?.comment ? 'hljs-comment'
      : match.groups?.string ? 'hljs-string'
        : match.groups?.keyword ? 'hljs-keyword'
          : 'hljs-number'
    parts.push({ text: match[0], cls })
    last = match.index + match[0].length
  }
  if (last < line.length) parts.push({ text: line.slice(last) })
  return parts
}

const CODE_LINE_H = 20

function CodeView({ content, name }: { content: string; name: string }) {
  const ext = extOf(name)
  const lines = useMemo(() => content.split('\n'), [content])
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(480)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const rafRef = useRef(0)
  const windowed = useMemo(
    () => windowRange(lines.length, scrollTop, viewportHeight, CODE_LINE_H, 24, 200),
    [lines.length, scrollTop, viewportHeight],
  )
  const shown = windowed ? lines.slice(windowed.start, windowed.end) : lines.slice(0, 5000)

  useEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    const measure = () => setViewportHeight(el.clientHeight || 480)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return (
    <div
      ref={scrollerRef}
      className="min-h-0 flex-1 overflow-auto scrollbar-thin border-y border-[var(--nd-rule)] bg-[var(--nd-paper)]"
      onScroll={(e) => {
        if (!windowed) return
        const top = e.currentTarget.scrollTop
        if (rafRef.current) cancelAnimationFrame(rafRef.current)
        rafRef.current = requestAnimationFrame(() => setScrollTop(top))
      }}
    >
      <div className="min-w-max py-2 font-mono text-caption leading-5">
        {windowed && windowed.start > 0 && <div aria-hidden style={{ height: windowed.start * CODE_LINE_H, flexShrink: 0 }} />}
        {shown.map((line, rowIndex) => {
          const index = windowed ? windowed.start + rowIndex : rowIndex
          return (
          <div key={index} className="flex">
            <span className="w-10 shrink-0 select-none border-r border-border/60 pr-2 text-right tabular-nums text-muted-foreground/60">{index + 1}</span>
            <code className="md-code block whitespace-pre pl-3 pr-3 text-foreground">
              {LANGS.has(ext) ? tokenizeLine(line, ext).map((part, partIndex) => (
                part.cls ? <span key={partIndex} className={part.cls}>{part.text}</span> : <span key={partIndex}>{part.text}</span>
              )) : line}
            </code>
          </div>
          )
        })}
        {windowed && windowed.end < lines.length && <div aria-hidden style={{ height: (lines.length - windowed.end) * CODE_LINE_H, flexShrink: 0 }} />}
      </div>
      {!windowed && lines.length > shown.length && <p className="border-t border-border px-3 py-2 text-caption text-muted-foreground">仅显示前 5000 行，共 {lines.length} 行。</p>}
    </div>
  )
}

function PreviewBody({
  tab,
  preview,
  editing,
  draft,
  onChangeDraft,
  onSave,
  onOpenExternal,
}: {
  tab: PreviewTab
  preview: PreviewData | null
  editing: boolean
  draft: EditorDraft | null
  onChangeDraft: (content: string) => void
  onSave: () => void
  onOpenExternal?: (tab: PreviewTab) => void
}) {
  if (!preview || preview.kind === 'loading') {
    return <LoadingState label="加载中…" className="flex-1 justify-center text-caption" />
  }
  if (preview.kind === 'error') {
    return <div className="flex flex-1 items-center gap-2 p-4 text-caption text-destructive"><FileWarning className="size-4 shrink-0" />{preview.message}</div>
  }
  if (preview.kind === 'binary') {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
        <FileWarning className="size-6 text-muted-foreground" />
        <p className="text-caption text-muted-foreground">{preview.message}</p>
        <p className="text-micro text-muted-foreground">{formatBytes(tab.size)} · {formatDate(tab.mtime)}</p>
      </div>
    )
  }
  if (preview.kind === 'image') {
    return <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto scrollbar-thin p-3"><img src={preview.url} alt={tab.name} className="max-h-full max-w-full object-contain" /></div>
  }
  if (preview.kind === 'pdf') {
    return <iframe src={preview.url} title={tab.name} className="min-h-0 flex-1 border-y border-[var(--nd-rule)] bg-[var(--nd-paper)]" />
  }
  if (preview.kind === 'office') {
    return <OfficePreview format={preview.format} blob={preview.blob} name={tab.name} />
  }
  if (editing && draft && !preview.truncated) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-1">
        {extOf(tab.name) === 'html' || extOf(tab.name) === 'htm' ? (
          <div className="rounded-md border border-border bg-accent/30 px-2 py-1.5 text-caption text-muted-foreground">编辑 HTML 源码；保存后仍需从文件面板显式用系统浏览器打开，不会注入主界面。</div>
        ) : null}
        <Suspense fallback={<div className="grid min-h-0 flex-1 place-items-center text-xs text-muted-foreground">正在加载编辑器…</div>}>
          <FileEditor path={tab.path} name={tab.name} value={draft.content} onChange={onChangeDraft} onSave={onSave} autoFocus />
        </Suspense>
      </div>
    )
  }
  if (preview.kind === 'markdown') {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin border-y border-[var(--nd-rule)] bg-[var(--nd-paper)] p-3">
        <Markdown content={preview.content} />
        {preview.truncated && <p className="mt-2 text-caption text-muted-foreground">内容过长，仅显示前 2 MiB。</p>}
      </div>
    )
  }
  const isHtml = extOf(tab.name) === 'html' || extOf(tab.name) === 'htm'
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5">
      {isHtml && (
        <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-accent/30 px-2 py-1.5 text-caption text-muted-foreground">
          <span>HTML 仅显示源码，不注入主界面。</span>
          {onOpenExternal && <Button variant="ghost" size="xs" onClick={() => onOpenExternal(tab)}><ExternalLink className="mr-1 size-3" />系统打开</Button>}
        </div>
      )}
      <CodeView content={preview.content} name={tab.name} />
      {preview.truncated && <p className="text-caption text-muted-foreground">内容过长，仅显示前 2 MiB。</p>}
    </div>
  )
}

export function FilePreview({
  tabs,
  activePath,
  rootLabel,
  preview,
  editing,
  draft,
  dirtyPaths,
  onSelect,
  onClose,
  onNavigate,
  onAddToChat,
  onReveal,
  onCopyPath,
  onOpenExternal,
  onToggleEdit,
  onChangeDraft,
  onSave,
  onReload,
}: FilePreviewProps) {
  const active = tabs.find((tab) => tab.path === activePath) ?? null
  if (!active) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 border-y border-dashed border-[var(--nd-rule)] p-6 text-center">
        <FolderOpen className="size-6 text-muted-foreground" />
        <p className="text-caption text-muted-foreground">从左侧文件树选一个文件；文本文件可编辑。</p>
      </div>
    )
  }
  const editable = Boolean(preview && (preview.kind === 'text' || preview.kind === 'markdown') && !preview.truncated)
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5">
      <div className="flex min-h-8 items-center gap-1 overflow-x-auto scrollbar-thin border-b border-border pb-2">
        {tabs.map((tab) => (
          <span key={tab.path} className={cn('flex shrink-0 items-center border-b-2 border-transparent text-caption', tab.path === activePath ? 'border-brand text-foreground' : 'text-muted-foreground')}>
            <button type="button" className="max-w-40 truncate px-2 py-1 text-left" title={tab.path} onClick={() => onSelect(tab.path)}>
              {dirtyPaths.has(tab.path) && <StatusDot className="mr-1" tone="primary" label="有未保存修改" />}
              {tab.name}
            </button>
            <button type="button" className="px-1 py-1 hover:text-foreground" aria-label={`关闭 ${tab.name}`} onClick={() => onClose(tab.path)}><X className="size-3" /></button>
          </span>
        ))}
      </div>
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <nav aria-label="文件路径" title={active.path} className="flex min-w-0 items-center gap-1 overflow-hidden text-micro text-muted-foreground">
            <button type="button" className="shrink-0 hover:text-foreground" onClick={() => onNavigate('')}>{rootLabel}</button>
            {breadcrumbSegments(active.path).map((segment) => (
              <span key={segment.path} className="flex min-w-0 shrink items-center gap-1">
                <span className="shrink-0 opacity-50">/</span>
                {segment.last ? (
                  <span className="truncate text-foreground">{segment.name}</span>
                ) : (
                  <button type="button" className="max-w-[6rem] truncate hover:text-foreground" onClick={() => onNavigate(segment.path)}>{segment.name}</button>
                )}
              </span>
            ))}
          </nav>
          <p className="text-micro text-muted-foreground">
            {formatBytes(active.size)} · {formatDate(active.mtime)}
            {draft?.dirty ? ' · 未保存' : ''}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {editable && (
            <Button variant={editing ? 'secondary' : 'ghost'} size="xs" aria-pressed={editing} onClick={onToggleEdit}>
              <Pencil className="mr-1 size-3.5" />{editing ? '预览' : '编辑'}
            </Button>
          )}
          {editing && (
            <Button variant="ghost" size="icon-xs" aria-label="保存文件" title="保存（Ctrl+S）" disabled={!draft?.dirty || draft.saving} onClick={onSave}>
              <Save className="size-3.5" />
            </Button>
          )}
          <Button variant="ghost" size="icon-xs" aria-label="加入对话" title="加入对话" onClick={() => onAddToChat(active)}><Plus className="size-3.5" /></Button>
          <Button variant="ghost" size="icon-xs" aria-label="复制相对路径" title="复制相对路径" onClick={() => onCopyPath(active)}><Copy className="size-3.5" /></Button>
          <Button variant="ghost" size="icon-xs" aria-label="在资源管理器显示" title="在资源管理器显示" onClick={() => onReveal(active)}><FolderOpen className="size-3.5" /></Button>
        </div>
      </div>
      {draft?.error && (
        <div className="flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-caption text-destructive">
          <span className="min-w-0 flex-1">{draft.error}</span>
          {draft.conflict && <Button variant="ghost" size="xs" onClick={onReload}>重新加载</Button>}
        </div>
      )}
      <PreviewBody
        tab={active}
        preview={preview}
        editing={editing}
        draft={draft}
        onChangeDraft={onChangeDraft}
        onSave={onSave}
        onOpenExternal={onOpenExternal}
      />
    </div>
  )
}
