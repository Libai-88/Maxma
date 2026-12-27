/**
 * 导出前预检：把「屏幕上看不出、导出后才暴露」的问题在导出前挑出来。
 *
 * 与排版、导出共用同一份元素坐标与文本测量：
 *   - 文本溢出（可自动缩字号修掉；缩到下限仍溢出则拦下）
 *   - 文字/表格/图表超出页面（会被裁切，拦下）
 *   - 文本与其它内容重叠、对比度不足、字号过小（提醒）
 *   - 图表标签超长会被截断（提醒）
 *   - 文案预算 / 套话 / 破折号排比、版式降级提醒（提醒）
 */
import type { DeckDoc, DeckElement, DeckThemeId } from '@/types/deck'
import { deckTheme } from './deckThemes'
import { deckStageSize } from './deckLayouts'
import { fitTextToBox } from './deckTextMetrics'
import { textStyleOf } from './deckSlotLimits'
import { fitTextElement } from './deckLayoutEngine'
import { lintDeckCopy } from './deckCopyRules'

export interface DeckPreflightIssue {
  code: string
  severity: 'block' | 'warn'
  slideIndex: number
  slideId: string
  elementId?: string
  message: string
}

export interface DeckPreflightReport {
  issues: DeckPreflightIssue[]
  blockers: DeckPreflightIssue[]
  warnings: DeckPreflightIssue[]
}

