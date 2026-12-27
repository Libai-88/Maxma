/**
 * 演示文稿布局引擎。
 *
 * Agent 与 UI 只提供语义（页型 + 标题 + 要点 + 数据 + 图片），几何由这里
 * 确定性地算出来：统一安全边距、标题区与正文区，文字按实测尺寸自动选字号，
 * 要点过多时自动分栏，图片只放进固定槽位（等比裁剪，不拉伸、不压字）。
 *
 * 屏幕渲染、缩略图与 PPTX 导出都消费同一份元素坐标与字号，因此
 * 「编辑时看到的」与「导出得到的」是同一个版面。
 */
import {
  DECK_MAX_ELEMENTS_PER_SLIDE,
  type DeckAspect,
  type DeckChartElement,
  type DeckElement,
  type DeckImageElement,
  type DeckSlideSeed,
  type DeckTableElement,
  type DeckTextElement,
  type DeckTheme,
} from '@/types/deck'
import { fitTextToBox, type DeckTextStyle } from './deckTextMetrics'
import { gapActual, layoutConclusionEvidence, layoutGap, readDeckGap } from './deckEvidenceLayouts'
import {
  DECK_GRID,
  bulletsText,
  clip,
  newId,
  shapeElement,
  textElement,
  type Box,
  type LayoutContext,
} from './deckLayoutPrimitives'
import {
  agendaList,
  bulletCards,
  contentHeader,
  statsCards,
  stepFlow,
  twoColumnCards,
} from './deckLayoutCards'

export { DECK_GRID } from './deckLayoutPrimitives'

/** 文字测量上限：与 normalizeDeckElement 的图片长度限制对齐。 */
const MAX_IMAGE_SRC = 8_000_000

/** 16:9 与 4:3 共用宽度，高度按比例切换。 */
const STAGE_WIDTH = 1280

const TITLE_BOX = { y: DECK_GRID.marginTop, height: 76 } as const
const RULE_Y = TITLE_BOX.y + TITLE_BOX.height + 8
const BODY_TOP = RULE_Y + 28

/** 图片版式：只在有合法图片数据时生效。 */
export const DECK_IMAGE_LAYOUTS = ['image-right', 'image-left', 'image-top', 'image-cover'] as const

/** 引擎内置的全部版式（供文档/校验引用）。 */
export const DECK_SLIDE_LAYOUTS = [
  'cover',
  'section',
  'title-bullets',
  'two-column',
  'agenda',
  'steps',
  'stats',
  'quote',
  'closing',
  'table',
  'chart',
  'key-gap',
  'conclusion-evidence',
  'blank',
  ...DECK_IMAGE_LAYOUTS,
] as const

const MATERIAL_IMAGE_REF = /^material:\/\/mat_[a-z0-9]{1,32}$/

export function isMaterialDeckImageRef(src: unknown): src is string {
  return typeof src === 'string' && MATERIAL_IMAGE_REF.test(src)
}

export function isValidDeckImageSrc(src: unknown): src is string {
  return typeof src === 'string'
    && (src.startsWith('data:image/') || isMaterialDeckImageRef(src))
    && src.length <= MAX_IMAGE_SRC
}

function stageSize(aspect: DeckAspect): { width: number; height: number } {
  return { width: STAGE_WIDTH, height: aspect === '4:3' ? 960 : 720 }
}

function makeContext(theme: DeckTheme, aspect: DeckAspect): LayoutContext {
  const { width: W, height: H } = stageSize(aspect)
  return { theme, aspect, W, H, CW: W - DECK_GRID.marginX * 2 }
}

function bodyBox(ctx: LayoutContext): Box {
  return {
    x: DECK_GRID.marginX,
    y: BODY_TOP,
    width: ctx.CW,
    height: ctx.H - DECK_GRID.marginBottom - BODY_TOP,
  }
}

function imageElement(
  role: string,
  src: string,
  alt: string,
  box: Box,
  fit: 'cover' | 'contain',
  materialId?: string,
): DeckImageElement {
  return {
    id: newId('el'),
    type: 'image',
    name: alt || '插图',
    role,
    x: Math.round(box.x),
    y: Math.round(box.y),
    width: Math.round(box.width),
    height: Math.round(box.height),
    rotation: 0,
    opacity: 1,
    src,
    alt,
    fit,
    ...(materialId ? { materialId } : {}),
  }
}

