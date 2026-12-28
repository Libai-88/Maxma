/**
 * 幻灯片快照：把演示文档按逻辑坐标渲染成 PNG，供 Agent 做视觉审阅。
 *
 * 与 DeckSlideView 共用同一套元素几何、字体栈与图表几何；渲染在 Canvas 上完成，
 * 不依赖浏览器截图或第三方 DOM 转图库，便携包里也能离线运行。
 */
import { api } from '@/api'
import { useSessionStore } from '@/stores/session'
import { photoCrop } from './deckPhoto'
import type { PhotoAsset } from './deckPhoto'
import { deckRenderIsBlank, profileDeckPhoto } from './deckVisualReview'
import type {
  DeckAspect,
  DeckChartElement,
  DeckDoc,
  DeckElement,
  DeckImageElement,
  DeckSlide,
  DeckTableElement,
  DeckTextElement,
} from '@/types/deck'
import { DECK_FONT_STACK, deckTheme } from './deckThemes'
import { deckStageSize } from './deckLayouts'
import { isMaterialDeckImageRef } from './deckLayoutEngine'
import { wrapTextLines, type DeckTextStyle } from './deckTextMetrics'
import { textStyleOf } from './deckSlotLimits'
import {
  computeAxisTicks,
  computeBarRects,
  computeLinePaths,
  computePieSlices,
  formatAxisValue,
} from '../components/workbench/deck/deckCharts'

export interface DeckSnapshot {
  blank?: boolean
  index: number
  slideId: string
  title: string
  dataUrl: string
  width: number
  height: number
}

export interface DeckSnapshotOptions {
  inspect?: boolean
  /** Skip the slide background so a derived selected-element slide remains transparent. */
  transparent?: boolean
  bounds?: { x: number; y: number; width: number; height: number }
}

function fontOf(element: Pick<DeckTextElement, 'fontFamily' | 'fontWeight' | 'fontSize'>): string {
  return `${element.fontWeight} ${element.fontSize}px ${DECK_FONT_STACK[element.fontFamily]}`
}

function drawText(ctx: CanvasRenderingContext2D, element: DeckTextElement): void {
  const padding = element.padding ?? 0
  const width = Math.max(1, element.width - padding * 2)
  const lines = wrapTextLines(element.text, width, textStyleOf(element))
  const lineHeight = element.fontSize * element.lineHeight
  const total = lines.length * lineHeight
  const top = element.valign === 'middle'
    ? element.y + (element.height - total) / 2
    : element.valign === 'bottom'
      ? element.y + element.height - padding - total
      : element.y + padding
  ctx.font = fontOf(element)
  ctx.fillStyle = element.color
  ctx.textBaseline = 'middle'
  ctx.textAlign = element.align === 'center' ? 'center' : element.align === 'right' ? 'right' : 'left'
  const x = element.align === 'center'
    ? element.x + element.width / 2
    : element.align === 'right'
      ? element.x + element.width - padding
      : element.x + padding
  lines.forEach((line, index) => {
    ctx.fillText(line, x, top + lineHeight * index + lineHeight / 2)
  })
}

function drawShape(ctx: CanvasRenderingContext2D, element: Extract<DeckElement, { type: 'shape' }>): void {
  if (element.shape === 'line') {
    ctx.strokeStyle = element.stroke === 'transparent' ? element.fill : element.stroke
    ctx.lineWidth = Math.max(1, element.strokeWidth || 2)
    ctx.beginPath()
    ctx.moveTo(element.x, element.y + element.height / 2)
    ctx.lineTo(element.x + element.width, element.y + element.height / 2)
    ctx.stroke()
    return
  }
  ctx.beginPath()
  if (element.shape === 'ellipse') {
    ctx.ellipse(
      element.x + element.width / 2,
      element.y + element.height / 2,
      element.width / 2,
      element.height / 2,
      0,
      0,
      Math.PI * 2,
    )
  } else if (element.shape === 'roundRect') {
    const radius = Math.max(0, Math.min(element.radius ?? 16, element.width / 2, element.height / 2))
    ctx.roundRect(element.x, element.y, element.width, element.height, radius)
  } else {
    ctx.rect(element.x, element.y, element.width, element.height)
  }
  if (element.fill !== 'transparent') {
    ctx.fillStyle = element.fill
    ctx.fill()
  }
  if (element.stroke !== 'transparent' && element.strokeWidth > 0) {
    ctx.strokeStyle = element.stroke
    ctx.lineWidth = element.strokeWidth
    ctx.stroke()
  }
}

