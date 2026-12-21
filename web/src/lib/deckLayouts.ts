/**
 * 演示文稿的版式、默认文档、归一化与主题换色。
 * 这里只产出纯数据结构，不依赖 React 或浏览器 API（ID 生成有降级）。
 */
import {
  DECK_MAX_ELEMENTS_PER_SLIDE,
  DECK_MAX_SLIDES,
  DECK_STAGE_WIDTH,
  type DeckAspect,
  type DeckChartElement,
  type DeckDoc,
  type DeckElement,
  type DeckFontFamily,
  type DeckFontWeight,
  type DeckImageElement,
  type DeckShapeElement,
  type DeckSlide,
  type DeckSlideSeed,
  type DeckTableElement,
  type DeckTextAlign,
  type DeckTextElement,
  type DeckTheme,
  type DeckThemeId,
  type DeckVerticalAlign,
} from '@/types/deck'
import { deckColor, deckTheme, isDeckThemeId, stripHash } from './deckThemes'

const ALIGN_SET = new Set<DeckTextAlign>(['left', 'center', 'right'])
const VALIGN_SET = new Set<DeckVerticalAlign>(['top', 'middle', 'bottom'])
const FAMILY_SET = new Set<DeckFontFamily>(['sans', 'serif', 'mono'])
const WEIGHT_SET = new Set<DeckFontWeight>([400, 500, 600, 700])
const SHAPE_SET = new Set(['rect', 'roundRect', 'ellipse', 'line'])
const CHART_SET = new Set(['bar', 'line', 'pie'])
const MAX_IMAGE_SRC = 8_000_000

export function deckStageSize(aspect: DeckAspect): { width: number; height: number } {
  return { width: DECK_STAGE_WIDTH, height: aspect === '4:3' ? 960 : 720 }
}

function newId(prefix: string): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
    }
  } catch { /* fall through */ }
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

function clip(value: unknown, max: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  if (!trimmed) return fallback
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed
}

function num(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback
  return Math.min(max, Math.max(min, Math.round(n * 100) / 100))
}

interface ElementBaseFields {
  id: string
  type: DeckElement['type']
  name?: string
  role?: string
  x: number
  y: number
  width: number
  height: number
  rotation: number
  opacity: number
  locked?: boolean
  hidden?: boolean
}

function baseElement(raw: Record<string, unknown>, type: DeckElement['type'], index: number): ElementBaseFields {
  const id = typeof raw.id === 'string' && /^[A-Za-z0-9_-]{3,80}$/.test(raw.id) ? raw.id : newId(type)
  return {
    id,
    type,
    name: clip(raw.name, 80, `${type}-${index + 1}`),
    ...(typeof raw.role === 'string' && raw.role.trim() ? { role: clip(raw.role, 40) } : {}),
    x: num(raw.x, 80, -2000, 5000),
    y: num(raw.y, 80, -2000, 5000),
    width: num(raw.width, 320, 8, 4000),
    height: num(raw.height, 80, 8, 4000),
    rotation: num(raw.rotation, 0, -360, 360),
    opacity: num(raw.opacity, 1, 0, 1),
    ...(raw.locked === true ? { locked: true } : {}),
    ...(raw.hidden === true ? { hidden: true } : {}),
  }
}

