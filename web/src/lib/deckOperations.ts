/**
 * 演示文稿增量操作：Agent 的 deck_apply 与 UI 的快捷动作都走同一套纯函数。
 * 一次调用是原子的：任一操作失败，整份文档不落盘、不产生撤销记录。
 */
import {
  DECK_MAX_ELEMENTS_PER_SLIDE,
  DECK_MAX_SLIDES,
  type DeckDoc,
  type DeckElement,
  type DeckSlide,
  type DeckSlideSeed,
  type DeckSummary,
  type DeckTableElement,
  type DeckTextElement,
} from '@/types/deck'
import { deckTheme, deckColor } from './deckThemes'
import {
  applyDeckTheme,
  createSlideFromSeed,
  deckStageSize,
  normalizeDeckDoc,
  normalizeDeckElement,
  slideTitle,
} from './deckLayouts'

const MAX_OPERATIONS = 60
const MUTATING_EXISTING = new Set([
  'update_slide',
  'remove_slide',
  'move_slide',
  'duplicate_slide',
  'update_element',
  'remove_element',
  'set_theme',
  'set_title',
])

export interface DeckApplyOptions {
  baseRevision?: number
  defaultSlideId?: string | null
}

export interface DeckApplyResult {
  deck: DeckDoc
  changed: boolean
  addedSlideIds: string[]
  addedElementIds: string[]
  touchedSlideIds: string[]
  selectedSlideId: string | null
  messages: string[]
}

function cloneDeck(deck: DeckDoc): DeckDoc {
  if (typeof structuredClone === 'function') {
    try { return structuredClone(deck) } catch { /* fall through */ }
  }
  return JSON.parse(JSON.stringify(deck)) as DeckDoc
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('操作必须是对象')
  }
  return value as Record<string, unknown>
}

function clip(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed
}

function stringList(value: unknown, maxItems = 20, maxChars = 800): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => clip(item, maxChars))
    .filter(Boolean)
    .slice(0, maxItems)
}

function newId(prefix: string): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
    }
  } catch { /* fall through */ }
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

function findSlideIndex(deck: DeckDoc, raw: Record<string, unknown>, defaultSlideId?: string | null): number {
  const slideId = typeof raw.slideId === 'string' ? raw.slideId : ''
  if (slideId) {
    const index = deck.slides.findIndex((slide) => slide.id === slideId)
    if (index < 0) throw new Error(`找不到幻灯片 ${slideId}`)
    return index
  }
  if (typeof raw.index === 'number' && Number.isFinite(raw.index)) {
    const index = Math.trunc(raw.index)
    if (index < 0 || index >= deck.slides.length) throw new Error(`幻灯片索引越界：${index}`)
    return index
  }
  if (defaultSlideId) {
    const index = deck.slides.findIndex((slide) => slide.id === defaultSlideId)
    if (index >= 0) return index
  }
  return deck.slides.length - 1
}

function slideSeedFromRecord(raw: Record<string, unknown>): DeckSlideSeed {
  const nested = raw.seed && typeof raw.seed === 'object' && !Array.isArray(raw.seed)
    ? raw.seed as Record<string, unknown>
    : raw
  const seed: DeckSlideSeed = {
    layout: clip(nested.layout, 40) || undefined,
    title: clip(nested.title, 220) || undefined,
    subtitle: clip(nested.subtitle, 400) || undefined,
    bullets: stringList(nested.bullets, 12, 600),
    notes: clip(nested.notes, 5000) || undefined,
    background: typeof nested.background === 'string' && nested.background.trim() ? nested.background.trim() : undefined,
    quote: clip(nested.quote, 1200) || undefined,
    attribution: clip(nested.attribution, 160) || undefined,
  }
  if (nested.table && typeof nested.table === 'object' && !Array.isArray(nested.table)) {
    const table = nested.table as Record<string, unknown>
    if (Array.isArray(table.rows)) {
      seed.table = {
        rows: table.rows.slice(0, 30).map((row) => (
          Array.isArray(row) ? row.slice(0, 12).map((cell) => clip(cell, 400)) : []
        )).filter((row) => row.length > 0),
        headerRow: table.headerRow !== false,
      }
    }
  }
  if (nested.chart && typeof nested.chart === 'object' && !Array.isArray(nested.chart)) {
    const chart = nested.chart as Record<string, unknown>
    if (Array.isArray(chart.labels) && Array.isArray(chart.series)) {
      seed.chart = {
        chartType: chart.chartType === 'line' || chart.chartType === 'pie' ? chart.chartType : 'bar',
        labels: stringList(chart.labels, 30, 60),
        series: chart.series.slice(0, 6).flatMap((item) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) return []
          const entry = item as Record<string, unknown>
          const values = Array.isArray(entry.values)
            ? entry.values.slice(0, 30).map((value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0))
            : []
          if (values.length === 0) return []
          return [{ name: clip(entry.name, 60) || '系列', values }]
        }),
      }
    }
  }
  return seed
}