interface CleanSeed {
  layout: string
  title: string
  subtitle: string
  bullets: string[]
  stats: Array<{ value: string; label: string }>
  quote: string
  attribution: string
  table?: { rows: string[][]; headerRow: boolean }
  chart?: { chartType: DeckChartElement['chartType']; labels: string[]; series: DeckChartElement['series'] }
  image?: { src: string; alt: string; caption: string; fit: 'cover' | 'contain'; materialId?: string }
}

function cleanSeed(seed: DeckSlideSeed): CleanSeed {
  const bullets = (Array.isArray(seed.bullets) ? seed.bullets : [])
    .map((line) => clip(line, 600))
    .filter(Boolean)
    .slice(0, 12)
  const stats = (Array.isArray(seed.stats) ? seed.stats : [])
    .slice(0, 4)
    .flatMap((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return []
      const record = item as { value?: unknown; label?: unknown }
      const value = clip(record.value, 24)
      const label = clip(record.label, 80)
      return value && label ? [{ value, label }] : []
    })
  const cleaned: CleanSeed = {
    layout: clip(seed.layout, 40).toLowerCase(),
    title: clip(seed.title, 220, '未命名幻灯片'),
    subtitle: clip(seed.subtitle, 400),
    bullets,
    stats,
    quote: clip(seed.quote, 1200),
    attribution: clip(seed.attribution, 160),
  }
  if (seed.table && Array.isArray(seed.table.rows)) {
    const rows = seed.table.rows
      .slice(0, 30)
      .map((row) => (Array.isArray(row) ? row.slice(0, 12).map((cell) => clip(cell, 400)) : []))
      .filter((row) => row.length > 0)
    if (rows.length > 0) cleaned.table = { rows, headerRow: seed.table.headerRow !== false }
  }
  if (seed.chart && Array.isArray(seed.chart.labels) && Array.isArray(seed.chart.series)) {
    const labels = seed.chart.labels.slice(0, 30).map((label) => clip(label, 60))
    const series = seed.chart.series.slice(0, 6).flatMap((item) => {
      if (!item || typeof item !== 'object' || !Array.isArray(item.values)) return []
      const values = item.values.slice(0, 30).map((value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0))
      if (values.length === 0) return []
      return [{ name: clip(item.name, 60, '系列'), values }]
    })
    if (labels.length > 0 && series.length > 0) {
      const chartType = seed.chart.chartType === 'line' || seed.chart.chartType === 'pie' ? seed.chart.chartType : 'bar'
      cleaned.chart = { chartType, labels, series }
    }
  }
  const rawImage = seed.image && typeof seed.image === 'object' ? seed.image : null
  if (rawImage && isValidDeckImageSrc(rawImage.src)) {
    cleaned.image = {
      src: rawImage.src,
      alt: clip(rawImage.alt, 200),
      caption: clip(rawImage.caption, 240),
      fit: rawImage.fit === 'contain' ? 'contain' : 'cover',
      ...(typeof rawImage.materialId === 'string' && rawImage.materialId.trim()
        ? { materialId: rawImage.materialId.trim().slice(0, 160) }
        : {}),
    }
  }
  return cleaned
}

function isImageLayout(layout: string): layout is typeof DECK_IMAGE_LAYOUTS[number] {
  return (DECK_IMAGE_LAYOUTS as readonly string[]).includes(layout)
}

/** 从种子决定实际版式：缺省按内容推断，图片版式缺图片时回退文字版式。 */
export function resolveSlideLayout(seed: DeckSlideSeed): string {
  const cleaned = cleanSeed(seed)
  const requested = cleaned.layout
  if (requested) {
    if (requested === 'stats' || requested === 'kpi' || requested === 'metrics') {
      if (cleaned.stats.length > 0) return 'stats'
      if (cleaned.image) return 'image-right'
      if (cleaned.table) return 'table'
      if (cleaned.chart) return 'chart'
      return cleaned.bullets.length > 0 ? 'title-bullets' : 'section'
    }
    if (requested === 'agenda' || requested === 'steps') {
      return cleaned.bullets.length > 0 ? requested : 'section'
    }
    if (isImageLayout(requested)) {
      if (cleaned.image) return requested
      return cleaned.bullets.length > 0 ? 'title-bullets' : 'section'
    }
    return requested
  }
  if (cleaned.stats.length > 0) return 'stats'
  if (cleaned.image) return 'image-right'
  if (cleaned.table) return 'table'
  if (cleaned.chart) return 'chart'
  if (cleaned.bullets.length > 0) return 'title-bullets'
  return 'section'
}