export function normalizeDeckElement(raw: unknown, theme: DeckTheme, index = 0): DeckElement | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const type = record.type
  if (type === 'text') {
    const base = baseElement(record, 'text', index)
    const fill = typeof record.fill === 'string' && record.fill.trim() ? deckColor(record.fill, '') : ''
    const borderColor = typeof record.borderColor === 'string' && record.borderColor.trim() ? deckColor(record.borderColor, '') : ''
    const text: DeckTextElement = {
      ...base,
      type: 'text',
      text: clip(record.text, 8000),
      fontSize: num(record.fontSize, 24, 8, 200),
      fontWeight: WEIGHT_SET.has(record.fontWeight as DeckFontWeight) ? record.fontWeight as DeckFontWeight : 400,
      fontFamily: FAMILY_SET.has(record.fontFamily as DeckFontFamily) ? record.fontFamily as DeckFontFamily : 'sans',
      color: deckColor(record.color, theme.text),
      align: ALIGN_SET.has(record.align as DeckTextAlign) ? record.align as DeckTextAlign : 'left',
      valign: VALIGN_SET.has(record.valign as DeckVerticalAlign) ? record.valign as DeckVerticalAlign : 'top',
      lineHeight: num(record.lineHeight, 1.35, 1, 2.5),
      letterSpacing: num(record.letterSpacing, 0, -2, 12),
      ...(fill ? { fill } : {}),
      ...(borderColor ? { borderColor } : {}),
      ...(typeof record.borderWidth === 'number' ? { borderWidth: num(record.borderWidth, 1, 0, 20) } : {}),
      ...(typeof record.padding === 'number' ? { padding: num(record.padding, 0, 0, 80) } : {}),
    }
    return text
  }
  if (type === 'shape') {
    const base = baseElement(record, 'shape', index)
    const shape: DeckShapeElement = {
      ...base,
      type: 'shape',
      shape: SHAPE_SET.has(String(record.shape)) ? record.shape as DeckShapeElement['shape'] : 'rect',
      fill: typeof record.fill === 'string' && record.fill.trim() ? deckColor(record.fill, 'transparent') : theme.accent,
      stroke: typeof record.stroke === 'string' && record.stroke.trim() ? deckColor(record.stroke, 'transparent') : 'transparent',
      strokeWidth: num(record.strokeWidth, 0, 0, 40),
      ...(typeof record.radius === 'number' ? { radius: num(record.radius, 12, 0, 400) } : {}),
    }
    return shape
  }
  if (type === 'image') {
    const base = baseElement(record, 'image', index)
    const src = typeof record.src === 'string' ? record.src : ''
    if (!src.startsWith('data:image/') || src.length > MAX_IMAGE_SRC) return null
    const image: DeckImageElement = {
      ...base,
      type: 'image',
      src,
      alt: clip(record.alt, 200),
      fit: record.fit === 'contain' ? 'contain' : 'cover',
      ...(typeof record.radius === 'number' ? { radius: num(record.radius, 0, 0, 200) } : {}),
    }
    return image
  }
  if (type === 'table') {
    const base = baseElement(record, 'table', index)
    const rows = Array.isArray(record.rows)
      ? record.rows.slice(0, 30).map((row) => (
        Array.isArray(row) ? row.slice(0, 12).map((cell) => clip(cell, 400)) : []
      )).filter((row) => row.length > 0)
      : []
    if (rows.length === 0) return null
    const table: DeckTableElement = {
      ...base,
      type: 'table',
      rows,
      fontSize: num(record.fontSize, 18, 8, 72),
      color: deckColor(record.color, theme.text),
      headerFill: deckColor(record.headerFill, theme.accent),
      headerColor: deckColor(record.headerColor, theme.accentText),
      borderColor: deckColor(record.borderColor, theme.border),
      headerRow: record.headerRow !== false,
    }
    return table
  }
  if (type === 'chart') {
    const base = baseElement(record, 'chart', index)
    const labels = Array.isArray(record.labels)
      ? record.labels.slice(0, 30).map((label) => clip(label, 60))
      : []
    const series = Array.isArray(record.series)
      ? record.series.slice(0, 6).flatMap((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return []
        const entry = item as Record<string, unknown>
        const values = Array.isArray(entry.values)
          ? entry.values.slice(0, 30).map((value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0))
          : []
        if (values.length === 0) return []
        return [{ name: clip(entry.name, 60, '系列'), values }]
      })
      : []
    if (labels.length === 0 || series.length === 0) return null
    const rawColors = Array.isArray(record.colors)
      ? record.colors.map((color) => deckColor(color, '')).filter(Boolean)
      : []
    const chart: DeckChartElement = {
      ...base,
      type: 'chart',
      chartType: CHART_SET.has(String(record.chartType)) ? record.chartType as DeckChartElement['chartType'] : 'bar',
      labels,
      series,
      colors: rawColors.length > 0 ? rawColors.slice(0, 8) : [...theme.chart],
      showLegend: record.showLegend !== false,
    }
    return chart
  }
  return null
}

function normalizeSlide(raw: unknown, theme: DeckTheme): DeckSlide | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const elements = Array.isArray(record.elements)
    ? record.elements.slice(0, DECK_MAX_ELEMENTS_PER_SLIDE)
      .map((item, elementIndex) => normalizeDeckElement(item, theme, elementIndex))
      .filter((item): item is DeckElement => Boolean(item))
    : []
  return {
    id: typeof record.id === 'string' && /^[A-Za-z0-9_-]{3,80}$/.test(record.id) ? record.id : newId('slide'),
    layout: clip(record.layout, 40, 'blank'),
    background: deckColor(record.background, theme.background),
    elements,
    notes: clip(record.notes, 5000),
    ...(record.hidden === true ? { hidden: true } : {}),
  }
}