function ensureTextElement(
  slide: DeckSlide,
  deck: DeckDoc,
  role: 'title' | 'subtitle' | 'body',
  text: string,
): void {
  const theme = deckTheme(deck.themeId)
  const { width: W, height: H } = deckStageSize(deck.aspect)
  const existing = slide.elements.find((element) => element.type === 'text' && element.role === role)
  if (existing && existing.type === 'text') {
    existing.text = text
    return
  }
  const margin = 88
  const defaults: Record<typeof role, { x: number; y: number; width: number; height: number; fontSize: number; color: string; weight: number }> = {
    title: { x: margin, y: H * 0.09, width: W - margin * 2, height: H * 0.1, fontSize: 38, color: theme.text, weight: 700 },
    subtitle: { x: margin, y: H * 0.58, width: W - margin * 2, height: H * 0.12, fontSize: 24, color: theme.muted, weight: 400 },
    body: { x: margin, y: H * 0.26, width: W - margin * 2, height: H * 0.63, fontSize: 24, color: theme.text, weight: 400 },
  }
  const style = defaults[role]
  const element: DeckTextElement = {
    id: newId('el'),
    type: 'text',
    name: role,
    role,
    x: style.x,
    y: style.y,
    width: style.width,
    height: style.height,
    rotation: 0,
    opacity: 1,
    text,
    fontSize: style.fontSize,
    fontWeight: style.weight as DeckTextElement['fontWeight'],
    fontFamily: 'sans',
    color: style.color,
    align: 'left',
    valign: 'top',
    lineHeight: 1.4,
    letterSpacing: 0,
  }
  slide.elements.push(element)
}

function updateSlideContent(slide: DeckSlide, deck: DeckDoc, patch: Record<string, unknown>): boolean {
  let changed = false
  if (typeof patch.notes === 'string') {
    slide.notes = clip(patch.notes, 5000)
    changed = true
  }
  if (typeof patch.background === 'string' && patch.background.trim()) {
    slide.background = deckColor(patch.background, slide.background)
    changed = true
  }
  if (typeof patch.layout === 'string' && patch.layout.trim()) {
    slide.layout = clip(patch.layout, 40)
    changed = true
  }
  if (typeof patch.title === 'string') {
    ensureTextElement(slide, deck, 'title', clip(patch.title, 220))
    changed = true
  }
  if (typeof patch.subtitle === 'string') {
    ensureTextElement(slide, deck, 'subtitle', clip(patch.subtitle, 400))
    changed = true
  }
  if (Array.isArray(patch.bullets)) {
    const bullets = stringList(patch.bullets, 12, 600)
    const text = bullets.map((line) => `• ${line}`).join('\n')
    const left = slide.elements.find((element) => element.type === 'text' && element.role === 'body-left')
    const right = slide.elements.find((element) => element.type === 'text' && element.role === 'body-right')
    if (left && left.type === 'text' && right && right.type === 'text') {
      const half = Math.ceil(bullets.length / 2)
      left.text = bullets.slice(0, half).map((line) => `• ${line}`).join('\n')
      right.text = bullets.slice(half).map((line) => `• ${line}`).join('\n')
    } else {
      ensureTextElement(slide, deck, 'body', text)
    }
    changed = true
  }
  return changed
}

function normalizeChartPatch(patch: Record<string, unknown>): void {
  // chart/table 的完整替换由 update_element 承担；这里只做类型守卫，避免把任意值写进文档。
  if (patch.rows !== undefined && !Array.isArray(patch.rows)) delete patch.rows
  if (patch.labels !== undefined && !Array.isArray(patch.labels)) delete patch.labels
  if (patch.series !== undefined && !Array.isArray(patch.series)) delete patch.series
}

