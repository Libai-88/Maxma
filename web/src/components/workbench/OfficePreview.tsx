/**
 * OfficePreview — 工作台里的 DOCX / XLSX / PPTX 只读预览。
 *
 * 渲染库全部动态加载：只有用户真的打开 Office 文件时才拉取对应 chunk，
 * 不拖慢聊天首屏。所有内容来自本地工作区 blob，不做服务端 HTML 转换，
 * 也不把用户文档内容拼进主 React 字符串。
 */

import { ChevronLeft, ChevronRight, FileWarning, Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import type { WorkspaceSheetPreview } from '@/types/workspace'

export type OfficeFormat = 'docx' | 'xlsx' | 'pptx'

export type OfficeSelection = {
  text: string
  slide?: number
  sheet?: string
  cell?: string
  paragraph?: number
  paragraphText?: string
  readOnly?: boolean
}

interface OfficePreviewProps {
  format: OfficeFormat
  blob: Blob
  name: string
  /** 用户在当前只读预览里选了一段文本/点了一个单元格；用于结构化选改，不直接修改文件。 */
  onSelection?: (selection: OfficeSelection) => void
}

function columnLetter(index: number): string {
  let value = index + 1
  let name = ''
  while (value > 0) {
    const remainder = (value - 1) % 26
    name = String.fromCharCode(65 + remainder) + name
    value = Math.floor((value - 1) / 26)
  }
  return name
}

function docxParagraphIndex(host: HTMLElement, node: Node | null): number | undefined {
  if (!node) return undefined
  const element = node instanceof Element ? node : node.parentElement
  const block = element?.closest('p')
  if (!block || !host.contains(block)) return undefined
  const paragraphs = Array.from(host.querySelectorAll('p'))
  const index = paragraphs.indexOf(block as HTMLParagraphElement)
  return index >= 0 ? index + 1 : undefined
}

export function XlsxPreview({ initial, initialCell, loadSheet, onSelection, onSelectionClear }: {
  initial: WorkspaceSheetPreview; loadSheet: (sheet: string, start: number) => Promise<WorkspaceSheetPreview>
  initialCell?: string
  onSelection?: (selection: OfficeSelection) => void; onSelectionClear?: () => void
}) {
  const [view, setView] = useState(initial)
  const [selected, setSelected] = useState(initialCell ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const scroll = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const host = scroll.current
    if (!host || !initialCell || !/^[A-Z]{1,3}\d+$/.test(initialCell)) return
    const cell = host.querySelector(`[data-office-cell="${initialCell}"]`)
    if (!cell) return
    const area = host.getBoundingClientRect()
    const target = cell.getBoundingClientRect()
    host.scrollTo(target.left - area.left - area.width / 2, target.top - area.top - area.height / 2)
  }, [initialCell])
  const records = new Map(view.rows.map((row) => [row.number, row.cells]))
  const count = Math.max(0, Math.min(100, view.lastRow - view.start + 1))
  const columns = Math.max(1, ...view.rows.flatMap(({ cells }) => cells.map(({ reference }) =>
    [...reference.replace(/\d/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0))))

  async function load(sheet: string, start: number) {
    if (busy) return
    onSelectionClear?.()
    setBusy(true)
    setError('')
    try {
      setView(await loadSheet(sheet, start))
      setSelected('')
      scroll.current?.scrollTo(0, 0)
    } catch (error) { setError((error as Error).message) }
    finally { setBusy(false) }
  }

  return <div className="flex min-h-0 flex-1 flex-col gap-1">
    {view.sheets.length > 1 && <div className="flex flex-wrap gap-1">
      {view.sheets.map((sheet) => <Button key={sheet} size="xs" variant={view.sheet === sheet ? 'secondary' : 'ghost'}
        disabled={busy} onClick={() => void load(sheet, 1)}>{sheet}</Button>)}
    </div>}
    {error && <p role="alert" className="text-caption text-destructive">{error}</p>}
    <div ref={scroll} className="min-h-0 flex-1 overflow-auto scrollbar-thin border-y border-border bg-[var(--nd-paper)]">
      <table className="min-w-max border-collapse text-ui">
        <thead className="sticky top-0 z-10 bg-[var(--nd-paper)]"><tr><th>#</th>
          {Array.from({ length: columns }, (_, index) => <th key={index} className="min-w-24 border-b border-r px-2 py-1 text-left">{columnLetter(index)}</th>)}
        </tr></thead>
        <tbody>{Array.from({ length: count }, (_, offset) => {
          const number = view.start + offset
          const cells = new Map(records.get(number)?.map((cell) => [cell.reference, cell]))
          return <tr key={number} className="even:bg-accent/20">
            <th scope="row" className="sticky left-0 min-w-10 border-b border-r bg-background px-2 py-1 text-right font-normal">{number}</th>
            {Array.from({ length: columns }, (_, index) => {
              const reference = columnLetter(index) + number
              const cell = cells.get(reference)
              return <td key={reference} data-office-cell={reference} title={cell?.text}
                data-office-selected={selected === reference || undefined}
                className={'max-w-72 truncate border-b border-r px-2 py-1.5 ' + (selected === reference ? 'bg-primary/15 outline -outline-offset-1 outline-link/60 ' : '')
                  + (cell?.text ? 'cursor-pointer hover:bg-accent/50' : '')}
                onClick={() => {
                  if (!cell?.text) return
                  setSelected(reference)
                  onSelection?.({ text: cell.text, sheet: view.sheet, cell: reference, readOnly: !cell.editable })
                }}>{cell?.text}</td>
            })}
          </tr>
        })}</tbody>
      </table>
      {!count && <p className="p-2 text-caption text-muted-foreground">工作表为空</p>}
    </div>
    {view.lastRow > 100 && <div className="flex shrink-0 items-center gap-1 text-caption">
      <Button size="icon-xs" variant="ghost" aria-label="上一组行" disabled={busy || view.start === 1}
        onClick={() => void load(view.sheet, view.start - 100)}><ChevronLeft /></Button>
      <span>{view.start}–{view.start + count - 1} / {view.lastRow} 行</span>
      <Button size="icon-xs" variant="ghost" aria-label="下一组行" disabled={busy || view.start + count > view.lastRow}
        onClick={() => void load(view.sheet, view.start + 100)}><ChevronRight /></Button>
    </div>}
  </div>
}

function BlobXlsxPreview({ blob, onSelection }: { blob: Blob; onSelection?: (selection: OfficeSelection) => void }) {
  const [state, setState] = useState<{ blob: Blob; initial: WorkspaceSheetPreview; load: (sheet: string, start: number) => Promise<WorkspaceSheetPreview> }>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    setError('')
    void import('read-excel-file/browser').then(async ({ default: read }) => {
      const workbook = await read(blob)
      if (!active) return
      const first = workbook[0]
      if (!first) throw Error('工作表为空')
      const slice = (name: string, start: number): WorkspaceSheetPreview => {
        const rows = workbook.find(({ sheet }) => sheet === name)!.data
        const display = rows.slice(start - 1, start + 99).map((row, offset) => ({
          number: start + offset,
          cells: row.slice(0, 30).map((cell, index) => ({ reference: `${columnLetter(index)}${start + offset}`,
            text: cell instanceof Date ? cell.toLocaleString() : String(cell ?? ''), editable: true })),
        }))
        return { version: '', sheet: name, sheets: workbook.map(({ sheet }) => sheet), start, lastRow: rows.length, rows: display }
      }
      setState({ blob, initial: slice(first.sheet, 1), load: async (name, start) => slice(name, start) })
    }).catch((error) => { if (active) setError((error as Error).message) })
    return () => { active = false }
  }, [blob])
  if (error) return <p className="p-3 text-caption text-destructive">{error}</p>
  if (state?.blob !== blob) return <p className="p-3 text-caption text-muted-foreground">正在解析表格…</p>
  return <XlsxPreview initial={state.initial} loadSheet={state.load} onSelection={onSelection} />
}