export function normalizeDeckDoc(raw: unknown): DeckDoc {
  const record = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const themeId: DeckThemeId = isDeckThemeId(record.themeId) ? record.themeId : 'midnight'
  const theme = deckTheme(themeId)
  const aspect: DeckAspect = record.aspect === '4:3' ? '4:3' : '16:9'
  const slides = Array.isArray(record.slides)
    ? record.slides.slice(0, DECK_MAX_SLIDES)
      .map((item) => normalizeSlide(item, theme))
      .filter((item): item is DeckSlide => Boolean(item))
    : []
  const now = Date.now()
  const createdAt = typeof record.createdAt === 'number' && Number.isFinite(record.createdAt) ? record.createdAt : now
  const updatedAt = typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt) ? record.updatedAt : createdAt
  const doc: DeckDoc = {
    version: 1,
    id: typeof record.id === 'string' && /^[A-Za-z0-9_-]{3,80}$/.test(record.id) ? record.id : newId('deck'),
    title: clip(record.title, 160, '未命名演示'),
    aspect,
    themeId,
    slides: slides.length > 0 ? slides : [createSlideFromSeed({ layout: 'cover', title: '未命名演示' }, theme, aspect)],
    revision: Math.max(0, Math.floor(typeof record.revision === 'number' && Number.isFinite(record.revision) ? record.revision : 0)),
    createdAt,
    updatedAt,
    ...(typeof record.sourcePath === 'string' && record.sourcePath.trim() ? { sourcePath: record.sourcePath.slice(0, 1024) } : {}),
    ...(Array.isArray(record.importWarnings)
      ? { importWarnings: record.importWarnings.filter((item): item is string => typeof item === 'string').slice(0, 20).map((item) => item.slice(0, 300)) }
      : {}),
  }
  return doc
}

function textElement(
  role: string,
  text: string,
  x: number,
  y: number,
  width: number,
  height: number,
  style: Partial<DeckTextElement> & { color: string; fontSize: number },
): DeckTextElement {
  return {
    id: newId('el'),
    type: 'text',
    name: role,
    role,
    x,
    y,
    width,
    height,
    rotation: 0,
    opacity: 1,
    text,
    fontWeight: 400,
    fontFamily: 'sans',
    align: 'left',
    valign: 'top',
    lineHeight: 1.35,
    letterSpacing: 0,
    ...style,
  }
}

function shapeElement(
  role: string,
  shape: DeckShapeElement['shape'],
  x: number,
  y: number,
  width: number,
  height: number,
  fill: string,
): DeckShapeElement {
  return {
    id: newId('el'),
    type: 'shape',
    name: role,
    role,
    x,
    y,
    width,
    height,
    rotation: 0,
    opacity: 1,
    shape,
    fill,
    stroke: 'transparent',
    strokeWidth: 0,
  }
}

function bulletsText(bullets: string[]): string {
  return bullets.map((line) => `• ${line}`).join('\n')
}