/** 解析 #RGB / #RGBA / #RRGGBB / #RRGGBBAA（忽略透明通道）为 RGB。 */
function parseHexColor(value: string): [number, number, number] | null {
  const raw = value.trim().replace(/^#/, '')
  if (!/^[0-9a-fA-F]{3,4}$/.test(raw) && !/^[0-9a-fA-F]{6}$/.test(raw) && !/^[0-9a-fA-F]{8}$/.test(raw)) return null
  let hex = raw
  if (hex.length === 3 || hex.length === 4) {
    hex = hex.split('').map((ch) => ch + ch).join('')
  }
  return [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
  ]
}

function luminance([r, g, b]: [number, number, number]): number {
  const channel = (value: number): number => {
    const s = value / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

function contrastRatio(foreground: string, background: string): number | null {
  const fg = parseHexColor(foreground)
  const bg = parseHexColor(background)
  if (!fg || !bg) return null
  const a = luminance(fg)
  const b = luminance(bg)
  const lighter = Math.max(a, b)
  const darker = Math.min(a, b)
  return (lighter + 0.05) / (darker + 0.05)
}

function elementLabel(element: DeckElement): string {
  if (element.name) return element.name
  if (element.role) return element.role
  return element.type
}

export function overflowAtCurrentFont(element: Extract<DeckElement, { type: 'text' }>): boolean {
  const fit = fitTextToBox(
    element.text,
    textStyleOf(element),
    { width: element.width, height: element.height, padding: element.padding ?? 0 },
    { maxFontSize: element.fontSize, minFontSize: element.fontSize },
  )
  return !fit.fits
}

function overlapRatio(a: DeckElement, b: DeckElement): number {
  const left = Math.max(a.x, b.x)
  const top = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  const width = right - left
  const height = bottom - top
  if (width <= 0 || height <= 0) return 0
  const smaller = Math.min(a.width * a.height, b.width * b.height)
  if (smaller <= 0) return 0
  return (width * height) / smaller
}

/** 只做检查，不改文档。 */
export function preflightDeck(deck: DeckDoc): DeckPreflightReport {
  const issues: DeckPreflightIssue[] = []
  const push = (
    severity: DeckPreflightIssue['severity'],
    code: string,
    slideIndex: number,
    slideId: string,
    message: string,
    elementId?: string,
  ): void => {
    issues.push({
      code, severity, slideIndex, slideId, message,
      ...(elementId ? { elementId } : {}),
    })
  }
  // 主题只用于识别未知色/背景时的兜底（与渲染同源）。
  const theme = deckTheme(deck.themeId as DeckThemeId)
  const { width: W, height: H } = deckStageSize(deck.aspect)

  deck.slides.forEach((slide, slideIndex) => {
    const elements = slide.elements.filter((element) => element.hidden !== true)
    const background = parseHexColor(slide.background) ? slide.background : theme.background
    const isCover = slide.layout === 'image-cover'

    for (const element of elements) {
      const outside = element.x < -1 || element.y < -1
        || element.x + element.width > W + 1 || element.y + element.height > H + 1
      if (outside) {
        if (element.type === 'text' || element.type === 'table' || element.type === 'chart') {
          push('block', 'OUT_OF_SLIDE', slideIndex, slide.id, `「${elementLabel(element)}」超出页面边界，导出后会被裁掉`, element.id)
        } else if (element.type === 'shape' || element.type === 'image') {
          const visibleWidth = Math.min(element.x + element.width, W) - Math.max(element.x, 0)
          const visibleHeight = Math.min(element.y + element.height, H) - Math.max(element.y, 0)
          if (visibleWidth <= 0 || visibleHeight <= 0) {
            push('block', 'OFF_SLIDE', slideIndex, slide.id, `「${elementLabel(element)}」完全在页面外，导出后不可见`, element.id)
          }
        }
      }
      if (element.type !== 'text' || !element.text.trim()) continue
      const label = elementLabel(element)
      if (overflowAtCurrentFont(element)) {
        push('block', 'TEXT_OVERFLOW', slideIndex, slide.id, `「${label}」文字超出文本框，导出会被裁切（导出时会自动缩字号）`, element.id)
      } else {
        const innerWidth = Math.max(1, element.width - (element.padding ?? 0) * 2)
        const used = fitTextToBox(
          element.text,
          textStyleOf(element),
          { width: element.width, height: element.height, padding: element.padding ?? 0 },
          { maxFontSize: element.fontSize, minFontSize: element.fontSize },
        ).width / innerWidth
        if (used > 0.98) {
          push('warn', 'TEXT_TIGHT', slideIndex, slide.id, `「${label}」几乎顶满文本框，导出字体替换后可能多折一行；留一点余量或缩短文字`, element.id)
        }
      }
      if (element.fontSize < 12) {
        push('warn', 'SMALL_TEXT', slideIndex, slide.id, `「${label}」字号 ${Math.round(element.fontSize)}px 偏小，投屏或打印可能看不清`, element.id)
      }
      if (!isCover) {
        const surface = element.fill && parseHexColor(element.fill) ? element.fill : background
        const ratio = contrastRatio(element.color, surface)
        if (ratio !== null) {
          if (ratio < 3) {
            push('warn', 'LOW_CONTRAST', slideIndex, slide.id, `「${label}」文字与背景对比度只有 ${ratio.toFixed(1)}:1，低于 3:1`, element.id)
          } else if (ratio < 4.5) {
            push('warn', 'LOW_CONTRAST', slideIndex, slide.id, `「${label}」文字与背景对比度 ${ratio.toFixed(1)}:1，低于 4.5:1`, element.id)
          }
        }
      }
    }

    // 文字与其它内容（文字/图片/表格/图表）重叠：全幅封面图、遮罩、满幅图不参与。
    if (!isCover) {
      const content = elements.filter((element) => {
        if (element.type === 'text') return element.text.trim().length > 0
        if (element.type === 'image') {
          const fullBleed = element.x <= 1 && element.y <= 1
            && element.width >= W - 2 && element.height >= H - 2
          return !fullBleed
        }
        return element.type === 'table' || element.type === 'chart'
      })
      for (let i = 0; i < content.length; i += 1) {
        for (let j = i + 1; j < content.length; j += 1) {
          const a = content[i]!
          const b = content[j]!
          if (a.type !== 'text' && b.type !== 'text') continue
          if (overlapRatio(a, b) > 0.12) {
            push('warn', 'OVERLAP', slideIndex, slide.id, `「${elementLabel(a)}」与「${elementLabel(b)}」重叠，导出后可能互相压字`, a.id)
          }
        }
      }
    }

    for (const element of elements) {
      if (element.type !== 'chart') continue
      const fontLabelTruncated = element.labels.some((label) => [...label.trim()].length > 8)
      const legendTruncated = element.series.length > 1 && element.series.some((item) => [...item.name.trim()].length > 8)
      if (fontLabelTruncated || legendTruncated) {
        push('warn', 'CHART_LABEL_TRUNCATED', slideIndex, slide.id, `「${elementLabel(element)}」的分类或图例名称超过 8 字，预览中会被截断成省略号`, element.id)
      }
    }

    for (const warning of slide.layoutWarnings ?? []) {
      push('warn', 'LAYOUT', slideIndex, slide.id, warning)
    }
  })

  for (const issue of lintDeckCopy(deck)) {
    push('warn', `COPY_${issue.code}`, issue.slideIndex, issue.slideId, `${issue.message}（${issue.excerpt}）`)
  }

  return {
    issues,
    blockers: issues.filter((issue) => issue.severity === 'block'),
    warnings: issues.filter((issue) => issue.severity === 'warn'),
  }
}

/**
 * 自动处理可修的预检问题：把溢出文本框的字号收到放得下为止（最低 10px）。
 * 不改元素位置，也绝不放大小字号；仍然溢出的会留在下一次预检的阻断项里。
 */
export function autoFixDeck(deck: DeckDoc): { deck: DeckDoc; fixed: number } {
  let fixed = 0
  const slides = deck.slides.map((slide) => {
    let slideChanged = false
    const elements = slide.elements.map((element) => {
      if (element.type !== 'text' || element.hidden === true || !element.text.trim()) return element
      if (!overflowAtCurrentFont(element)) return element
      const fitted = fitTextElement(element, { minFontSize: Math.min(element.fontSize, 10) })
      if (fitted.fontSize < element.fontSize) {
        fixed += 1
        slideChanged = true
        return fitted
      }
      return element
    })
    return slideChanged ? { ...slide, elements } : slide
  })
  return fixed > 0 ? { deck: { ...deck, slides }, fixed } : { deck, fixed: 0 }
}
