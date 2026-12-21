/**
 * 槽位容量约束：模板与固定框的「能装多少」是有上限的。
 *
 * 填进去的文字先按实测缩字号；缩到下限仍放不下时，不再继续缩成蚂蚁字，
 * 也不撑破框体，而是按槽位能容纳的行数截断，被截掉的内容交还调用方
 * （移到演讲者备注并记录版式提醒）——格子保持原样，信息不丢。
 */
import type { DeckTextElement } from '@/types/deck'
import {
  fitTextToBox,
  measureTextWidth,
  wrapTextLines,
  type DeckTextStyle,
} from './deckTextMetrics'

export interface SlotBox {
  width: number
  height: number
  padding?: number
}

export interface SlotTrimResult {
  /** 截断后仍放进槽位的文字。 */
  text: string
  /** 被移出槽位的剩余文字（可能为空）。 */
  dropped: string
  /** 原文是否在槽位里放得下。 */
  fits: boolean
}

export function textStyleOf(element: Pick<
  DeckTextElement,
  'fontSize' | 'fontWeight' | 'fontFamily' | 'letterSpacing' | 'lineHeight'
>): DeckTextStyle {
  return {
    fontSize: element.fontSize,
    fontWeight: element.fontWeight,
    fontFamily: element.fontFamily,
    letterSpacing: element.letterSpacing,
    lineHeight: element.lineHeight,
  }
}

/** 指定字号下文字能否完整放进文本框。 */
export function textFitsBox(element: DeckTextElement, text: string, fontSize: number = element.fontSize): boolean {
  return fitTextToBox(
    text,
    textStyleOf(element),
    { width: element.width, height: element.height, padding: element.padding ?? 0 },
    { maxFontSize: fontSize, minFontSize: fontSize },
  ).fits
}

/** 需要换行时槽位最多能容纳的行数（给定字号）。 */
export function slotCapacityLines(box: SlotBox, fontSize: number, lineHeight: number): number {
  const padding = Math.max(0, box.padding ?? 0)
  const innerHeight = Math.max(1, box.height - padding * 2)
  return Math.max(1, Math.floor(innerHeight / Math.max(1, fontSize * lineHeight)))
}

/**
 * 把文字按槽位容量裁剪：放得下原样返回；放不下按行截断并加省略号，
 * 被截掉的行原样作为 dropped 返回，供调用方移到备注。
 */
export function trimTextToSlot(
  text: string,
  style: DeckTextStyle,
  box: SlotBox,
  fontSize: number,
): SlotTrimResult {
  const sized: DeckTextStyle = { ...style, fontSize }
  const padding = Math.max(0, box.padding ?? 0)
  const innerWidth = Math.max(1, box.width - padding * 2)
  const innerHeight = Math.max(1, box.height - padding * 2)
  const fullLines = wrapTextLines(text, innerWidth, sized)
  const fullHeight = fullLines.length * fontSize * style.lineHeight
  if (fullHeight <= innerHeight + 0.5) {
    const widest = fullLines.reduce((max, line) => Math.max(max, measureTextWidth(line, sized)), 0)
    if (widest <= innerWidth + 0.5) return { text, dropped: '', fits: true }
  }
  const maxLines = slotCapacityLines(box, fontSize, style.lineHeight)
  const keep = fullLines.slice(0, maxLines)
  const droppedLines = fullLines.slice(maxLines)
  if (keep.length === 0) {
    return { text: '', dropped: fullLines.join('\n'), fits: false }
  }
  if (droppedLines.length > 0) {
    const lastIndex = keep.length - 1
    const last = keep[lastIndex]!
    const withEllipsis = `${last}…`
    keep[lastIndex] = measureTextWidth(withEllipsis, sized) <= innerWidth + 0.5
      ? withEllipsis
      : `${last.slice(0, Math.max(0, [...last].length - 1))}…`
  }
  return {
    text: keep.join('\n'),
    dropped: droppedLines.join('\n'),
    fits: false,
  }
}