/** 把版式种子变成带真实元素坐标的幻灯片；Agent 与 UI 新建页面都走这里。 */
export function createSlideFromSeed(seed: DeckSlideSeed, theme: DeckTheme, aspect: DeckAspect): DeckSlide {
  const { width: W, height: H } = deckStageSize(aspect)
  const background = deckColor(seed.background, theme.background)
  const title = clip(seed.title, 220, '未命名幻灯片')
  const subtitle = clip(seed.subtitle, 400)
  const bullets = (Array.isArray(seed.bullets) ? seed.bullets : [])
    .map((line) => clip(line, 600))
    .filter(Boolean)
    .slice(0, 12)
  const layout = seed.layout || (seed.table ? 'table' : seed.chart ? 'chart' : bullets.length > 0 ? 'title-bullets' : 'section')
  const elements: DeckElement[] = []
  const margin = 88

  if (layout === 'cover') {
    elements.push(shapeElement('accent-bar', 'rect', margin, H - 78, W - margin * 2, 8, theme.accent))
    elements.push(textElement('eyebrow', 'MAXMA · 演示', margin, H * 0.16, W - margin * 2, 34, {
      fontSize: 18, fontWeight: 700, color: theme.accent, letterSpacing: 2,
    }))
    elements.push(textElement('title', title, margin, H * 0.27, W - margin * 2, H * 0.24, {
      fontSize: aspect === '4:3' ? 58 : 56, fontWeight: 700, color: theme.text, valign: 'bottom', lineHeight: 1.15,
    }))
    if (subtitle) {
      elements.push(textElement('subtitle', subtitle, margin, H * 0.57, W - margin * 2, H * 0.14, {
        fontSize: 24, color: theme.muted, lineHeight: 1.4,
      }))
    }
  } else if (layout === 'section') {
    elements.push(shapeElement('accent-bar', 'rect', margin, H * 0.31, 96, 8, theme.accent))
    elements.push(textElement('title', title, margin, H * 0.36, W - margin * 2, H * 0.2, {
      fontSize: 48, fontWeight: 700, color: theme.text, lineHeight: 1.2,
    }))
    if (subtitle) {
      elements.push(textElement('subtitle', subtitle, margin, H * 0.59, W - margin * 2, H * 0.12, {
        fontSize: 24, color: theme.muted,
      }))
    }
  } else if (layout === 'quote') {
    const quote = clip(seed.quote || title, 1200)
    elements.push(shapeElement('accent-bar', 'rect', margin, H * 0.24, 8, H * 0.34, theme.accent))
    elements.push(textElement('quote', `“${quote}”`, margin + 40, H * 0.23, W - margin * 2 - 40, H * 0.38, {
      fontSize: 38, fontWeight: 500, color: theme.text, lineHeight: 1.4,
    }))
    if (seed.attribution) {
      elements.push(textElement('attribution', `— ${clip(seed.attribution, 160)}`, margin + 40, H * 0.66, W - margin * 2 - 40, 60, {
        fontSize: 22, color: theme.muted,
      }))
    }
  } else if (layout === 'closing') {
    elements.push(shapeElement('accent-bar', 'rect', W / 2 - 48, H * 0.3, 96, 8, theme.accent))
    elements.push(textElement('title', title, margin, H * 0.36, W - margin * 2, H * 0.18, {
      fontSize: 52, fontWeight: 700, color: theme.text, align: 'center',
    }))
    if (subtitle) {
      elements.push(textElement('subtitle', subtitle, margin, H * 0.58, W - margin * 2, H * 0.1, {
        fontSize: 24, color: theme.muted, align: 'center',
      }))
    }
  } else if (layout === 'blank') {
    // 留白页：不预置元素，交给用户或 Agent 精确摆放。
  } else {
    const titleY = H * 0.09
    elements.push(textElement('title', title, margin, titleY, W - margin * 2, H * 0.1, {
      fontSize: 38, fontWeight: 700, color: theme.text, valign: 'bottom',
    }))
    elements.push(shapeElement('accent-bar', 'rect', margin, H * 0.205, 96, 6, theme.accent))
    if (layout === 'two-column' && bullets.length > 0) {
      const half = Math.ceil(bullets.length / 2)
      const columnWidth = (W - margin * 2 - 40) / 2
      elements.push(textElement('body-left', bulletsText(bullets.slice(0, half)), margin, H * 0.26, columnWidth, H * 0.62, {
        fontSize: 22, color: theme.text, lineHeight: 1.5,
      }))
      if (bullets.length > half) {
        elements.push(textElement('body-right', bulletsText(bullets.slice(half)), margin + columnWidth + 40, H * 0.26, columnWidth, H * 0.62, {
          fontSize: 22, color: theme.text, lineHeight: 1.5,
        }))
      }
    } else if (bullets.length > 0) {
      const bodySize = bullets.length > 7 ? 20 : bullets.length > 5 ? 22 : 24
      elements.push(textElement('body', bulletsText(bullets), margin, H * 0.26, W - margin * 2, H * 0.63, {
        fontSize: bodySize, color: theme.text, lineHeight: 1.5,
      }))
    }
    if (layout === 'table' && seed.table?.rows?.length) {
      const table: DeckTableElement = {
        id: newId('el'), type: 'table', name: '数据表格', role: 'table',
        x: margin, y: H * 0.25, width: W - margin * 2, height: H * 0.64,
        rotation: 0, opacity: 1,
        rows: seed.table.rows.slice(0, 30).map((row) => row.slice(0, 12).map((cell) => clip(cell, 400))),
        fontSize: 18, color: theme.text, headerFill: theme.accent, headerColor: theme.accentText, borderColor: theme.border,
        headerRow: seed.table.headerRow !== false,
      }
      elements.push(table)
    }
    if (layout === 'chart' && seed.chart?.labels?.length && seed.chart.series?.length) {
      const chart: DeckChartElement = {
        id: newId('el'), type: 'chart', name: '数据图表', role: 'chart',
        x: margin, y: H * 0.25, width: W - margin * 2, height: H * 0.64,
        rotation: 0, opacity: 1,
        chartType: CHART_SET.has(String(seed.chart.chartType)) ? seed.chart.chartType as DeckChartElement['chartType'] : 'bar',
        labels: seed.chart.labels.slice(0, 30).map((label) => clip(label, 60)),
        series: seed.chart.series.slice(0, 6).map((item) => ({
          name: clip(item.name, 60, '系列'),
          values: item.values.slice(0, 30).map((value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)),
        })),
        colors: [...theme.chart],
        showLegend: true,
      }
      elements.push(chart)
    }
  }

  return {
    id: newId('slide'),
    layout,
    background,
    elements: elements.slice(0, DECK_MAX_ELEMENTS_PER_SLIDE),
    notes: clip(seed.notes, 5000),
  }
}