function DocxPreview({ blob, onSelection }: { blob: Blob; onSelection?: (selection: OfficeSelection) => void }) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let cancelled = false
    setLoading(true)
    setError('')
    host.replaceChildren()
    void (async () => {
      try {
        const { renderAsync } = await import('docx-preview')
        if (cancelled || !host.isConnected) return
        await renderAsync(blob, host, undefined, {
          inWrapper: true,
          breakPages: true,
          ignoreWidth: false,
          ignoreHeight: false,
          ignoreFonts: false,
          renderHeaders: false,
          renderFooters: false,
          useBase64URL: true,
        })
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : '文档解析失败')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
      host.replaceChildren()
    }
  }, [blob])

  return (
    <div className="relative min-h-0 flex-1 overflow-auto scrollbar-thin border-y border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] p-3">
      {loading && <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-background/60 text-caption text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />正在排版文档…</div>}
      {error && <div className="flex items-center gap-2 p-4 text-caption text-destructive"><FileWarning className="size-4" />{error}</div>}
      <div
        ref={hostRef}
        className="office-docx"
        onMouseUp={() => {
          const selection = window.getSelection()
          if (!selection || selection.isCollapsed) return
          const text = selection.toString().trim()
          const host = hostRef.current
          if (!host || !text || !host.contains(selection.anchorNode)) return
          const paragraph = docxParagraphIndex(host, selection.anchorNode)
          const sameParagraph = paragraph && paragraph === docxParagraphIndex(host, selection.focusNode)
          const paragraphText = sameParagraph ? host.querySelectorAll('p')[paragraph - 1]?.textContent ?? undefined : undefined
          onSelection?.({ text, ...(paragraph ? { paragraph } : {}), ...(paragraphText ? { paragraphText } : {}) })
        }}
      />
    </div>
  )
}

