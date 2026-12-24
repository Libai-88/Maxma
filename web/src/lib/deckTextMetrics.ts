/**
 * 演示文稿文本测量与自适应字号。
 *
 * 预览、缩略图与 PPTX 导出共用元素框与字号：只有先量出文字在框里占几行、
 * 多宽，才能在排版时把字号降到放得下，而不是让长标题溢出或让导出的
 * PowerPoint 再悄悄缩一次（屏幕与成品不一致）。
 *
 * 浏览器里用 canvas 的 measureText（与 CSS 同字体栈、同 px）；无 DOM 的
 * 环境（单测、SSR）退回逐字符宽度估算，保证结果确定可比。
 */
import type { DeckFontFamily, DeckFontWeight } from '@/types/deck'
import { DECK_FONT_STACK } from './deckThemes'

export interface DeckTextStyle {
  fontSize: number
  fontWeight: DeckFontWeight | number
  fontFamily: DeckFontFamily
  letterSpacing: number
  lineHeight: number
}

export interface DeckTextBox {
  width: number
  height: number
  padding?: number
}

export interface DeckTextFitResult {
  /** 选中的字号；调用方按它绘制与导出。 */
  fontSize: number
  /** 按框宽换行后的每一行。 */
  lines: string[]
  /** 文本总高（含上下内边距）。 */
  height: number
  /** 最宽一行（不含内边距）。 */
  width: number
  /** 在最小字号下是否仍溢出；false 表示排版后仍可能被裁掉。 */
  fits: boolean
}

/**
 * canvas 只用到这一个方法。声明成结构类型（而不是 DOM 的 CanvasRenderingContext2D），
 * 这些规则才能在无 DOM 类型库的后端工程里一起做类型检查。
 */
interface TextMeasureContext {
  font: string
  measureText(text: string): { width: number }
}

interface MeasureDocument {
  createElement?: (tag: string) => { getContext?: (type: string) => TextMeasureContext | null }
}

let ctx: TextMeasureContext | null | undefined

function measureContext(): TextMeasureContext | null {
  if (ctx !== undefined) return ctx
  try {
    const doc = (globalThis as { document?: MeasureDocument }).document
    ctx = typeof doc?.createElement === 'function'
      ? doc.createElement('canvas').getContext?.('2d') ?? null
      : null
  } catch {
    ctx = null
  }
  return ctx
}

/** 全角/宽字符判定（CJK、假名、谚文、全角标点）。 */
function isWideCode(code: number): boolean {
  return (
    code >= 0x1100 && (
      code <= 0x115f ||
      code === 0x2329 || code === 0x232a ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6)
    )
  )
}

const NARROW_WIDTH: Record<string, number> = {
  ' ': 0.28, '.': 0.28, ',': 0.28, ':': 0.28, ';': 0.28, '!': 0.3,
  "'": 0.22, '"': 0.34, '-': 0.34, '_': 0.5, '/': 0.32, '|': 0.26,
  '(': 0.33, ')': 0.33, '[': 0.33, ']': 0.33, '{': 0.33, '}': 0.33,
  '·': 0.5, '•': 0.5, '…': 1, '—': 1, '“': 0.5, '”': 0.5, '‘': 0.5, '’': 0.5,
}

/**
 * 无 canvas 时的确定性估算：以字号为 1em，全角 1em、空格 0.28em、
 * 数字 0.56em、大写 0.66em、小写 0.52em，粗体略加宽。
 */
export function fallbackTextWidth(text: string, style: DeckTextStyle): number {
  let units = 0
  let count = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    count += 1
    if (isWideCode(code)) units += 1
    else if (NARROW_WIDTH[ch] !== undefined) units += NARROW_WIDTH[ch]!
    else if (code >= 48 && code <= 57) units += 0.56
    else if (code >= 65 && code <= 90) units += 0.66
    else if (code >= 97 && code <= 122) units += 0.52
    else units += 0.5
  }
  const boldFactor = Number(style.fontWeight) >= 600 ? 1.04 : 1
  const spacing = style.letterSpacing * Math.max(0, count - 1)
  return units * style.fontSize * boldFactor + spacing
}

const widthCache = new Map<string, number>()

/** 单行文本宽度（px，与元素框同一坐标系）。 */
export function measureTextWidth(text: string, style: DeckTextStyle): number {
  if (!text) return 0
  const canvas = measureContext()
  if (!canvas) return fallbackTextWidth(text, style)
  const key = `${style.fontWeight}|${style.fontFamily}|${style.fontSize}|${style.letterSpacing}|${text}`
  const cached = widthCache.get(key)
  if (cached !== undefined) return cached
  canvas.font = `${style.fontWeight} ${style.fontSize}px ${DECK_FONT_STACK[style.fontFamily]}`
  const count = [...text].length
  const width = canvas.measureText(text).width + style.letterSpacing * Math.max(0, count - 1)
  if (widthCache.size > 4000) widthCache.clear()
  widthCache.set(key, width)
  return width
}