export function createDeckDoc(params: {
  id?: string
  title?: string
  subtitle?: string
  themeId?: DeckThemeId
  aspect?: DeckAspect
} = {}): DeckDoc {
  const themeId = isDeckThemeId(params.themeId) ? params.themeId : 'midnight'
  const theme = deckTheme(themeId)
  const aspect: DeckAspect = params.aspect === '4:3' ? '4:3' : '16:9'
  const title = clip(params.title, 160, '未命名演示')
  const now = Date.now()
  const slide = createSlideFromSeed({
    layout: 'cover',
    title,
    ...(params.subtitle ? { subtitle: params.subtitle } : {}),
    notes: '双击标题或副标题开始编辑；在左侧添加幻灯片，或让 Maxma 继续生成。',
  }, theme, aspect)
  return {
    version: 1,
    id: params.id && /^[A-Za-z0-9_-]{3,80}$/.test(params.id) ? params.id : newId('deck'),
    title,
    aspect,
    themeId,
    slides: [slide],
    revision: 0,
    createdAt: now,
    updatedAt: now,
  }
}

export function slideTitle(slide: DeckSlide): string {
  const byRole = slide.elements.find((element) => element.type === 'text' && element.role === 'title')
  if (byRole && byRole.type === 'text' && byRole.text.trim()) return byRole.text.trim().split('\n')[0]!.slice(0, 120)
  const anyText = slide.elements.find((element) => element.type === 'text' && element.text.trim())
  if (anyText && anyText.type === 'text') return anyText.text.trim().split('\n')[0]!.slice(0, 120)
  return '空白幻灯片'
}

function mapColor(value: string, mapping: Map<string, string>): string {
  if (!value || !value.startsWith('#')) return value
  const key = stripHash(value).slice(0, 6)
  const mapped = mapping.get(key)
  return mapped ? `#${mapped}` : value
}

/** 切换主题：把主题调色板里的颜色映射到新主题，用户自定义颜色保持不动。 */
export function applyDeckTheme(deck: DeckDoc, themeId: DeckThemeId): DeckDoc {
  const oldTheme = deckTheme(deck.themeId)
  const newTheme = deckTheme(themeId)
  if (oldTheme.id === newTheme.id) return deck
  const mapping = new Map<string, string>()
  const pairs: Array<[string, string]> = [
    [oldTheme.background, newTheme.background],
    [oldTheme.surface, newTheme.surface],
    [oldTheme.text, newTheme.text],
    [oldTheme.muted, newTheme.muted],
    [oldTheme.accent, newTheme.accent],
    [oldTheme.accentSoft, newTheme.accentSoft],
    [oldTheme.accentText, newTheme.accentText],
    [oldTheme.border, newTheme.border],
  ]
  for (let index = 0; index < Math.max(oldTheme.chart.length, newTheme.chart.length); index += 1) {
    const from = oldTheme.chart[index]
    const to = newTheme.chart[index]
    if (from && to) pairs.push([from, to])
  }
  for (const [from, to] of pairs) {
    if (from && to) mapping.set(stripHash(from), stripHash(to))
  }
  const recolor = (value: string) => mapColor(value, mapping)
  const slides = deck.slides.map((slide) => ({
    ...slide,
    background: recolor(slide.background),
    elements: slide.elements.map((element): DeckElement => {
      if (element.type === 'text') {
        return {
          ...element,
          color: recolor(element.color),
          ...(element.fill ? { fill: recolor(element.fill) } : {}),
          ...(element.borderColor ? { borderColor: recolor(element.borderColor) } : {}),
        }
      }
      if (element.type === 'shape') {
        return { ...element, fill: recolor(element.fill), stroke: recolor(element.stroke) }
      }
      if (element.type === 'table') {
        return {
          ...element,
          color: recolor(element.color),
          headerFill: recolor(element.headerFill),
          headerColor: recolor(element.headerColor),
          borderColor: recolor(element.borderColor),
        }
      }
      if (element.type === 'chart') {
        return { ...element, colors: element.colors.map(recolor) }
      }
      return element
    }),
  }))
  return { ...deck, themeId, slides }
}