function headerElements(ctx: LayoutContext, title: string): DeckElement[] {
  return [
    textElement('title', title, { x: DECK_GRID.marginX, y: TITLE_BOX.y, width: ctx.CW, height: TITLE_BOX.height }, {
      fontSize: 38,
      minFontSize: 24,
      fontWeight: 700,
      color: ctx.theme.text,
      valign: 'bottom',
      lineHeight: 1.2,
    }),
    shapeElement('accent-bar', 'rect', { x: DECK_GRID.marginX, y: RULE_Y, width: 96, height: 6 }, ctx.theme.accent),
  ]
}

/** 正文要点：单栏放不下（即使已缩到最小字号）时自动平均分两栏。 */
function bulletBlocks(ctx: LayoutContext, bullets: string[], box: Box): DeckElement[] {
  if (bullets.length === 0) return []
  const style: DeckTextStyle = {
    fontSize: 26,
    fontWeight: 400,
    fontFamily: 'sans',
    letterSpacing: 0,
    lineHeight: 1.5,
  }
  const single = fitTextToBox(bulletsText(bullets), style, { width: box.width, height: box.height }, { minFontSize: 14, widthSafety: 0.97 })
  if (bullets.length < 2 || single.fits) {
    return [textElement('body', bulletsText(bullets), box, {
      fontSize: 26,
      minFontSize: 14,
      color: ctx.theme.text,
      lineHeight: 1.5,
    })]
  }
  const half = Math.ceil(bullets.length / 2)
  const columnWidth = Math.floor((box.width - DECK_GRID.columnGap) / 2)
  const leftBox: Box = { x: box.x, y: box.y, width: columnWidth, height: box.height }
  const rightBox: Box = { x: box.x + columnWidth + DECK_GRID.columnGap, y: box.y, width: columnWidth, height: box.height }
  return [
    textElement('body-left', bulletsText(bullets.slice(0, half)), leftBox, {
      fontSize: 24,
      minFontSize: 14,
      color: ctx.theme.text,
      lineHeight: 1.5,
    }),
    textElement('body-right', bulletsText(bullets.slice(half)), rightBox, {
      fontSize: 24,
      minFontSize: 14,
      color: ctx.theme.text,
      lineHeight: 1.5,
    }),
  ]
}

function layoutCover(ctx: LayoutContext, seed: CleanSeed): DeckElement[] {
  const { theme, H, W } = ctx
  const panelWidth = Math.round(ctx.CW * 0.26)
  const panelX = W - DECK_GRID.marginX - panelWidth
  const elements: DeckElement[] = [
    shapeElement('cover-panel', 'roundRect', {
      x: panelX,
      y: Math.round(H * 0.13),
      width: panelWidth,
      height: Math.round(H * 0.74),
    }, theme.accentSoft, 0.55, { radius: 32 }),
    shapeElement('cover-ring', 'ellipse', {
      x: panelX + Math.round(panelWidth * 0.14),
      y: Math.round(H * 0.25),
      width: Math.round(panelWidth * 0.68),
      height: Math.round(panelWidth * 0.68),
    }, theme.accent, 0.16),
    shapeElement('cover-dot', 'ellipse', {
      x: panelX + Math.round(panelWidth * 0.56),
      y: Math.round(H * 0.52),
      width: Math.round(panelWidth * 0.2),
      height: Math.round(panelWidth * 0.2),
    }, theme.accent),
    shapeElement('accent-bar', 'rect', {
      x: DECK_GRID.marginX,
      y: Math.round(H * 0.62),
      width: 96,
      height: 8,
    }, theme.accent),
    textElement('title', seed.title, {
      x: DECK_GRID.marginX,
      y: Math.round(H * 0.18),
      width: Math.round(ctx.CW * 0.62),
      height: Math.round(H * 0.34),
    }, {
      fontSize: ctx.aspect === '4:3' ? 58 : 56,
      minFontSize: 34,
      fontWeight: 700,
      color: theme.text,
      valign: 'bottom',
      lineHeight: 1.15,
    }),
  ]
  if (seed.subtitle) {
    elements.push(textElement('subtitle', seed.subtitle, {
      x: DECK_GRID.marginX,
      y: Math.round(H * 0.66),
      width: Math.round(ctx.CW * 0.62),
      height: Math.round(H * 0.14),
    }, { fontSize: 24, minFontSize: 16, color: theme.muted, lineHeight: 1.4 }))
  }
  return elements
}