/** 切成换行单位：全角逐字、拉丁词整块、空格保留以便断行。 */
function tokenize(paragraph: string): string[] {
  const tokens: string[] = []
  let latin = ''
  for (const ch of paragraph) {
    const code = ch.codePointAt(0) ?? 0
    if (ch === ' ' || ch === '\t') {
      if (latin) { tokens.push(latin); latin = '' }
      tokens.push(' ')
      continue
    }
    if (isWideCode(code)) {
      if (latin) { tokens.push(latin); latin = '' }
      tokens.push(ch)
      continue
    }
    latin += ch
  }
  if (latin) tokens.push(latin)
  return tokens
}

/** 超长不可断词（URL、长 ID）按字符硬切。 */
function hardSplit(token: string, maxWidth: number, style: DeckTextStyle): string[] {
  const chunks: string[] = []
  let chunk = ''
  for (const ch of token) {
    if (chunk && measureTextWidth(chunk + ch, style) > maxWidth) {
      chunks.push(chunk)
      chunk = ch
    } else {
      chunk += ch
    }
  }
  if (chunk) chunks.push(chunk)
  return chunks
}

/** 按框宽把文本折成多行（保留显式换行）。 */
export function wrapTextLines(text: string, maxWidth: number, style: DeckTextStyle): string[] {
  const paragraphs = String(text ?? '').split('\n')
  const limit = Math.max(1, maxWidth)
  const lines: string[] = []
  for (const paragraph of paragraphs) {
    const tokens = tokenize(paragraph)
    if (tokens.length === 0) {
      lines.push('')
      continue
    }
    let line = ''
    for (const token of tokens) {
      if (token === ' ' && line === '') continue
      const candidate = line + token
      if (measureTextWidth(candidate, style) <= limit) {
        line = candidate
        continue
      }
      if (line === '') {
        // 首词就超宽：硬切，避免整行溢出框外。
        const chunks = hardSplit(token, limit, style)
        line = chunks.pop() ?? ''
        lines.push(...chunks)
        continue
      }
      lines.push(line.trimEnd())
      if (token === ' ') {
        line = ''
        continue
      }
      if (measureTextWidth(token, style) > limit) {
        const chunks = hardSplit(token, limit, style)
        line = chunks.pop() ?? ''
        lines.push(...chunks)
      } else {
        line = token
      }
    }
    lines.push(line.trimEnd())
  }
  return lines.length > 0 ? lines : ['']
}

/**
 * 在给定框里选一个能放下文本的最大字号。
 *
 * 从 maxFontSize（默认当前字号）逐级减到 minFontSize；每级都按框宽重新换行，
 * 只有「行数 × 字号 × 行高 ≤ 框高」才算放得下。到下限仍放不下时返回
 * fits=false（调用方据此决定分栏或继续缩）。
 */
export function fitTextToBox(
  text: string,
  style: DeckTextStyle,
  box: DeckTextBox,
  options: { minFontSize?: number; maxFontSize?: number; step?: number; widthSafety?: number } = {},
): DeckTextFitResult {
  const padding = Math.max(0, box.padding ?? 0)
  // 生成版面时由调用方传入 0.97 的宽度余量；预检按 1.0 复测，避免把已留余量的页面误判为溢出。
  const safety = Math.min(1, Math.max(0.8, options.widthSafety ?? 1))
  const innerWidth = Math.max(1, (box.width - padding * 2) * safety)
  const innerHeight = Math.max(1, box.height - padding * 2)
  const maxSize = Math.max(8, options.maxFontSize ?? style.fontSize)
  const minSize = Math.max(8, Math.min(maxSize, options.minFontSize ?? Math.max(10, Math.round(maxSize * 0.55))))
  const step = Math.max(0.5, options.step ?? 1)

  const measureAt = (size: number) => {
    const sized = { ...style, fontSize: size }
    const lines = wrapTextLines(text, innerWidth, sized)
    let width = 0
    for (const line of lines) width = Math.max(width, measureTextWidth(line, sized))
    return { lines, width, height: lines.length * size * style.lineHeight }
  }

  let size = maxSize
  let current = measureAt(size)
  while (size > minSize) {
    if (current.height <= innerHeight + 0.5 && current.width <= innerWidth + 0.5) break
    size = Math.max(minSize, size - step)
    current = measureAt(size)
  }
  const fits = current.height <= innerHeight + 0.5 && current.width <= innerWidth + 0.5
  return {
    fontSize: size,
    lines: current.lines,
    height: current.height + padding * 2,
    width: current.width,
    fits,
  }
}
