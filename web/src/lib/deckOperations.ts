/**
 * 演示文稿增量操作：Agent 的 deck_apply 与 UI 的快捷动作都走同一套纯函数。
 * 一次调用是原子的：任一操作失败，整份文档不落盘、不产生撤销记录。
 */
import {
  DECK_MAX_ELEMENTS_PER_SLIDE,
  DECK_MAX_SLIDES,
  type DeckDoc,
  type DeckElement,
  type DeckImageElement,
  type DeckSlide,
  type DeckSlideImageSeed,
  type DeckSlideSeed,
  type DeckSummary,
  type DeckTableElement,
  type DeckTextElement,
} from '@/types/deck'
import { deckTheme, deckColor } from './deckThemes'
import { refreshGapText } from './deckEvidenceLayouts'
import {
  DECK_IMAGE_LAYOUTS,
  fitTextElement,
  isValidDeckImageSrc,
  layoutSlide,
} from './deckLayoutEngine'
import {
  extractSlideBulletLines,
  formatCopyIssues,
  lintSlideCopy,
} from './deckCopyRules'
import {
  deckTemplatePack,
  slideFromTemplate,
} from './deckTemplateRuntime'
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
  'set_image',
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

/** 解析图片种子：null 表示清除图片，undefined 表示输入不合法。 */
function parseSlideImage(value: unknown): DeckSlideImageSeed | null | undefined {
  if (value === null) return null
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const src = typeof record.src === 'string' ? record.src : ''
  if (!isValidDeckImageSrc(src)) return undefined
  const alt = clip(record.alt, 200)
  const caption = clip(record.caption, 240)
  return {
    src,
    ...(alt ? { alt } : {}),
    ...(caption ? { caption } : {}),
    fit: record.fit === 'contain' ? 'contain' : 'cover',
    ...(typeof record.materialId === 'string' && record.materialId.trim()
      ? { materialId: record.materialId.trim().slice(0, 160) }
      : {}),
  }
}

/** 布局引擎自己生成的角色：只有这类页面才允许 set_image 重排出图文槽位。 */
const ENGINE_OWNED_TEXT_ROLES = new Set([
  'eyebrow', 'title', 'subtitle', 'body', 'body-left', 'body-right', 'quote', 'attribution', 'caption', 'bullet-index',
])
const ENGINE_OWNED_SHAPE_ROLES = new Set([
  'accent-bar', 'scrim', 'card', 'card-accent', 'card-index', 'cover-panel', 'cover-ring', 'cover-dot',
])
const BODY_ROLE = /^body(?:-(?:left|right|\d+))?$/

function isImageLayoutName(layout: string): boolean {
  return (DECK_IMAGE_LAYOUTS as readonly string[]).includes(layout)
}

function readTextRole(slide: DeckSlide, role: string): string {
  const found = slide.elements.find((element) => element.type === 'text' && element.role === role)
  return found && found.type === 'text' ? found.text : ''
}

function isEngineOwnedText(role: string | undefined): boolean {
  return ENGINE_OWNED_TEXT_ROLES.has(role ?? '') || BODY_ROLE.test(role ?? '')
}

/** 一页的文案预算检查（工具返回里作为提醒，不拦操作）。 */
function slideCopyIssues(slide: DeckSlide): string[] {
  return formatCopyIssues(lintSlideCopy({
    title: readTextRole(slide, 'title'),
    subtitle: readTextRole(slide, 'subtitle'),
    bullets: extractSlideBulletLines(slide),
    quote: readTextRole(slide, 'quote'),
  }))
}

/** 整页元素是否都属于「标题/正文/装饰条」这类可安全重排的内容。 */
function rebuildableAsImageSlot(slide: DeckSlide): boolean {
  return slide.elements.every((element) => {
    if (element.type === 'text') return isEngineOwnedText(element.role)
    if (element.type === 'shape') return ENGINE_OWNED_SHAPE_ROLES.has(element.role ?? '')
    return false
  })
}

function replaceImageData(slide: DeckSlide, target: DeckImageElement, image: DeckSlideImageSeed): void {
  const index = slide.elements.indexOf(target)
  if (index < 0) return
  slide.elements[index] = {
    ...target,
    src: image.src,
    alt: image.alt ?? target.alt,
    fit: image.fit ?? target.fit,
    ...(image.materialId ? { materialId: image.materialId } : target.materialId ? { materialId: target.materialId } : {}),
  }
}