function layoutSection(ctx: LayoutContext, seed: CleanSeed): DeckElement[] {
  const { theme, H } = ctx
  const elements: DeckElement[] = [
    shapeElement('accent-bar', 'rect', { x: DECK_GRID.marginX, y: Math.round(H * 0.31), width: 96, height: 8 }, theme.accent),
    textElement('title', seed.title, {
      x: DECK_GRID.marginX,
      y: Math.round(H * 0.36),
      width: ctx.CW,
      height: Math.round(H * 0.2),
    }, { fontSize: 48, minFontSize: 30, fontWeight: 700, color: theme.text, lineHeight: 1.2 }),
  ]
  if (seed.subtitle) {
    elements.push(textElement('subtitle', seed.subtitle, {
      x: DECK_GRID.marginX,
      y: Math.round(H * 0.59),
      width: ctx.CW,
      height: Math.round(H * 0.12),
    }, { fontSize: 24, minFontSize: 16, color: theme.muted }))
  }
  return elements
}

function layoutQuote(ctx: LayoutContext, seed: CleanSeed): DeckElement[] {
  const { theme, H } = ctx
  const quote = seed.quote || seed.title
  const elements: DeckElement[] = [
    shapeElement('accent-bar', 'rect', { x: DECK_GRID.marginX, y: Math.round(H * 0.24), width: 8, height: Math.round(H * 0.34) }, theme.accent),
    textElement('quote', `“${quote}”`, {
      x: DECK_GRID.marginX + 40,
      y: Math.round(H * 0.23),
      width: ctx.CW - 40,
      height: Math.round(H * 0.38),
    }, { fontSize: 36, minFontSize: 22, fontWeight: 500, color: theme.text, lineHeight: 1.4 }),
  ]
  if (seed.attribution) {
    elements.push(textElement('attribution', `— ${seed.attribution}`, {
      x: DECK_GRID.marginX + 40,
      y: Math.round(H * 0.66),
      width: ctx.CW - 40,
      height: 60,
    }, { fontSize: 22, minFontSize: 15, color: theme.muted }))
  }
  return elements
}

function layoutClosing(ctx: LayoutContext, seed: CleanSeed): DeckElement[] {
  const { theme, H, W } = ctx
  const elements: DeckElement[] = [
    shapeElement('accent-bar', 'rect', { x: W / 2 - 48, y: Math.round(H * 0.3), width: 96, height: 8 }, theme.accent),
    textElement('title', seed.title, {
      x: DECK_GRID.marginX,
      y: Math.round(H * 0.36),
      width: ctx.CW,
      height: Math.round(H * 0.18),
    }, { fontSize: 50, minFontSize: 30, fontWeight: 700, color: theme.text, align: 'center' }),
  ]
  if (seed.subtitle) {
    elements.push(textElement('subtitle', seed.subtitle, {
      x: DECK_GRID.marginX,
      y: Math.round(H * 0.58),
      width: ctx.CW,
      height: Math.round(H * 0.1),
    }, { fontSize: 24, minFontSize: 16, color: theme.muted, align: 'center' }))
  }
  return elements
}

function tableElement(rows: string[][], box: Box, theme: DeckTheme, headerRow: boolean): DeckTableElement {
  const fontSize = rows.length > 9 ? 14 : rows.length > 6 ? 16 : 18
  return {
    id: newId('el'),
    type: 'table',
    name: '数据表格',
    role: 'table',
    x: Math.round(box.x),
    y: Math.round(box.y),
    width: Math.round(box.width),
    height: Math.round(box.height),
    rotation: 0,
    opacity: 1,
    rows,
    fontSize,
    color: theme.text,
    headerFill: theme.accent,
    headerColor: theme.accentText,
    borderColor: theme.border,
    headerRow,
  }
}