async function loadImage(src: string): Promise<HTMLImageElement | null> {
  if (!src) return null
  if (isMaterialDeckImageRef(src)) {
    const sessionId = useSessionStore.getState().sessionId
    const materialId = src.slice('material://'.length)
    if (!sessionId) return null
    try {
      const { material } = await api.getMaterial(sessionId, materialId)
      if (material.kind !== 'image' || !material.content.startsWith('data:image/')) return null
      return loadImage(material.content)
    } catch {
      return null
    }
  }
  return new Promise((resolve) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => resolve(null)
    image.src = src
  })
}

export async function inspectDeckPhoto(id: string): Promise<Partial<PhotoAsset>> {
  const image = await loadImage('material://' + id)
  if (!image || image.naturalWidth * image.naturalHeight > 40_000_000) return { unavailable: true }
  const canvas = document.createElement('canvas')
  canvas.width = 240
  canvas.height = 135
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return { unavailable: true }
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  return profileDeckPhoto(ctx.getImageData(0, 0, canvas.width, canvas.height))
}

async function drawImageElement(ctx: CanvasRenderingContext2D, element: DeckImageElement, strict: boolean): Promise<void> {
  const image = await loadImage(element.src)
  if (!image) {
    if (strict) throw new Error('图片不可用，无法完成此页预览')
    return
  }
  ctx.save()
  if (element.radius && element.radius > 0) {
    ctx.beginPath()
    ctx.roundRect(element.x, element.y, element.width, element.height, element.radius)
    ctx.clip()
  }
  if (element.fit === 'cover' && element.position) {
    const crop = photoCrop(image.naturalWidth, image.naturalHeight, element.width, element.height, element.position)
    ctx.drawImage(image, crop.x, crop.y, crop.width, crop.height, element.x, element.y, element.width, element.height)
    ctx.restore()
    return
  }
  const imageRatio = image.width / Math.max(1, image.height)
  const boxRatio = element.width / Math.max(1, element.height)
  let width = element.width
  let height = element.height
  if (element.fit === 'contain') {
    if (imageRatio > boxRatio) height = element.width / imageRatio
    else width = element.height * imageRatio
  } else if (imageRatio > boxRatio) {
    width = element.height * imageRatio
  } else {
    height = element.width / imageRatio
  }
  ctx.drawImage(
    image,
    element.x + (element.width - width) / 2,
    element.y + (element.height - height) / 2,
    width,
    height,
  )
  ctx.restore()
}

function drawTable(ctx: CanvasRenderingContext2D, element: DeckTableElement): void {
  const columns = Math.max(1, ...element.rows.map((row) => row.length))
  const cellWidth = element.width / columns
  const padding = 8
  ctx.save()
  ctx.beginPath()
  ctx.rect(element.x, element.y, element.width, element.height)
  ctx.clip()
  ctx.font = `${element.fontSize}px ${DECK_FONT_STACK.sans}`
  ctx.textBaseline = 'middle'
  let y = element.y
  const cellStyle = (bold: boolean): DeckTextStyle => ({
    fontSize: element.fontSize,
    fontWeight: bold ? 600 : 400,
    fontFamily: 'sans',
    letterSpacing: 0,
    lineHeight: 1.35,
  })
  element.rows.forEach((row, rowIndex) => {
    const header = element.headerRow && rowIndex === 0
    let rowHeight = element.fontSize * 1.6
    for (let column = 0; column < columns; column += 1) {
      const text = row[column] ?? ''
      const lines = wrapTextLines(text, Math.max(10, cellWidth - padding * 2), cellStyle(header))
      rowHeight = Math.max(rowHeight, lines.length * element.fontSize * 1.35 + padding * 2)
    }
    if (y + rowHeight > element.y + element.height) {
      rowHeight = Math.max(0, element.y + element.height - y)
    }
    if (rowHeight <= 0) return
    if (header) {
      ctx.fillStyle = element.headerFill
      ctx.fillRect(element.x, y, element.width, rowHeight)
    }
    ctx.strokeStyle = element.borderColor
    ctx.lineWidth = 1
    ctx.strokeRect(element.x, y, element.width, rowHeight)
    row.forEach((cell, column) => {
      const text = String(cell ?? '')
      const lines = wrapTextLines(text, Math.max(10, cellWidth - padding * 2), cellStyle(header))
      ctx.fillStyle = header ? element.headerColor : element.color
      ctx.textAlign = 'left'
      const lineHeight = element.fontSize * 1.35
      const textHeight = lines.length * lineHeight
      lines.forEach((line, index) => {
        ctx.fillText(
          line,
          element.x + column * cellWidth + padding,
          y + (rowHeight - textHeight) / 2 + lineHeight * index + lineHeight / 2,
        )
      })
    })
    y += rowHeight
  })
  ctx.restore()
}