/**
 * 把图片放进槽位：
 * 1. 指定元素 → 只换那张图；
 * 2. 页面已有一张图（模板/导入页）→ 原位替换，不动版式；
 * 3. 纯文字/装饰的引擎页 → 用布局引擎重排成图文版式，图片进固定槽位；
 * 4. 其余（自定义元素、多图）→ 明确拒绝，避免悄悄破坏用户版面。
 */
function applySlideImage(
  slide: DeckSlide,
  deck: DeckDoc,
  image: DeckSlideImageSeed | null,
  options: { elementId?: string; layout?: string } = {},
): boolean {
  if (image === null) {
    const before = slide.elements.length
    slide.elements = slide.elements.filter((element) => (
      element.type !== 'image' && !(element.type === 'text' && element.role === 'caption')
    ))
    return slide.elements.length !== before
  }
  if (options.elementId) {
    const target = slide.elements.find((element) => element.id === options.elementId)
    if (!target) throw new Error(`找不到元素 ${options.elementId}`)
    if (target.type !== 'image') throw new Error('选中的元素不是图片')
    replaceImageData(slide, target, image)
    return true
  }
  const images = slide.elements.filter((element): element is DeckImageElement => element.type === 'image')
  if (images.length === 1) {
    replaceImageData(slide, images[0]!, image)
    if (image.caption) {
      const caption = slide.elements.find((element) => element.type === 'text' && element.role === 'caption')
      if (caption && caption.type === 'text') {
        const index = slide.elements.indexOf(caption)
        slide.elements[index] = fitTextElement({ ...caption, text: image.caption })
      }
    }
    return true
  }
  if (images.length > 1) throw new Error('该页有多张图片，请指定要替换的图片元素')
  if (!rebuildableAsImageSlot(slide)) {
    throw new Error('该页含自定义元素、表格或图表，无法自动套用图文槽位；请先新建一页或手动放置图片')
  }
  const wanted = options.layout && isImageLayoutName(options.layout)
    ? options.layout
    : isImageLayoutName(slide.layout) ? slide.layout : 'image-right'
  const bullets = extractSlideBulletLines(slide)
  const seed: DeckSlideSeed = {
    layout: wanted,
    title: readTextRole(slide, 'title') || slideTitle(slide),
    subtitle: readTextRole(slide, 'subtitle'),
    ...(bullets.length > 0 ? { bullets } : {}),
    notes: slide.notes,
    background: slide.background,
    image,
  }
  const rebuilt = createSlideFromSeed(seed, deckTheme(deck.themeId), deck.aspect)
  slide.layout = rebuilt.layout
  slide.elements = preserveEvidence(slide.elements, rebuilt.elements)
  return true
}