function chartElement(
  chart: NonNullable<CleanSeed['chart']>,
  box: Box,
  theme: DeckTheme,
): DeckChartElement {
  return {
    id: newId('el'),
    type: 'chart',
    name: '数据图表',
    role: 'chart',
    x: Math.round(box.x),
    y: Math.round(box.y),
    width: Math.round(box.width),
    height: Math.round(box.height),
    rotation: 0,
    opacity: 1,
    chartType: chart.chartType,
    labels: chart.labels,
    series: chart.series,
    colors: [...theme.chart],
    showLegend: true,
  }
}

/** 图文左右分栏：标题横跨全宽，正文与图片各占一侧，图片进固定 4:3 槽位。 */
function layoutImageSplit(ctx: LayoutContext, seed: CleanSeed, side: 'left' | 'right'): DeckElement[] {
  const image = seed.image!
  const { theme } = ctx
  const elements = headerElements(ctx, seed.title)
  const box = bodyBox(ctx)
  const imageWidth = Math.round(ctx.CW * 0.46)
  const textWidth = ctx.CW - imageWidth - DECK_GRID.gutter
  const imageHeight = Math.round(imageWidth * 0.75)
  const captionHeight = image.caption ? 34 : 0
  const blockHeight = imageHeight + (captionHeight > 0 ? captionHeight + 8 : 0)
  const imageY = box.y + Math.max(0, Math.round((box.height - blockHeight) / 2))
  const imageX = side === 'right' ? DECK_GRID.marginX + ctx.CW - imageWidth : DECK_GRID.marginX
  const textX = side === 'right' ? DECK_GRID.marginX : DECK_GRID.marginX + imageWidth + DECK_GRID.gutter

  elements.push(imageElement('image', image.src, image.alt, {
    x: imageX, y: imageY, width: imageWidth, height: imageHeight,
  }, image.fit, image.materialId))
  if (image.caption) {
    elements.push(textElement('caption', image.caption, {
      x: imageX, y: imageY + imageHeight + 8, width: imageWidth, height: captionHeight,
    }, { fontSize: 15, minFontSize: 11, color: theme.muted, lineHeight: 1.35 }))
  }
  const text = seed.bullets.length > 0 ? bulletsText(seed.bullets) : seed.subtitle
  if (text) {
    elements.push(textElement(seed.bullets.length > 0 ? 'body' : 'subtitle', text, {
      x: textX, y: box.y, width: textWidth, height: box.height,
    }, {
      fontSize: seed.bullets.length > 3 ? 22 : 24,
      minFontSize: 14,
      color: theme.text,
      lineHeight: 1.5,
    }))
  }
  return elements
}

/** 上下图文：横幅图片槽位在上，正文在下。 */
function layoutImageTop(ctx: LayoutContext, seed: CleanSeed): DeckElement[] {
  const image = seed.image!
  const { theme } = ctx
  const elements = headerElements(ctx, seed.title)
  const box = bodyBox(ctx)
  const imageHeight = Math.round(box.height * 0.42)
  const captionHeight = image.caption ? 34 : 0
  elements.push(imageElement('image', image.src, image.alt, {
    x: box.x, y: box.y, width: box.width, height: imageHeight,
  }, image.fit, image.materialId))
  if (image.caption) {
    elements.push(textElement('caption', image.caption, {
      x: box.x, y: box.y + imageHeight + 8, width: box.width, height: captionHeight,
    }, { fontSize: 15, minFontSize: 11, color: theme.muted, lineHeight: 1.35 }))
  }
  const textTop = box.y + imageHeight + (captionHeight > 0 ? captionHeight + 8 : 0) + 14
  const textHeight = Math.max(60, box.y + box.height - textTop)
  const text = seed.bullets.length > 0 ? bulletsText(seed.bullets) : seed.subtitle
  if (text) {
    elements.push(textElement(seed.bullets.length > 0 ? 'body' : 'subtitle', text, {
      x: box.x, y: textTop, width: box.width, height: textHeight,
    }, { fontSize: 22, minFontSize: 14, color: theme.text, lineHeight: 1.45 }))
  }
  return elements
}