export function applyDeckOperations(
  input: DeckDoc,
  rawOperations: unknown,
  options: DeckApplyOptions = {},
): DeckApplyResult {
  const current = normalizeDeckDoc(input)
  if (!Array.isArray(rawOperations) || rawOperations.length === 0) {
    throw new Error('operations 至少需要一项')
  }
  if (rawOperations.length > MAX_OPERATIONS) {
    throw new Error(`operations 最多 ${MAX_OPERATIONS} 项`)
  }
  if (typeof options.baseRevision === 'number' && Number.isFinite(options.baseRevision)) {
    const hasExistingMutation = rawOperations.some((item) => (
      item && typeof item === 'object' && MUTATING_EXISTING.has(String((item as Record<string, unknown>).op ?? ''))
    ))
    if (hasExistingMutation && Math.floor(options.baseRevision) !== current.revision) {
      throw new Error(`演示文稿已被修改（当前版本 ${current.revision}，提交版本 ${options.baseRevision}）。请先调用 deck_read 获取最新内容再重试。`)
    }
  }

  const deck = cloneDeck(current)
  const theme = deckTheme(deck.themeId)
  const addedSlideIds: string[] = []
  const addedElementIds: string[] = []
  const touchedSlideIds = new Set<string>()
  const messages: string[] = []
  let changed = false
  let selectedSlideId: string | null = options.defaultSlideId ?? deck.slides[0]?.id ?? null
  let lastAddedSlideId: string | null = null

  for (let index = 0; index < rawOperations.length; index += 1) {
    const raw = asRecord(rawOperations[index])
    const op = typeof raw.op === 'string' ? raw.op : ''
    try {
      if (op === 'add_slide') {
        if (deck.slides.length >= DECK_MAX_SLIDES) throw new Error(`最多 ${DECK_MAX_SLIDES} 张幻灯片`)
        const seed = slideSeedFromRecord(raw)
        const slide = createSlideFromSeed(seed, theme, deck.aspect)
        let insertAt = deck.slides.length
        if (typeof raw.afterSlideId === 'string' && raw.afterSlideId) {
          const after = deck.slides.findIndex((item) => item.id === raw.afterSlideId)
          if (after < 0) throw new Error(`afterSlideId 不存在：${raw.afterSlideId}`)
          insertAt = after + 1
        } else if (typeof raw.index === 'number' && Number.isFinite(raw.index)) {
          insertAt = Math.max(0, Math.min(deck.slides.length, Math.trunc(raw.index)))
        }
        deck.slides.splice(insertAt, 0, slide)
        addedSlideIds.push(slide.id)
        touchedSlideIds.add(slide.id)
        lastAddedSlideId = slide.id
        selectedSlideId = slide.id
        changed = true
        messages.push(`已新增第 ${insertAt + 1} 页：${slideTitle(slide)}`)
        continue
      }
      if (op === 'update_slide') {
        const slideIndex = findSlideIndex(deck, raw, options.defaultSlideId)
        const slide = deck.slides[slideIndex]!
        const patch = raw.patch && typeof raw.patch === 'object' && !Array.isArray(raw.patch)
          ? raw.patch as Record<string, unknown>
          : raw
        if (updateSlideContent(slide, deck, patch)) {
          touchedSlideIds.add(slide.id)
          changed = true
          messages.push(`已更新第 ${slideIndex + 1} 页`)
        }
        continue
      }
      if (op === 'remove_slide') {
        if (deck.slides.length <= 1) throw new Error('演示文稿至少保留一张幻灯片')
        const slideIndex = findSlideIndex(deck, raw, options.defaultSlideId)
        const [removed] = deck.slides.splice(slideIndex, 1)
        if (removed) {
          touchedSlideIds.delete(removed.id)
          changed = true
          messages.push(`已删除第 ${slideIndex + 1} 页`)
          selectedSlideId = deck.slides[Math.min(slideIndex, deck.slides.length - 1)]?.id ?? null
        }
        continue
      }
      if (op === 'move_slide') {
        const slideIndex = findSlideIndex(deck, raw, options.defaultSlideId)
        const toIndex = typeof raw.toIndex === 'number' && Number.isFinite(raw.toIndex)
          ? Math.max(0, Math.min(deck.slides.length - 1, Math.trunc(raw.toIndex)))
          : slideIndex
        if (toIndex !== slideIndex) {
          const [moved] = deck.slides.splice(slideIndex, 1)
          if (moved) deck.slides.splice(toIndex, 0, moved)
          changed = true
          messages.push(`已把第 ${slideIndex + 1} 页移动到第 ${toIndex + 1} 页`)
        }
        continue
      }
      if (op === 'duplicate_slide') {
        if (deck.slides.length >= DECK_MAX_SLIDES) throw new Error(`最多 ${DECK_MAX_SLIDES} 张幻灯片`)
        const slideIndex = findSlideIndex(deck, raw, options.defaultSlideId)
        const source = deck.slides[slideIndex]!
        const copy: DeckSlide = {
          ...source,
          id: newId('slide'),
          elements: source.elements.map((element) => ({ ...element, id: newId('el') })),
        }
        const insertAt = Math.min(deck.slides.length, slideIndex + 1)
        deck.slides.splice(insertAt, 0, copy)
        addedSlideIds.push(copy.id)
        touchedSlideIds.add(copy.id)
        selectedSlideId = copy.id
        changed = true
        messages.push(`已复制第 ${slideIndex + 1} 页`)
        continue
      }
      if (op === 'set_theme') {
        const nextTheme = typeof raw.themeId === 'string' ? raw.themeId : ''
        const next = applyDeckTheme(deck, nextTheme as DeckDoc['themeId'])
        if (next !== deck) {
          deck.themeId = next.themeId
          deck.slides = next.slides
          changed = true
          messages.push('已切换主题')
        }
        continue
      }
      if (op === 'set_title') {
        const title = clip(raw.title, 160)
        if (!title) throw new Error('title 不能为空')
        deck.title = title
        if (typeof raw.subtitle === 'string' && deck.slides[0]) {
          updateSlideContent(deck.slides[0], deck, { subtitle: raw.subtitle })
        }
        changed = true
        messages.push('已更新演示标题')
        continue
      }
      if (op === 'select_slide') {
        const slideIndex = findSlideIndex(deck, raw, options.defaultSlideId)
        selectedSlideId = deck.slides[slideIndex]!.id
        continue
      }
      if (op === 'add_element') {
        const slideIndex = findSlideIndex(deck, raw, lastAddedSlideId ?? options.defaultSlideId)
        const slide = deck.slides[slideIndex]!
        if (slide.elements.length >= DECK_MAX_ELEMENTS_PER_SLIDE) {
          throw new Error(`单页最多 ${DECK_MAX_ELEMENTS_PER_SLIDE} 个元素`)
        }
        const rawElement = raw.element && typeof raw.element === 'object' && !Array.isArray(raw.element)
          ? raw.element as Record<string, unknown>
          : raw
        if (typeof rawElement.type !== 'string') throw new Error('add_element 需要 element.type')
        const element = normalizeDeckElement(rawElement, theme, slide.elements.length)
        if (!element) throw new Error(`无法创建 ${String(rawElement.type)} 元素（缺少必要字段或图片过大）`)
        while (slide.elements.some((item) => item.id === element.id)) element.id = newId('el')
        slide.elements.push(element)
        addedElementIds.push(element.id)
        touchedSlideIds.add(slide.id)
        changed = true
        messages.push(`已在第 ${slideIndex + 1} 页添加元素`)
        continue
      }
      if (op === 'update_element') {
        const slideIndex = findSlideIndex(deck, raw, options.defaultSlideId)
        const slide = deck.slides[slideIndex]!
        const elementId = typeof raw.elementId === 'string' ? raw.elementId : ''
        const targetIndex = slide.elements.findIndex((element) => element.id === elementId)
        if (targetIndex < 0) throw new Error(`第 ${slideIndex + 1} 页找不到元素 ${elementId}`)
        const target = slide.elements[targetIndex]!
        const patch = raw.patch && typeof raw.patch === 'object' && !Array.isArray(raw.patch)
          ? raw.patch as Record<string, unknown>
          : {}
        normalizeChartPatch(patch)
        const merged = { ...target, ...patch, id: target.id, type: target.type } as Record<string, unknown>
        const normalized = normalizeDeckElement(merged, theme, targetIndex)
        if (!normalized) throw new Error('更新后的元素不合法')
        slide.elements[targetIndex] = normalized
        touchedSlideIds.add(slide.id)
        changed = true
        messages.push(`已更新元素 ${elementId}`)
        continue
      }
      if (op === 'remove_element') {
        const slideIndex = findSlideIndex(deck, raw, options.defaultSlideId)
        const slide = deck.slides[slideIndex]!
        const elementId = typeof raw.elementId === 'string' ? raw.elementId : ''
        const targetIndex = slide.elements.findIndex((element) => element.id === elementId)
        if (targetIndex < 0) throw new Error(`第 ${slideIndex + 1} 页找不到元素 ${elementId}`)
        slide.elements.splice(targetIndex, 1)
        touchedSlideIds.add(slide.id)
        changed = true
        messages.push(`已移除元素 ${elementId}`)
        continue
      }
      if (op === 'add_table') {
        const slideIndex = findSlideIndex(deck, raw, options.defaultSlideId)
        const slide = deck.slides[slideIndex]!
        const table: DeckTableElement = {
          id: newId('el'), type: 'table', name: '数据表格', role: 'table',
          x: typeof raw.x === 'number' ? raw.x : 88,
          y: typeof raw.y === 'number' ? raw.y : 180,
          width: typeof raw.width === 'number' ? raw.width : 1104,
          height: typeof raw.height === 'number' ? raw.height : 420,
          rotation: 0, opacity: 1,
          rows: Array.isArray(raw.rows)
            ? raw.rows.slice(0, 30).map((row) => (Array.isArray(row) ? row.slice(0, 12).map((cell) => clip(cell, 400)) : []))
            : [],
          fontSize: 18, color: theme.text, headerFill: theme.accent, headerColor: theme.accentText, borderColor: theme.border,
          headerRow: raw.headerRow !== false,
        }
        const normalized = normalizeDeckElement(table, theme, slide.elements.length)
        if (!normalized) throw new Error('表格为空或格式不正确')
        slide.elements.push(normalized)
        addedElementIds.push(normalized.id)
        touchedSlideIds.add(slide.id)
        changed = true
        continue
      }
      throw new Error(`未知操作：${op || '(空)'}`)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(`operations[${index}] ${op || '操作'} 失败：${reason}`)
    }
  }

  if (!changed) {
    return {
      deck: current,
      changed: false,
      addedSlideIds,
      addedElementIds,
      touchedSlideIds: [],
      selectedSlideId,
      messages,
    }
  }
  deck.revision = current.revision + 1
  deck.updatedAt = Date.now()
  return {
    deck,
    changed: true,
    addedSlideIds,
    addedElementIds,
    touchedSlideIds: [...touchedSlideIds],
    selectedSlideId,
    messages,
  }
}