function PptxPreview({ blob, name, onSelection }: { blob: Blob; name: string; onSelection?: (selection: OfficeSelection) => void }) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const previewerRef = useRef<ReturnType<typeof import('pptx-preview').init> | null>(null)
  const [viewportWidth, setViewportWidth] = useState(0)
  const [total, setTotal] = useState(0)
  const [index, setIndex] = useState(0)
  const selectedPage = useRef({ blob, index: 0 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    const host = hostRef.current
    const parent = host?.parentElement
    if (!parent) return
    const measure = () => {
      const next = Math.round(parent.clientWidth)
      if (next <= 0) return
      setViewportWidth((current) => {
        const clamped = Math.max(240, Math.min(1024, next - 32))
        return current === 0 || Math.abs(current - clamped) >= 24 ? clamped : current
      })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(parent)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const host = hostRef.current
    if (!host || viewportWidth === 0) return
    let cancelled = false
    setLoading(true)
    setError('')
    setTotal(0)
    if (selectedPage.current.blob !== blob) selectedPage.current = { blob, index: 0 }
    host.replaceChildren()
    void (async () => {
      try {
        const { init } = await import('pptx-preview')
        if (cancelled) return
        const instance = init(host, {
          width: viewportWidth,
          height: Math.round(viewportWidth * 9 / 16),
          mode: 'slide',
        })
        previewerRef.current = instance
        await instance.preview(await blob.arrayBuffer())
        if (cancelled) {
          instance.destroy()
          return
        }
        setTotal(instance.slideCount)
        const page = Math.min(selectedPage.current.index, instance.slideCount - 1)
        if (page > 0) instance.renderSingleSlide(page)
        setIndex(instance.currentIndex)
      } catch (err) {
        console.error('[OfficePreview] pptx parse failed', err)
        if (!cancelled) setError(err instanceof Error ? err.message : '演示文稿解析失败')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
      previewerRef.current?.destroy()
      previewerRef.current = null
      host.replaceChildren()
    }
  }, [blob, viewportWidth])

  function move(delta: number) {
    const previewer = previewerRef.current
    if (!previewer) return
    if (delta > 0) previewer.renderNextSlide()
    else previewer.renderPreSlide()
    selectedPage.current = { blob, index: previewer.currentIndex }
    setIndex(previewer.currentIndex)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {!loading && !error && total > 0 && (
        <div className="flex items-center justify-between gap-2">
          <p className="min-w-0 truncate text-caption text-muted-foreground" title={name}>{name}</p>
          <div className="flex shrink-0 items-center gap-1">
            <Button variant="ghost" size="icon-xs" aria-label="上一页" disabled={total <= 1} onClick={() => move(-1)}><ChevronLeft className="size-3.5" /></Button>
            <span className="min-w-12 text-center text-caption tabular-nums text-muted-foreground">{index + 1} / {total}</span>
            <Button variant="ghost" size="icon-xs" aria-label="下一页" disabled={total <= 1} onClick={() => move(1)}><ChevronRight className="size-3.5" /></Button>
          </div>
        </div>
      )}
      <div className="relative min-h-0 flex-1 overflow-auto scrollbar-thin border-y border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] p-3">
        {loading && <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-background/60 text-caption text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />正在解析演示文稿…</div>}
        {!loading && !error && total === 0 && <div className="absolute inset-0 z-10 flex items-center justify-center text-caption text-muted-foreground">演示文稿没有可显示的幻灯片</div>}
        {error && <div className="absolute inset-0 z-10 flex items-center gap-2 bg-background/80 p-4 text-caption text-destructive"><FileWarning className="size-4" />{error}</div>}
        <div
          ref={hostRef}
          className="office-pptx"
          onMouseUp={() => {
            const selection = window.getSelection()
            if (!selection || selection.isCollapsed) return
            const text = selection.toString().trim()
            const host = hostRef.current
            if (!host || !text || !host.contains(selection.anchorNode)) return
            onSelection?.({ text, slide: index + 1 })
          }}
        />
      </div>
    </div>
  )
}

export function OfficePreview({ format, blob, name, onSelection }: OfficePreviewProps) {
  if (format === 'docx') return <DocxPreview blob={blob} onSelection={onSelection} />
  if (format === 'xlsx') return <BlobXlsxPreview blob={blob} onSelection={onSelection} />
  return <PptxPreview blob={blob} name={name} onSelection={onSelection} />
}