/** 全幅图封面：图片铺满整页，上面压一层主题色遮罩，标题与副标题压在最上层。 */
function layoutImageCover(ctx: LayoutContext, seed: CleanSeed): DeckElement[] {
  const image = seed.image!
  const { theme, W, H } = ctx
  const titleTop = Math.round(H * 0.42)
  const elements: DeckElement[] = [
    imageElement('image', image.src, image.alt, { x: 0, y: 0, width: W, height: H }, 'cover', image.materialId),
    shapeElement('scrim', 'rect', { x: 0, y: 0, width: W, height: H }, theme.background, 0.62),
    shapeElement('accent-bar', 'rect', { x: DECK_GRID.marginX, y: titleTop - 26, width: 96, height: 6 }, theme.accent),
    textElement('title', seed.title, {
      x: DECK_GRID.marginX,
      y: titleTop,
      width: Math.round(ctx.CW * 0.72),
      height: Math.round(H * 0.26),
    }, { fontSize: 52, minFontSize: 30, fontWeight: 700, color: theme.text, lineHeight: 1.15 }),
  ]
  if (seed.subtitle) {
    elements.push(textElement('subtitle', seed.subtitle, {
      x: DECK_GRID.marginX,
      y: Math.round(H * 0.70),
      width: Math.round(ctx.CW * 0.68),
      height: Math.round(H * 0.12),
    }, { fontSize: 24, minFontSize: 16, color: theme.muted, lineHeight: 1.4 }))
  }
  return elements
}

export interface DeckLayoutResult {
  /** 实际采用的版式（图片版式缺图时会回退）。 */
  layout: string
  elements: DeckElement[]
  warnings: string[]
}

