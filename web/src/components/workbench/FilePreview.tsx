/**
 * FilePreview — 只读文本/Markdown/图片/PDF 预览 + 多文件 tab（P1）。
 *
 * 不把 HTML 注入主 React DOM；HTML 只显示源码。图片/PDF 用 blob URL，
 * 组件卸载或切换 tab 时由父级统一 revoke。代码高亮用轻量 tokenizer，
 * 不引入完整 highlight.js，避免为右侧预览增加启动成本。
 */

import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Check, Copy, Ellipsis, ExternalLink, FileWarning, FolderOpen, LibraryBig, Loader2, Maximize2, PanelRight, Pencil, Plus, Save, X } from 'lucide-react'

import { LoadingState } from '@/components/ui/surface'
import { useDelayedFlag } from '@/hooks/useDelayedFlag'
import { StatusDot } from '@/components/ui/status-dot'
import { extOf, formatBytes } from '@/lib/fileMeta'
import { formatDate } from '@/lib/datetime'
import { Markdown } from '@/components/common/Markdown'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import type { WorkspaceTreeEntry, WorkspaceSheetPreview } from '@/types/workspace'
import { breadcrumbSegments, windowRange } from './fileTreeModel'
import { OfficePreview, XlsxPreview, type OfficeFormat, type OfficeSelection } from './OfficePreview'
import { PdfPreview, type PdfPageRequest, type PdfSelection } from './PdfPreview'
import { AnnotationComposer } from './AnnotationComposer'
import { AnnotationTray } from './AnnotationTray'
import { annotationToContextItem, type AnnotationTarget } from '@/context/annotations'
import { normalizeContextItem } from '@/context/contextItems'
import { emitContextItem } from '@/context/contextBus'
import { useAnnotationStore } from '@/stores/annotations'
import { joinAbsolute } from './workspaceFiles'
import { OfficeSelectionEdit } from './OfficeSelectionEdit'
import { evidenceApi } from '@/api/evidence'
import { api, request } from '@/api'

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
  | { kind: 'pdf'; url: string; blob: Blob; size: number }
  | { kind: 'office'; format: Exclude<OfficeFormat, 'xlsx'>; blob: Blob }
  | { kind: 'xlsx'; sheet: WorkspaceSheetPreview; focusedCell?: string }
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
  sessionId?: string
  rootId?: string
  rootPath?: string
  preview: PreviewData | null
  pdfPageRequest?: PdfPageRequest
  editing: boolean
  draft: EditorDraft | null
  dirtyPaths: Set<string>
  reading?: boolean
  comparing?: boolean
  canCompare?: boolean
  onBackToFiles?: () => void
  onToggleReading?: () => void
  onSelect: (path: string) => void
  onClose: (path: string) => void
  onNavigate: (path: string) => void
  onAddToChat: (tab: PreviewTab) => void
  onSaveAsset?: (tab: PreviewTab) => void
  onViewSavedAsset?: () => void
  onReveal: (tab: PreviewTab) => void
  onCopyPath: (tab: PreviewTab) => void
  onOpenExternal?: (tab: PreviewTab) => void
  onOfficeSelection?: (selection: OfficeSelection) => void
  onRevealChat?: () => void
  onRefreshPreview: (tab: PreviewTab, selection?: OfficeSelection) => void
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
  rootId,
  preview,
  editing,
  draft,
  onChangeDraft,
  onSave,
  onOpenExternal,
  onOfficeSelection,
  onOfficeSelectionClear,
  onPdfSelection,
  pdfPageRequest,
}: {
  tab: PreviewTab
  rootId?: string
  preview: PreviewData | null
  editing: boolean
  draft: EditorDraft | null
  onChangeDraft: (content: string) => void
  onSave: () => void
  onOpenExternal?: (tab: PreviewTab) => void
  onOfficeSelection?: (selection: OfficeSelection) => void
  onOfficeSelectionClear?: () => void
  onPdfSelection?: (selection: PdfSelection) => void
  pdfPageRequest?: PdfPageRequest
}) {
  const loading = !preview || preview.kind === 'loading'
  const showLoading = useDelayedFlag(loading, 150)
  if (loading) {
    return showLoading
      ? <LoadingState label="加载中…" className="flex-1 justify-center text-caption" />
      : <div className="min-h-0 flex-1" aria-busy="true" />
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
    return <PdfPreview blob={preview.blob} name={tab.name} onSelection={onPdfSelection} pageRequest={pdfPageRequest} />
  }
  if (preview.kind === 'office') {
    return <OfficePreview format={preview.format} blob={preview.blob} name={tab.name} onSelection={onOfficeSelection} />
  }
  if (preview.kind === 'xlsx' && rootId) return <XlsxPreview key={preview.sheet.version} initial={preview.sheet} initialCell={preview.focusedCell}
    loadSheet={(sheet, start) => api.workspaceSheet(rootId, tab.path, { sheet, start, version: preview.sheet.version })}
    onSelection={onOfficeSelection} onSelectionClear={onOfficeSelectionClear} />
  if (preview.kind === 'xlsx') return null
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

type AnnotationDraft = {
  target: AnnotationTarget
  location?: string
  reference?:
    | { kind: 'office'; selection: OfficeSelection }
    | { kind: 'pdf'; selection: PdfSelection }
}

async function blobHash(blob: Blob): Promise<string | undefined> {
  try {
    if (typeof crypto === 'undefined' || !crypto.subtle) return undefined
    const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
    const view = new DataView(digest)
    let hex = ''
    for (let index = 0; index < view.byteLength; index += 1) hex += view.getUint8(index).toString(16).padStart(2, '0')
    return hex
  } catch {
    return undefined
  }
}

function officeSelectionMeta(selection: OfficeSelection): Record<string, string | number> {
  const meta: Record<string, string | number> = {}
  if (selection.slide) meta['幻灯片'] = `第 ${selection.slide} 页`
  if (selection.sheet) meta['工作表'] = selection.sheet
  if (selection.cell) meta['单元格'] = selection.cell
  if (selection.paragraph) meta['段落'] = `第 ${selection.paragraph} 段`
  return meta
}

function officeSelectionLocation(selection: OfficeSelection): string | undefined {
  if (selection.cell) return `${selection.sheet ?? '工作表'} · ${selection.cell}`
  if (selection.slide) return `第 ${selection.slide} 页`
  if (selection.paragraph) return `第 ${selection.paragraph} 段`
  return undefined
}

export function FilePreview({
  tabs,
  activePath,
  rootLabel,
  sessionId,
  rootId,
  rootPath,
  preview,
  pdfPageRequest,
  editing,
  draft,
  dirtyPaths,
  reading,
  comparing,
  canCompare,
  onBackToFiles,
  onToggleReading,
  onSelect,
  onClose,
  onNavigate,
  onAddToChat,
  onSaveAsset,
  onViewSavedAsset,
  onReveal,
  onCopyPath,
  onOpenExternal,
  onOfficeSelection,
  onRevealChat,
  onRefreshPreview,
  onToggleEdit,
  onChangeDraft,
  onSave,
  onReload,
}: FilePreviewProps) {
  const active = tabs.find((tab) => tab.path === activePath) ?? null
  const [annotationDraft, setAnnotationDraft] = useState<AnnotationDraft | null>(null)
  const [rebindingId, setRebindingId] = useState<string | null>(null)
  const [blobVersion, setBlobVersion] = useState('')
  const [officeEditing, setOfficeEditing] = useState(false)
  const [selectionNotice, setSelectionNotice] = useState<{ text: string; error?: boolean } | null>(null)
  const [officeUndo, setOfficeUndo] = useState<{ sessionId: string; rootId: string; path: string; token: string; selection: OfficeSelection } | null>(null)
  const [undoingOffice, setUndoingOffice] = useState(false)
  const currentFile = useRef({ sessionId, rootId, activePath })
  currentFile.current = { sessionId, rootId, activePath }
  const [savingPdf, setSavingPdf] = useState<AnnotationDraft | null>(null)
  const pdfRequest = useRef<AnnotationDraft | null>(null)
  const selectionRef = useRef(annotationDraft)
  selectionRef.current = annotationDraft
  const fileHashRef = useRef<string | undefined>(undefined)
  const blob = preview?.kind === 'office' || preview?.kind === 'pdf' ? preview.blob : null
  const sheetVersion = preview?.kind === 'xlsx' ? preview.sheet.version : ''
  const version = sheetVersion || blobVersion
  const annotationFilter = useMemo(() => ({ path: activePath, rootId }), [activePath, rootId])

  useEffect(() => {
    let alive = true
    fileHashRef.current = sheetVersion ? sheetVersion.slice(0, 32) : undefined
    setBlobVersion('')
    if (sheetVersion && rootId && activePath) useAnnotationStore.getState().markFileChanged(rootId, activePath, sheetVersion.slice(0, 32))
    if (!blob) return
    void blobHash(blob).then((hash) => {
      if (!alive || !hash) return
      fileHashRef.current = hash.slice(0, 32)
      setBlobVersion(hash)
      if (rootId && activePath) useAnnotationStore.getState().markFileChanged(rootId, activePath, hash.slice(0, 32))
    })
    return () => { alive = false }
  }, [blob, sheetVersion, rootId, activePath])

  useEffect(() => {
    setAnnotationDraft(null)
    setRebindingId(null)
    setOfficeEditing(false)
  }, [activePath, rootId, sessionId, blob, sheetVersion])

  useEffect(() => { setSelectionNotice(null) }, [activePath, rootId, sessionId])

  async function undoOfficeEdit() {
    if (!officeUndo || undoingOffice || !active) return
    const { token, sessionId: sid, rootId: root, path, selection } = officeUndo
    const stillOpen = () => currentFile.current.sessionId === sid && currentFile.current.rootId === root && currentFile.current.activePath === path
    setUndoingOffice(true)
    try {
      await request(`/sessions/${encodeURIComponent(sid)}/office-selection/restore`, {
        method: 'POST', body: JSON.stringify({ token }),
      })
      setOfficeUndo((undo) => undo?.token === token ? null : undo)
      onRefreshPreview(active, selection)
      if (stillOpen()) setSelectionNotice({ text: '已恢复修改前的文件版本' })
    } catch (error) {
      if (stillOpen()) setSelectionNotice({ text: (error as Error).message, error: true })
    } finally {
      setUndoingOffice(false)
    }
  }

  function buildOfficeDraft(selection: OfficeSelection): AnnotationDraft | null {
    if (!active || (preview?.kind !== 'office' && preview?.kind !== 'xlsx') || !selection.text.trim()) return null
    const location = officeSelectionLocation(selection)
    return {
      target: {
        surface: 'office',
        label: `${active.name}${location ? ` · ${location}` : ' · 选区'}`,
        path: active.path,
        format: preview.kind === 'xlsx' ? 'xlsx' : preview.format,
        ...(rootId ? { rootId } : {}),
        ...(fileHashRef.current ? { fileHash: fileHashRef.current } : {}),
        quote: selection.text,
        meta: officeSelectionMeta(selection),
      },
      location,
      reference: { kind: 'office', selection },
    }
  }

  function buildPdfDraft(selection: PdfSelection): AnnotationDraft | null {
    if (!active || preview?.kind !== 'pdf' || !selection.text.trim()) return null
    const meta: Record<string, string | number> = { 页码: `第 ${selection.page} 页` }
    if (selection.rect) {
      meta.x = selection.rect.x
      meta.y = selection.rect.y
      meta.width = selection.rect.width
      meta.height = selection.rect.height
    }
    return {
      target: {
        surface: 'pdf',
        label: `${active.name} · 第 ${selection.page} 页`,
        path: active.path,
        format: 'pdf',
        ...(rootId ? { rootId } : {}),
        ...(fileHashRef.current ? { fileHash: fileHashRef.current } : {}),
        quote: selection.text,
        meta,
      },
      location: `第 ${selection.page} 页`,
      reference: { kind: 'pdf', selection },
    }
  }

  function applyOrRebind(draft: AnnotationDraft | null) {
    if (!draft) return
    setSelectionNotice(null)
    if (rebindingId) {
      useAnnotationStore.getState().rebindAnnotation(sessionId, rebindingId, draft.target)
      setRebindingId(null)
      setAnnotationDraft(null)
      return
    }
    setAnnotationDraft(draft)
  }

  function beginOfficeAnnotation(selection: OfficeSelection) {
    setOfficeEditing(false)
    applyOrRebind(buildOfficeDraft(selection))
  }

  function beginPdfAnnotation(selection: PdfSelection) {
    applyOrRebind(buildPdfDraft(selection))
  }

  function submitAnnotation(comment: string) {
    if (!annotationDraft) return
    const annotation = useAnnotationStore.getState().addAnnotation(sessionId, annotationDraft.target, comment)
    if (!annotation) return
    const item = annotationToContextItem(annotation)
    if (item) emitContextItem(item)
    setAnnotationDraft(null)
  }

  function referenceCurrentSelection() {
    const reference = annotationDraft?.reference
    if (!reference) return
    if (reference.kind === 'office') {
      onOfficeSelection?.(reference.selection)
    } else if (active && rootPath) {
      const item = normalizeContextItem({
        kind: 'office-paragraph',
        label: `${active.name} · 第 ${reference.selection.page} 页`,
        path: joinAbsolute(rootPath, active.path),
        text: reference.selection.text,
        meta: { 页码: `第 ${reference.selection.page} 页` },
      }, sessionId ?? '')
      if (item) {
        emitContextItem(item)
        onRevealChat?.()
      }
    }
    setAnnotationDraft(null)
  }

  async function capturePdf() {
    const draft = annotationDraft
    const reference = draft?.reference
    if (!active || !rootId || !sessionId || !version || !draft || reference?.kind !== 'pdf' || pdfRequest.current === draft) return
    pdfRequest.current = draft
    setSavingPdf(draft)
    setSelectionNotice(null)
    try {
      await evidenceApi.capturePdf(sessionId, { rootId, path: active.path, version, page: reference.selection.page, quote: reference.selection.text })
      if (selectionRef.current === draft) {
        setAnnotationDraft(null)
        setSelectionNotice({ text: '原文已加入本会话证据' })
      }
    } catch (error) {
      if (selectionRef.current === draft) setSelectionNotice({ text: (error as Error).message, error: true })
    } finally {
      if (pdfRequest.current === draft) {
        pdfRequest.current = null
        setSavingPdf(null)
      }
    }
  }

  if (!active) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 border-y border-dashed border-[var(--nd-rule)] p-6 text-center">
        <FolderOpen className="size-6 text-muted-foreground" />
        <p className="text-caption text-muted-foreground">从左侧文件树选一个文件；文本文件可编辑。</p>
      </div>
    )
  }
  const editable = Boolean(preview && (preview.kind === 'text' || preview.kind === 'markdown') && !preview.truncated)
  const reference = annotationDraft?.reference
  const canEditSelection = reference?.kind === 'office' && !reference.selection.readOnly
    && (preview?.kind === 'office' && preview.format === 'docx' && Boolean(reference.selection.paragraphText)
      || preview?.kind === 'xlsx' && Boolean(reference.selection.cell))
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1.5" onKeyDown={(event) => {
      if (event.defaultPrevented || event.repeat || !onToggleReading || !event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey || event.code !== 'KeyR') return
      event.preventDefault()
      onToggleReading()
    }}>
      <div className="flex min-h-8 shrink-0 items-center gap-2 border-b border-border pb-1.5">
        {reading && onBackToFiles && (
          <Button variant="secondary" size="xs" className="shrink-0" data-back-to-files onClick={onBackToFiles}>
            <ArrowLeft aria-hidden /> 文件列表
          </Button>
        )}
        <div aria-label="已打开文件" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scrollbar-thin">
          {tabs.map((tab) => (
            <span key={tab.path} className={cn('flex shrink-0 items-center border-b-2 border-transparent text-caption', tab.path === activePath ? 'border-brand text-foreground' : 'text-muted-foreground')}>
              <button type="button" data-file-preview-tab aria-current={tab.path === activePath} className="max-w-40 truncate px-2 py-1 text-left" title={tab.path} onClick={() => onSelect(tab.path)}>
                {dirtyPaths.has(tab.path) && <StatusDot className="mr-1" tone="primary" label="有未保存修改" />}
                {tab.name}
              </button>
              <button type="button" className="px-1 py-1 hover:text-foreground" aria-label={`关闭 ${tab.name}`} onClick={() => onClose(tab.path)}><X className="size-3" /></button>
            </span>
          ))}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <div className="min-w-0 flex-[1_0_9rem]">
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
        <div className="flex flex-wrap items-center gap-1">
          {onToggleReading && (
            <Button
              variant="outline"
              size="xs"
              aria-keyshortcuts="Alt+Shift+R"
              aria-disabled={reading && !comparing && !canCompare}
              className="aria-disabled:opacity-50"
              title={reading && !comparing && !canCompare ? '扩大窗口后可与对话并排' : '切换阅读布局（Alt+Shift+R）'}
              onClick={onToggleReading}
            >
              {reading && !comparing ? <><PanelRight aria-hidden /> 与对话并排</> : <><Maximize2 aria-hidden /> 专注阅读</>}
            </Button>
          )}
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
          {onViewSavedAsset ? (
            <Button variant="ghost" size="xs" onClick={onViewSavedAsset}>
              <LibraryBig aria-hidden /> 查看资料
            </Button>
          ) : onSaveAsset && (
            <Button variant="ghost" size="xs" title="收藏到资料（跨会话可用）" onClick={() => onSaveAsset(active)}>
              <LibraryBig aria-hidden />收藏到资料
            </Button>
          )}
          <Button variant="secondary" size="xs" title="把文件引用放入输入框" onClick={() => onAddToChat(active)}><Plus aria-hidden />加入对话</Button>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" aria-label="更多文件操作" title="更多文件操作" />}>
              <Ellipsis aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto min-w-36 motion-reduce:animate-none">
              <DropdownMenuItem onClick={() => onCopyPath(active)}><Copy aria-hidden />复制相对路径</DropdownMenuItem>
              <DropdownMenuItem onClick={() => onReveal(active)}><FolderOpen aria-hidden />在资源管理器显示</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {draft?.error && (
        <div className="flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-caption text-destructive">
          <span className="min-w-0 flex-1">{draft.error}</span>
          {draft.conflict && <Button variant="ghost" size="xs" onClick={onReload}>重新加载</Button>}
        </div>
      )}
      {rebindingId && (
        <div className="flex items-center justify-between gap-2 rounded-md border border-link/40 bg-link/10 px-2 py-1.5 text-caption text-foreground">
          <span>请在文档中重新选择批注位置。</span>
          <Button variant="ghost" size="xs" onClick={() => setRebindingId(null)}>取消</Button>
        </div>
      )}
      {selectionNotice && <p role={selectionNotice.error ? 'alert' : 'status'} className={cn('flex min-w-0 items-start gap-1.5 px-1 text-caption', selectionNotice.error ? 'text-destructive' : 'text-muted-foreground')}>
        {!selectionNotice.error && <Check className="size-3.5 shrink-0 text-link" aria-hidden />}
        {selectionNotice.text}
      </p>}
      {officeUndo && officeUndo.sessionId === sessionId && officeUndo.rootId === rootId && officeUndo.path === active.path &&
        <Button size="xs" variant="ghost" disabled={undoingOffice} onClick={() => void undoOfficeEdit()}>
          {undoingOffice ? '恢复中…' : '撤销本次 Office 改稿'}
        </Button>}
      {annotationDraft && !officeEditing && (
        <AnnotationComposer
          title={annotationDraft.target.label}
          location={reference?.kind === 'office' && reference.selection.readOnly ? `${annotationDraft.location} · 只读单元格` : undefined}
          quote={annotationDraft.target.quote}
          onCancel={() => setAnnotationDraft(null)}
          onSubmit={submitAnnotation}
          onReference={referenceCurrentSelection}
          extraActions={sessionId && rootId && version && (canEditSelection
            ? <Button size="xs" variant="outline" onClick={() => setOfficeEditing(true)}>Pi 局部改稿</Button>
            : reference?.kind === 'pdf' ? <Button size="xs" variant="outline" disabled={savingPdf === annotationDraft} onClick={() => void capturePdf()}>
              {savingPdf === annotationDraft ? <><Loader2 className="size-3 animate-spin" aria-hidden />正在保存原文…</> : '保存 PDF 原文'}
            </Button> : null)}
        />
      )}
      {reading && sessionId && rootId && !annotationDraft && !selectionNotice && !officeUndo && !rebindingId && (
        preview?.kind === 'xlsx' || preview?.kind === 'pdf' || preview?.kind === 'office' ? (
          <p className="px-1 text-caption text-muted-foreground">
            {preview.kind === 'xlsx'
              ? '点击单元格可引用或局部改稿。'
              : preview.kind === 'office' && preview.format === 'docx'
                ? '选中文字可引用，选中段落可局部改稿。'
                : '选中文字可引用到对话。'}
          </p>
        ) : null
      )}
      {officeEditing && canEditSelection && reference?.kind === 'office' && sessionId && rootId && version && (
        <OfficeSelectionEdit sessionId={sessionId} rootId={rootId} path={active.path} version={version} selection={reference.selection}
          word={preview?.kind === 'office' && preview.format === 'docx'} close={() => setOfficeEditing(false)}
          saved={(token) => {
            setOfficeUndo(token ? { sessionId, rootId, path: active.path, token, selection: reference.selection } : null)
            const sameSelection = selectionRef.current === annotationDraft
            if (sameSelection) {
              setOfficeEditing(false)
              setAnnotationDraft(null)
              setSelectionNotice({ text: preview?.kind === 'xlsx' && annotationDraft?.location ? `已写入 ${annotationDraft.location}` : '选中段落已写入' })
            }
            onRefreshPreview(active, sameSelection ? reference.selection : undefined)
          }} />
      )}
      <AnnotationTray
        sessionId={sessionId}
        filter={annotationFilter}
        title="文件批注"
        onRebind={(annotation) => {
          setAnnotationDraft(null)
          setRebindingId(annotation.id)
        }}
      />
      <div
        key={`${active.path}:${preview?.kind ?? 'loading'}`}
        className="content-swap-in flex min-h-0 flex-1 flex-col"
      >
        <PreviewBody
          tab={active}
          rootId={rootId}
          preview={preview}
          editing={editing}
          draft={draft}
          onChangeDraft={onChangeDraft}
          onSave={onSave}
          onOpenExternal={onOpenExternal}
          onOfficeSelection={beginOfficeAnnotation}
          onOfficeSelectionClear={() => { setAnnotationDraft(null); setOfficeEditing(false) }}
          onPdfSelection={beginPdfAnnotation}
          pdfPageRequest={pdfPageRequest}
        />
      </div>
    </div>
  )
}