function drawChart(ctx: CanvasRenderingContext2D, element: DeckChartElement): void {
  const colors = element.colors
  const colorAt = (index: number) => colors[index % Math.max(1, colors.length)] ?? '#2F7D7A'
  const ticks = computeAxisTicks(element.series, 4)
  const maxTick = ticks[ticks.length - 1] ?? 1
  const plotHeight = element.height - 52
  if (element.chartType === 'pie') {
    const slices = computePieSlices(element.series[0] ?? { name: '', values: [] }, element)
    for (const slice of slices) {
      ctx.beginPath()
      ctx.moveTo(element.x + element.width / 2, element.y + element.height / 2)
      ctx.arc(
        element.x + element.width / 2,
        element.y + element.height / 2,
        Math.max(10, Math.min(element.width, element.height) / 2 - 12),
        slice.startAngle,
        slice.endAngle,
      )
      ctx.closePath()
      ctx.fillStyle = colorAt(slice.pointIndex)
      ctx.fill()
      ctx.strokeStyle = '#FFFFFF'
      ctx.lineWidth = 1.5
      ctx.stroke()
    }
    return
  }
  ctx.save()
  ctx.font = `10px ${DECK_FONT_STACK.sans}`
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'end'
  ticks.forEach((tick, index) => {
    const y = element.y + 18 + plotHeight * (1 - tick / (maxTick || 1))
    ctx.strokeStyle = '#CBD5D3'
    ctx.lineWidth = 1
    ctx.setLineDash(index === 0 ? [] : [3, 4])
    ctx.beginPath()
    ctx.moveTo(element.x + 46, y)
    ctx.lineTo(element.x + element.width - 16, y)
    ctx.stroke()
    ctx.fillStyle = '#6B7C78'
    ctx.fillText(formatAxisValue(tick), element.x + 38, y)
  })
  ctx.setLineDash([])
  if (element.chartType === 'line') {
    const paths = computeLinePaths(element.series, element)
    paths.forEach((line) => {
      ctx.strokeStyle = colorAt(line.seriesIndex)
      ctx.lineWidth = 2.5
      ctx.beginPath()
      line.points.forEach((point, index) => {
        if (index === 0) ctx.moveTo(element.x + point.x, element.y + point.y)
        else ctx.lineTo(element.x + point.x, element.y + point.y)
      })
      ctx.stroke()
      line.points.forEach((point) => {
        ctx.beginPath()
        ctx.arc(element.x + point.x, element.y + point.y, 3, 0, Math.PI * 2)
        ctx.fillStyle = colorAt(line.seriesIndex)
        ctx.fill()
      })
    })
  } else {
    computeBarRects(element.series, element).forEach((rect) => {
      ctx.fillStyle = colorAt(rect.seriesIndex)
      ctx.beginPath()
      ctx.roundRect(element.x + rect.x, element.y + rect.y, rect.width, rect.height, 2)
      ctx.fill()
    })
    const groupCount = element.series[0]?.values.length ?? 1
    const groupWidth = (element.width - 62) / Math.max(1, groupCount)
    ctx.fillStyle = '#6B7C78'
    ctx.textAlign = 'center'
    element.labels.forEach((label, index) => {
      ctx.fillText(
        label.length > 8 ? `${label.slice(0, 8)}…` : label,
        element.x + 46 + groupWidth * index + groupWidth / 2,
        element.y + element.height - 14,
      )
    })
  }
  if (element.showLegend && element.series.length > 1) {
    ctx.textAlign = 'left'
    element.series.forEach((item, index) => {
      ctx.fillStyle = colorAt(index)
      ctx.fillRect(element.x + 46 + index * 96, element.y + element.height - 12, 8, 8)
      ctx.fillStyle = '#6B7C78'
      ctx.fillText(item.name.slice(0, 8), element.x + 58 + index * 96, element.y + element.height - 5)
    })
  }
  ctx.restore()
}