function elementSummaryText(element: DeckElement): string | undefined {
  if (element.type === 'text') return clip(element.text, 160) || undefined
  if (element.type === 'table') return `表格 ${element.rows.length} 行：${element.rows[0]?.slice(0, 4).join(' | ') ?? ''}`
  if (element.type === 'chart') return `${element.chartType} 图表：${element.labels.slice(0, 6).join(' / ')}`
  if (element.type === 'image') return element.alt ? `图片：${element.alt}` : '图片'
  return undefined
}

export function summarizeDeck(deck: DeckDoc, selectedSlideId?: string | null): DeckSummary {
  return {
    deckId: deck.id,
    title: deck.title,
    aspect: deck.aspect,
    themeId: deck.themeId,
    revision: deck.revision,
    updatedAt: deck.updatedAt,
    slideCount: deck.slides.length,
    ...(selectedSlideId ? { selectedSlideId } : {}),
    slides: deck.slides.map((slide, index) => ({
      slideId: slide.id,
      index,
      layout: slide.layout,
      title: slideTitle(slide),
      notes: clip(slide.notes, 400),
      elements: slide.elements.slice(0, 50).map((element) => ({
        id: element.id,
        type: element.type,
        ...(element.role ? { role: element.role } : {}),
        ...(element.name ? { name: element.name } : {}),
        x: Math.round(element.x),
        y: Math.round(element.y),
        width: Math.round(element.width),
        height: Math.round(element.height),
        ...(elementSummaryText(element) ? { text: elementSummaryText(element) } : {}),
      })),
    })),
  }
}

export function countDeckWords(deck: DeckDoc): number {
  return deck.slides.reduce((total, slide) => (
    total + slide.elements.reduce((sum, element) => {
      if (element.type === 'text') return sum + element.text.replace(/\s+/g, '').length
      if (element.type === 'table') return sum + element.rows.flat().join('').length
      return sum
    }, 0)
  ), 0)
}