/** 把一页语义内容排成带坐标与字号的元素列表。 */
export function layoutSlide(seed: DeckSlideSeed, theme: DeckTheme, aspect: DeckAspect): DeckLayoutResult {
  const ctx = makeContext(theme, aspect)
  const cleaned = cleanSeed(seed)
  const warnings: string[] = []
  const requested = cleaned.layout
  const layout = resolveSlideLayout(seed)
  if (requested && isImageLayout(requested) && !cleaned.image) {
    warnings.push('图片缺失或格式不支持，已回退为文字版式')
  }

  let elements: DeckElement[]
  const gap = readDeckGap(seed.gap)
  if (layout === 'key-gap' && gap && cleaned.chart) {
    const header = contentHeader(ctx, `${gap.actualLabel} · ${gap.metric}`, '')
    const box = { x: DECK_GRID.marginX, y: header.bodyTop, width: 402, height: ctx.H - header.bodyTop - DECK_GRID.marginBottom }
    const chart = chartElement(cleaned.chart, { x: box.x + 454, y: box.y + 24, width: ctx.CW - 454, height: box.height - 48 }, theme)
    elements = [...header.elements, ...layoutGap(ctx, gap, gapActual(chart, gap), box), { ...chart, role: 'gap-chart', colors: [theme.muted] }]
  } else if (layout === 'conclusion-evidence') {
    elements = layoutConclusionEvidence(ctx, cleaned.title, cleaned.bullets)
  } else if (layout === 'cover') {
    elements = layoutCover(ctx, cleaned)
  } else if (layout === 'section') {
    elements = layoutSection(ctx, cleaned)
  } else if (layout === 'quote') {
    elements = layoutQuote(ctx, cleaned)
  } else if (layout === 'closing') {
    elements = layoutClosing(ctx, cleaned)
  } else if (layout === 'blank') {
    elements = []
  } else if (layout === 'image-right') {
    elements = layoutImageSplit(ctx, cleaned, 'right')
  } else if (layout === 'image-left') {
    elements = layoutImageSplit(ctx, cleaned, 'left')
  } else if (layout === 'image-top') {
    elements = layoutImageTop(ctx, cleaned)
  } else if (layout === 'image-cover') {
    elements = layoutImageCover(ctx, cleaned)
  } else if (layout === 'stats') {
    const header = contentHeader(ctx, cleaned.title, cleaned.subtitle)
    const box: Box = {
      x: DECK_GRID.marginX,
      y: header.bodyTop,
      width: ctx.CW,
      height: ctx.H - DECK_GRID.marginBottom - header.bodyTop,
    }
    elements = [...header.elements, ...statsCards(ctx, cleaned.stats, box)]
  } else if (layout === 'agenda') {
    const header = contentHeader(ctx, cleaned.title, cleaned.subtitle)
    const box: Box = {
      x: DECK_GRID.marginX,
      y: header.bodyTop,
      width: ctx.CW,
      height: ctx.H - DECK_GRID.marginBottom - header.bodyTop,
    }
    elements = [...header.elements, ...agendaList(ctx, cleaned.bullets, box)]
  } else if (layout === 'steps') {
    const header = contentHeader(ctx, cleaned.title, cleaned.subtitle)
    const box: Box = {
      x: DECK_GRID.marginX,
      y: header.bodyTop,
      width: ctx.CW,
      height: ctx.H - DECK_GRID.marginBottom - header.bodyTop,
    }
    elements = [...header.elements, ...stepFlow(ctx, cleaned.bullets, box)]
  } else if (layout === 'title-bullets' || (layout === 'two-column' && cleaned.bullets.length > 0)) {
    const header = contentHeader(ctx, cleaned.title, cleaned.subtitle)
    const box: Box = {
      x: DECK_GRID.marginX,
      y: header.bodyTop,
      width: ctx.CW,
      height: ctx.H - DECK_GRID.marginBottom - header.bodyTop,
    }
    elements = [...header.elements]
    if (layout === 'title-bullets') {
      if (cleaned.bullets.length > 0) elements.push(...bulletCards(ctx, cleaned.bullets, box))
      else if (cleaned.chart) elements.push(chartElement(cleaned.chart, box, ctx.theme))
      else if (cleaned.table) elements.push(tableElement(cleaned.table.rows, box, ctx.theme, cleaned.table.headerRow))
    } else {
      elements.push(...twoColumnCards(ctx, cleaned.bullets, box))
    }
  } else {
    // table / chart / 未知版式共用页头版式。
    const box = bodyBox(ctx)
    elements = headerElements(ctx, cleaned.title)
    if (layout === 'table' && cleaned.table) {
      elements.push(tableElement(cleaned.table.rows, box, theme, cleaned.table.headerRow))
    } else if (layout === 'chart' && cleaned.chart) {
      elements.push(chartElement(cleaned.chart, box, theme))
    } else if (cleaned.bullets.length > 0) {
      elements.push(...bulletBlocks(ctx, cleaned.bullets, box))
    } else if (cleaned.chart) {
      elements.push(chartElement(cleaned.chart, box, theme))
    } else if (cleaned.table) {
      elements.push(tableElement(cleaned.table.rows, box, theme, cleaned.table.headerRow))
    }
  }

  return { layout, elements: elements.slice(0, DECK_MAX_ELEMENTS_PER_SLIDE), warnings }
}

/**
 * 把一次文本改动重新收进文本框：只降字号、不放大。
 *
 * 用户或 Agent 把文字改长后，不重新适配就会溢出框外——预览被裁、导出
 * 又被 PowerPoint 自行缩一次，两边都不可预期。这里用与排版相同的
 * 测量把字号收到放得下为止。
 */
export function fitTextElement(
  element: DeckTextElement,
  options: { minFontSize?: number } = {},
): DeckTextElement {
  if (!element.text.trim()) return element
  const style: DeckTextStyle = {
    fontSize: element.fontSize,
    fontWeight: element.fontWeight,
    fontFamily: element.fontFamily,
    letterSpacing: element.letterSpacing,
    lineHeight: element.lineHeight,
  }
  const floor = options.minFontSize !== undefined
    ? Math.min(element.fontSize, Math.max(8, Math.round(options.minFontSize)))
    : Math.min(element.fontSize, Math.max(10, Math.round(element.fontSize * 0.6)))
  const fit = fitTextToBox(
    element.text,
    style,
    { width: element.width, height: element.height, padding: element.padding ?? 0 },
    { minFontSize: floor, widthSafety: 0.97 },
  )
  if (fit.fontSize >= element.fontSize) return element
  return { ...element, fontSize: fit.fontSize }
}