async function drawElement(ctx: CanvasRenderingContext2D, element: DeckElement, strict: boolean): Promise<void> {
  if (element.hidden) return
  ctx.save()
  ctx.globalAlpha = element.opacity
  if (element.rotation) {
    ctx.translate(element.x + element.width / 2, element.y + element.height / 2)
    ctx.rotate((element.rotation * Math.PI) / 180)
    ctx.translate(-(element.x + element.width / 2), -(element.y + element.height / 2))
  }
  if (element.type === 'text') drawText(ctx, element)
  else if (element.type === 'shape') drawShape(ctx, element)
  else if (element.type === 'image') await drawImageElement(ctx, element, strict)
  else if (element.type === 'table') drawTable(ctx, element)
  else drawChart(ctx, element)
  ctx.restore()
}

export async function renderDeckSlide(
  deck: DeckDoc,
  slide: DeckSlide,
  index: number,
  scale = 1.5,
  options: DeckSnapshotOptions = {},
): Promise<DeckSnapshot> {
  const stage = deckStageSize(deck.aspect as DeckAspect)
  const width = Math.round(stage.width * scale)
  const height = Math.round(stage.height * scale)
  const { bounds } = options
  const left = bounds ? Math.max(0, Math.floor(bounds.x * scale)) : 0
  const top = bounds ? Math.max(0, Math.floor(bounds.y * scale)) : 0
  const right = bounds ? Math.min(width, Math.ceil((bounds.x + bounds.width) * scale)) : width
  const bottom = bounds ? Math.min(height, Math.ceil((bounds.y + bounds.height) * scale)) : height
  if (right <= left || bottom <= top) throw new Error('选中内容位于幻灯片之外')
  const canvas = document.createElement('canvas')
  canvas.width = right - left
  canvas.height = bottom - top
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('当前环境不支持 Canvas 渲染')
  ctx.setTransform(scale, 0, 0, scale, -left, -top)
  if (!options.transparent) {
    const theme = deckTheme(deck.themeId)
    ctx.fillStyle = slide.background || theme.background
    ctx.fillRect(0, 0, stage.width, stage.height)
  }
  for (const element of slide.elements) await drawElement(ctx, element, deck.composed === true)
  const title = slide.elements.find((element) => element.type === 'text' && element.role === 'title')
  return {
    index,
    slideId: slide.id,
    title: title && title.type === 'text' ? title.text : '',
    dataUrl: canvas.toDataURL('image/png'),
    ...(options.inspect ? { blank: deckRenderIsBlank(ctx.getImageData(0, 0, canvas.width, canvas.height)) } : {}),
    width: canvas.width,
    height: canvas.height,
  }
}

/** 选取要渲染的页：入参为 0 起索引，越界自动丢弃并限制单次最多 6 页。 */
export function selectSnapshotIndexes(requested: unknown, slideCount: number): number[] {
  const list = Array.isArray(requested)
    ? requested.map((value) => Number(value)).filter((value) => Number.isInteger(value))
    : []
  const unique = [...new Set(list.filter((value) => value >= 0 && value < slideCount))]
  if (unique.length > 0) return unique.slice(0, 6)
  return Array.from({ length: Math.min(4, slideCount) }, (_, index) => index)
}

export async function renderDeckSlides(
  deck: DeckDoc,
  requested: unknown,
  scale = 1.5,
  options?: DeckSnapshotOptions,
): Promise<DeckSnapshot[]> {
  try {
    await document.fonts?.ready
  } catch {
    /* 字体未就绪时按当前字体渲染 */
  }
  const indexes = selectSnapshotIndexes(requested, deck.slides.length)
  const out: DeckSnapshot[] = []
  for (const index of indexes) {
    out.push(await renderDeckSlide(deck, deck.slides[index]!, index, scale, options))
  }
  return out
}

export async function verifyPromotionRender(deck: DeckDoc): Promise<void> {
  if (!deck.promotion) return
  const indexes = deck.slides.flatMap((slide, index) => slide.hidden ? [] : [index])
  for (let start = 0; start < indexes.length; start += 6) {
    const pages = await renderDeckSlides(deck, indexes.slice(start, start + 6), .5, { inspect: true })
    const blank = pages.find((page) => page.blank)
    if (blank) throw new Error(`第 ${blank.index + 1} 页为近乎空白的渲染，请核对并重新导出`)
  }
}
