/**
 * 演示布局引擎的公共几何与元素构造原语。
 * 单独成文件，让卡片版式模块与主布局引擎共享同一套网格、字号实测与元素工厂。
 */
import type {
  DeckAspect,
  DeckFontFamily,
  DeckFontWeight,
  DeckShapeElement,
  DeckTextAlign,
  DeckTextElement,
  DeckTheme,
  DeckVerticalAlign,
} from '@/types/deck'
import { fitTextToBox, type DeckTextStyle } from './deckTextMetrics'

/** 网格：左右 88、上下 64，正文区从标题分隔线下方开始。 */
export const DECK_GRID = {
  marginX: 88,
  marginTop: 64,
  marginBottom: 64,
  gutter: 40,
  columnGap: 32,
} as const

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

export interface LayoutContext {
  theme: DeckTheme
  aspect: DeckAspect
  W: number
  H: number
  /** 内容宽度：舞台宽减左右安全边距。 */
  CW: number
}

export function newId(prefix: string): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
    }
  } catch { /* fall through */ }
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

export function clip(value: unknown, max: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  if (!trimmed) return fallback
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed
}

export interface TextOptions {
  fontSize: number
  minFontSize?: number
  color: string
  fontWeight?: DeckFontWeight
  fontFamily?: DeckFontFamily
  align?: DeckTextAlign
  valign?: DeckVerticalAlign
  lineHeight?: number
  letterSpacing?: number
  padding?: number
  name?: string
}

function styleOf(opts: TextOptions): DeckTextStyle {
  return {
    fontSize: opts.fontSize,
    fontWeight: opts.fontWeight ?? 400,
    fontFamily: opts.fontFamily ?? 'sans',
    letterSpacing: opts.letterSpacing ?? 0,
    lineHeight: opts.lineHeight ?? 1.35,
  }
}

/** 建一个文本框，并按其框体实测选中能放下的字号。 */
export function textElement(role: string, text: string, box: Box, opts: TextOptions): DeckTextElement {
  const style = styleOf(opts)
  const fit = fitTextToBox(
    text,
    style,
    { width: box.width, height: box.height, padding: opts.padding ?? 0 },
    opts.minFontSize !== undefined ? { minFontSize: opts.minFontSize, widthSafety: 0.97 } : { widthSafety: 0.97 },
  )
  return {
    id: newId('el'),
    type: 'text',
    name: opts.name ?? role,
    role,
    x: Math.round(box.x),
    y: Math.round(box.y),
    width: Math.round(box.width),
    height: Math.round(box.height),
    rotation: 0,
    opacity: 1,
    text,
    fontSize: fit.fontSize,
    fontWeight: (opts.fontWeight ?? 400) as DeckFontWeight,
    fontFamily: opts.fontFamily ?? 'sans',
    color: opts.color,
    align: opts.align ?? 'left',
    valign: opts.valign ?? 'top',
    lineHeight: style.lineHeight,
    letterSpacing: style.letterSpacing,
    ...(opts.padding ? { padding: opts.padding } : {}),
  }
}

export function shapeElement(
  role: string,
  shape: DeckShapeElement['shape'],
  box: Box,
  fill: string,
  opacity = 1,
  extra: { radius?: number; stroke?: string; strokeWidth?: number } = {},
): DeckShapeElement {
  return {
    id: newId('el'),
    type: 'shape',
    name: role,
    role,
    x: Math.round(box.x),
    y: Math.round(box.y),
    width: Math.round(box.width),
    height: Math.round(box.height),
    rotation: 0,
    opacity,
    shape,
    fill,
    stroke: extra.stroke ?? 'transparent',
    strokeWidth: extra.strokeWidth ?? 0,
    ...(extra.radius ? { radius: extra.radius } : {}),
  }
}

export function bulletsText(bullets: string[]): string {
  return bullets.map((line) => `• ${line}`).join('\n')
}