function preserveEvidence(current: DeckElement[], rebuilt: DeckElement[]): DeckElement[] {
  const used = new Set<string>()
  return rebuilt.map((element) => {
    if (element.type !== 'text') return element
    const existing = current.find((entry) => entry.type === 'text' && entry.evidence?.length &&
      entry.role === element.role && entry.text === element.text && !used.has(entry.id))
    if (!existing) return element
    used.add(existing.id)
    return { ...element, id: existing.id, evidence: existing.evidence }
  })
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
  if (nested.image && typeof nested.image === 'object' && !Array.isArray(nested.image)) {
    const image = parseSlideImage(nested.image)
    if (image) seed.image = image
  }
  if (Array.isArray(nested.stats)) {
    const stats = nested.stats.slice(0, 4).flatMap((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return []
      const record = item as Record<string, unknown>
      const value = clip(record.value, 24)
      const label = clip(record.label, 80)
      return value && label ? [{ value, label }] : []
    })
    if (stats.length > 0) seed.stats = stats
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
    // 改长文字后按实测重新收字号：不重排会让新文字溢出框外。
    const index = slide.elements.indexOf(existing)
    slide.elements[index] = fitTextElement({ ...existing, text })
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
  slide.elements.push(fitTextElement(element))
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
    const isCardLayout = ['title-bullets', 'agenda', 'steps', 'two-column'].includes(slide.layout)
      && slide.elements.some((element) => element.type === 'text' && /^body(?:-(?:left|right|\d+))?$/.test(element.role ?? ''))
    if (isCardLayout) {
      const rebuilt = layoutSlide({
        layout: slide.layout,
        title: readTextRole(slide, 'title') || slideTitle(slide),
        subtitle: readTextRole(slide, 'subtitle'),
        bullets,
      }, deckTheme(deck.themeId), deck.aspect)
      slide.elements = preserveEvidence(slide.elements, rebuilt.elements)
      slide.layout = rebuilt.layout
    } else {
      const left = slide.elements.find((element) => element.type === 'text' && element.role === 'body-left')
      const right = slide.elements.find((element) => element.type === 'text' && element.role === 'body-right')
      if (left && left.type === 'text' && right && right.type === 'text') {
        const half = Math.ceil(bullets.length / 2)
        const leftIndex = slide.elements.indexOf(left)
        const rightIndex = slide.elements.indexOf(right)
        slide.elements[leftIndex] = fitTextElement({
          ...left,
          text: bullets.slice(0, half).map((line) => `• ${line}`).join('\n'),
        })
        slide.elements[rightIndex] = fitTextElement({
          ...right,
          text: bullets.slice(half).map((line) => `• ${line}`).join('\n'),
        })
      } else {
        ensureTextElement(slide, deck, 'body', text)
      }
    }
    changed = true
  }
  // 图片放在最后处理：先应用同一次 patch 里的标题/要点，再按图文版式重排。
  if (patch.image !== undefined) {
    const image = parseSlideImage(patch.image)
    if (image === undefined) throw new Error('image 需要 data:image/ 开头的图片数据，或设为 null 清除')
    const options = typeof patch.layout === 'string' && patch.layout.trim() ? { layout: patch.layout } : {}
    if (applySlideImage(slide, deck, image, options)) changed = true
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
        messages.push(...slideCopyIssues(slide).slice(0, 4))
        continue
      }
      if (op === 'add_template_page') {
        if (deck.slides.length >= DECK_MAX_SLIDES) throw new Error(`最多 ${DECK_MAX_SLIDES} 张幻灯片`)
        const templateId = typeof raw.templateId === 'string' ? raw.templateId.trim() : ''
        const pack = deckTemplatePack(templateId)
        if (!pack) {
          throw new Error(`未知模板包：${templateId || '(空)'}（先调用 deck_templates 查看 id 与 pages[].index）`)
        }
        const pageIndex = typeof raw.pageIndex === 'number' && Number.isFinite(raw.pageIndex)
          ? Math.trunc(raw.pageIndex)
          : NaN
        if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= pack.pages.length) {
          throw new Error(`pageIndex 超出范围（0-${pack.pages.length - 1}）`)
        }
        const page = pack.pages[pageIndex]!
        const title = clip(raw.title, 220) || undefined
        const subtitle = clip(raw.subtitle, 400) || undefined
        const notes = clip(raw.notes, 5000) || undefined
        const bullets = stringList(raw.bullets, 12, 600)
        const slide = slideFromTemplate(page, {
          aspect: deck.aspect,
          themeId: deck.themeId,
          sourceAspect: pack.aspect,
          ...(title ? { title } : {}),
          ...(subtitle ? { subtitle } : {}),
          ...(bullets.length > 0 ? { bullets } : {}),
          ...(notes ? { notes } : {}),
        })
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
        messages.push(`已插入第 ${insertAt + 1} 页：模板 ${pack.id}/${pageIndex}（${page.name}）：${slideTitle(slide)}`)
        messages.push(...(slide.layoutWarnings ?? []).slice(0, 4))
        messages.push(...slideCopyIssues(slide).slice(0, 4))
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
          messages.push(...slideCopyIssues(slide).slice(0, 4))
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
        // 文字按框体实测再收一次字号：Agent 给的框与字号不匹配时不至于溢出。
        const placed = element.type === 'text' ? fitTextElement(element) : element
        while (slide.elements.some((item) => item.id === placed.id)) placed.id = newId('el')
        slide.elements.push(placed)
        addedElementIds.push(placed.id)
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
        slide.elements[targetIndex] = normalized.type === 'text' ? fitTextElement(normalized) : normalized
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
      if (op === 'set_image') {
        const slideIndex = findSlideIndex(deck, raw, options.defaultSlideId)
        const slide = deck.slides[slideIndex]!
        const image = parseSlideImage(raw.image)
        if (image === undefined) throw new Error('set_image 需要 image.src（data:image/ 开头的图片数据），或 image:null 清除图片')
        const changedNow = applySlideImage(slide, deck, image, {
          ...(typeof raw.elementId === 'string' ? { elementId: raw.elementId } : {}),
          ...(typeof raw.layout === 'string' ? { layout: raw.layout } : {}),
        })
        if (changedNow) {
          touchedSlideIds.add(slide.id)
          changed = true
          messages.push(image ? `已把图片放入第 ${slideIndex + 1} 页的图片槽位` : `已清除第 ${slideIndex + 1} 页的图片`)
        }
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
  for (const slide of deck.slides) if (touchedSlideIds.has(slide.id)) refreshGapText(slide)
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
        ...(element.type === 'image' && element.materialId ? { materialId: element.materialId } : {}),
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
