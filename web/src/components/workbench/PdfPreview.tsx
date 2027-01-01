/**
 * PdfPreview — 可控 PDF 渲染器（支持文本层选区）。
 *
 * PDF.js 动态加载，worker 本地打包，避免便携版离线时依赖 CDN。
 * 只支持文本层选区；扫描 PDF 没有文本层时明确提示，不做 OCR。
 */
import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, FileWarning, Loader2 } from 'lucide-react'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

import { Button } from '@/components/ui/button'

export interface PdfSelection {
  text: string
  page: number
  rect?: { x: number; y: number; width: number; height: number }
}

export interface PdfPageRequest {
  page: number
  zoom?: string
}

interface PositionedText {
  text: string
  left: number
  top: number
  fontSize: number
  width: number
  angle: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function PdfPreview({
  blob,
  name,
  onSelection,
  focus,
  pageRequest,
}: {
  blob: Blob
  name: string
  onSelection?: (selection: PdfSelection) => void
  focus?: { page: number; quote: string }
  pageRequest?: PdfPageRequest
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const textLayerRef = useRef<HTMLDivElement | null>(null)
  const docBlobRef = useRef<Blob | null>(null)
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [pageCount, setPageCount] = useState(0)
  const [page, setPage] = useState(1)
  const [zoom, setZoom] = useState('fit')
  const [viewportWidth, setViewportWidth] = useState(0)
  const [loading, setLoading] = useState(true)
  const [rendering, setRendering] = useState(false)
  const [error, setError] = useState('')
  const [textItems, setTextItems] = useState<PositionedText[]>([])
  const [canvasSize, setCanvasSize] = useState<{ width: number; height: number; page?: number; zoom?: string; blob?: Blob }>({ width: 0, height: 0 })
  const [noTextLayer, setNoTextLayer] = useState(false)
  const focusPage = focus?.page ?? 1
  const pageRequestRef = useRef(pageRequest)
  pageRequestRef.current = pageRequest
  const quote = focus?.quote.replace(/\s/gu, '') ?? ''
  const pageText = page === focusPage && quote ? textItems.map(({ text }) => text.replace(/\s/gu, '')).join('') : ''
  const match = quote ? pageText.indexOf(quote) : -1
  let textOffset = 0
  const highlightStart = match >= 0 && pageText.indexOf(quote, match + 1) < 0 ? match : -1

  useEffect(() => {
    const parent = containerRef.current?.parentElement
    if (!parent) return
    const measure = () => {
      const next = Math.round(parent.clientWidth)
      if (next > 0) setViewportWidth((current) => current === 0 || Math.abs(current - next) >= 24 ? next : current)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(parent)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    let disposed = false
    let task: PDFDocumentLoadingTask | undefined
    setLoading(true)
    setError('')
    setDoc(null)
    docBlobRef.current = null
    setCanvasSize({ width: 0, height: 0 })
    setPageCount(0)
    setPage(focusPage)
    setTextItems([])
    setNoTextLayer(false)
    void (async () => {
      try {
        const pdfjs = await import('pdfjs-dist')
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
        const bytes = await blob.arrayBuffer()
        if (disposed) return
        task = pdfjs.getDocument({ data: bytes })
        const loaded = await task.promise
        if (disposed) return
        docBlobRef.current = blob
        setDoc(loaded)
        setPageCount(loaded.numPages)
        setPage(clamp(pageRequestRef.current?.page ?? focusPage, 1, loaded.numPages))
        setLoading(false)
      } catch (reason) {
        if (disposed) return
        setError(reason instanceof Error ? reason.message : 'PDF 解析失败')
        setLoading(false)
      }
    })()
    return () => {
      disposed = true
      void task?.destroy().catch(() => {})
    }
  }, [blob, focusPage])

  useEffect(() => {
    if (!pageRequest || pageCount === 0) return
    setPage(clamp(pageRequest.page, 1, pageCount))
    if (pageRequest.zoom) setZoom(pageRequest.zoom)
  }, [pageRequest, pageCount])

  useEffect(() => {
    if (!doc || docBlobRef.current !== blob || viewportWidth === 0) return
    let cancelled = false
    let renderTask: RenderTask | undefined
    let continuation: number | undefined
    setRendering(true)
    setError('')
    setTextItems([])
    void (async () => {
      try {
        const pdfPage = await doc.getPage(page)
        if (cancelled) return
        const base = pdfPage.getViewport({ scale: 1 })
        const scale = zoom === 'fit' ? clamp((viewportWidth - 24) / base.width, 0.45, 1.8) : Number(zoom) / 100
        const viewport = pdfPage.getViewport({ scale })
        const canvas = canvasRef.current
        if (!canvas) return
        const outputScale = Math.min(2, window.devicePixelRatio || 1)
        canvas.width = Math.max(1, Math.round(viewport.width * outputScale))
        canvas.height = Math.max(1, Math.round(viewport.height * outputScale))
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('无法创建 PDF 画布')
        renderTask = pdfPage.render({
          canvasContext: ctx,
          viewport,
          transform: outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined,
        })
        renderTask.onContinue = (resume: () => void) => {
          continuation = window.setTimeout(() => {
            continuation = undefined
            if (!cancelled) resume()
          }, 0)
        }
        const paint = renderTask.promise.finally(() => { renderTask = undefined })
        const [, content, pdfjs] = await Promise.all([paint, pdfPage.getTextContent(), import('pdfjs-dist')])
        if (cancelled) return
        const positions: PositionedText[] = []
        for (const raw of content.items) {
          if (!('str' in raw) || !raw.str) continue
          const transformed = pdfjs.Util.transform(viewport.transform, raw.transform)
          const fontSize = Math.hypot(transformed[2]!, transformed[3]!) || (Number(raw.height) || 10) * scale
          if (fontSize <= 0) continue
          positions.push({
            text: raw.str,
            left: transformed[4]!,
            top: transformed[5]! - fontSize,
            fontSize,
            width: (Number(raw.width) || raw.str.length * fontSize * 0.6) * scale,
            angle: Math.atan2(transformed[1]!, transformed[0]!),
          })
        }
        setCanvasSize({ width: viewport.width, height: viewport.height, page, zoom, blob })
        setTextItems(positions)
        setNoTextLayer(positions.length === 0)
      } catch (reason) {
        if (!cancelled) {
          if (continuation !== undefined) window.clearTimeout(continuation)
          renderTask?.cancel()
          setError(reason instanceof Error ? reason.message : 'PDF 渲染失败')
        }
      } finally {
        if (!cancelled) setRendering(false)
      }
    })()
    return () => {
      cancelled = true
      if (continuation !== undefined) window.clearTimeout(continuation)
      renderTask?.cancel()
    }
  }, [blob, doc, page, viewportWidth, zoom])

  useEffect(() => {
    if (highlightStart < 0) return
    textLayerRef.current?.querySelector('[data-evidence-highlight="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [highlightStart, textItems])

  function captureSelection() {
    const host = textLayerRef.current
    if (!host) return
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed) return
    const range = selection.getRangeAt(0)
    const anchorInside = host.contains(selection.anchorNode) && host.contains(selection.focusNode)
    if (!anchorInside) return
    const text = selection.toString().replace(/\s+/g, ' ').trim()
    if (!text) return
    const hostRect = host.getBoundingClientRect()
    const rect = range.getBoundingClientRect()
    onSelection?.({
      text,
      page,
      rect: rect.width > 0 && rect.height > 0
        ? {
            x: Math.round(rect.left - hostRect.left),
            y: Math.round(rect.top - hostRect.top),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          }
        : undefined,
    })
  }

  return (
    <div
      ref={containerRef}
      className="flex min-h-0 flex-1 flex-col gap-1.5"
      data-pdf-reading-page={!error && !loading && !rendering && canvasSize.blob === blob && canvasSize.page === page && canvasSize.zoom === zoom ? page : undefined}
      data-pdf-reading-zoom={zoom}
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-[1_0_7rem] truncate text-caption text-muted-foreground" title={name}>{name}</p>
        <div className="flex shrink-0 items-center gap-1">
          <select
            aria-label="PDF 缩放"
            className="h-7 rounded-md border border-border bg-background px-1.5 text-caption text-foreground"
            value={zoom}
            onChange={(event) => setZoom(event.target.value)}
          >
            <option value="fit">适合宽度</option>
            <option value="75">75%</option>
            <option value="100">100%</option>
            <option value="125">125%</option>
            <option value="150">150%</option>
          </select>
          <Button variant="ghost" size="icon-xs" aria-label="上一页" disabled={page <= 1 || loading} onClick={() => setPage((value) => Math.max(1, value - 1))}>
            <ChevronLeft className="size-3.5" />
          </Button>
          <span className="min-w-14 text-center text-caption tabular-nums text-muted-foreground">{pageCount > 0 ? `${page} / ${pageCount}` : '—'}</span>
          <Button variant="ghost" size="icon-xs" aria-label="下一页" disabled={page >= pageCount || loading} onClick={() => setPage((value) => Math.min(Math.max(1, pageCount), value + 1))}>
            <ChevronRight className="size-3.5" />
          </Button>
        </div>
      </div>
      <div className="relative min-h-0 flex-1 overflow-auto scrollbar-thin border-y border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] p-3">
        {loading && <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 text-caption text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />正在解析 PDF…</div>}
        {error && <div className="flex items-center gap-2 p-4 text-caption text-destructive"><FileWarning className="size-4 shrink-0" />{error}</div>}
        <div className="mx-auto" style={{ width: canvasSize.width > 0 ? canvasSize.width : undefined }}>
          <div
            className="relative mx-auto select-text"
            style={{ width: canvasSize.width > 0 ? canvasSize.width : 480, height: canvasSize.height > 0 ? canvasSize.height : 320 }}
            onMouseUp={captureSelection}
          >
            <canvas ref={canvasRef} className="block size-full" aria-label={name} />
            <div ref={textLayerRef} className="absolute inset-0 overflow-hidden" style={{ userSelect: 'text' }} aria-hidden={textItems.length === 0}>
              {textItems.map((item, index) => {
                const length = item.text.replace(/\s/gu, '').length
                const start = Math.max(0, highlightStart - textOffset)
                const end = Math.min(length, highlightStart + quote.length - textOffset)
                const highlighted = highlightStart >= 0 && start < end
                textOffset += length
                return (
                <span
                  key={index}
                  data-evidence-highlight={highlighted || undefined}
                  style={{
                    position: 'absolute',
                    left: item.left,
                    top: item.top,
                    width: Math.max(1, item.width),
                    fontSize: item.fontSize,
                    lineHeight: 1,
                    whiteSpace: 'pre',
                    color: 'transparent',
                    background: highlighted ? `linear-gradient(to right, transparent ${start / length * 100}%, rgb(250 204 21 / 45%) ${start / length * 100}%, rgb(250 204 21 / 45%) ${end / length * 100}%, transparent ${end / length * 100}%)` : undefined,
                    transformOrigin: '0 0',
                    transform: `rotate(${item.angle}rad)`,
                    userSelect: 'text',
                    pointerEvents: 'auto',
                  }}
                >
                  {item.text}
                </span>
                )
              })}
            </div>
          </div>
        </div>
        {!loading && !rendering && !error && noTextLayer && (
          <p className="mt-2 text-center text-caption text-muted-foreground">本页没有可选取的文字层。</p>
        )}
        {!!quote && page === focusPage && !loading && !rendering && !error && highlightStart < 0 && (
          <p role="status" className="mt-2 text-center text-caption text-muted-foreground">该页无法唯一高亮摘录。请在页面中核对原句。</p>
        )}
        {rendering && !loading && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/40">
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          </div>
        )}
      </div>
    </div>
  )
}
