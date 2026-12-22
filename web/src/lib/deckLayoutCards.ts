/**
 * 成品级单页内容版式：卡片式要点与双卡片对照。
 *
 * 布局引擎只负责几何、字号实测与槽位；这里把常用的单页内容版式做成
 * 可直接使用的默认版式，模型不需要自己算坐标也能得到有层级的页面。
 */
import type { DeckElement } from '@/types/deck'
import {
  DECK_GRID,
  bulletsText,
  shapeElement,
  textElement,
  type Box,
  type LayoutContext,
} from './deckLayoutPrimitives'

/**
 * 单页内容页的页头：标题 + 可选副标题 + 强调色短横线，并返回正文区起点。
 */
export function contentHeader(
  ctx: LayoutContext,
  title: string,
  subtitle: string,
): { elements: DeckElement[]; bodyTop: number } {
  const elements: DeckElement[] = [
    textElement('title', title, { x: DECK_GRID.marginX, y: 60, width: ctx.CW, height: 64 }, {
      fontSize: 38,
      minFontSize: 24,
      fontWeight: 700,
      color: ctx.theme.text,
      valign: 'bottom',
      lineHeight: 1.2,
    }),
  ]
  let barY = 136
  if (subtitle) {
    elements.push(textElement('subtitle', subtitle, {
      x: DECK_GRID.marginX,
      y: 128,
      width: ctx.CW,
      height: 28,
    }, { fontSize: 18, minFontSize: 12, color: ctx.theme.muted, valign: 'top', lineHeight: 1.25 }))
    barY = 164
  }
  elements.push(shapeElement('accent-bar', 'rect', {
    x: DECK_GRID.marginX,
    y: barY,
    width: 96,
    height: 6,
  }, ctx.theme.accent))
  return { elements, bodyTop: barY + 34 }
}

/** 标题要点页的卡片式正文：圆角卡片 + 柔和序号徽标，放不下自动双列。 */
export function bulletCards(ctx: LayoutContext, bullets: string[], box: Box): DeckElement[] {
  if (bullets.length === 0) return []
  const { theme } = ctx
  const columns = bullets.length <= 4 ? 1 : 2
  const perColumn = columns === 1 ? bullets.length : Math.ceil(bullets.length / 2)
  const rows = perColumn
  const columnGap = 24
  const rowGap = rows >= 5 ? 12 : 18
  const cardWidth = columns === 1 ? box.width : Math.floor((box.width - columnGap) / 2)
  const cardHeight = Math.max(64, Math.floor((box.height - rowGap * Math.max(0, rows - 1)) / rows))
  const baseFont = rows === 1 ? 30 : rows === 2 ? 28 : rows === 3 ? 26 : rows === 4 ? 24 : 20
  const minFont = rows <= 4 ? 13 : 11
  const padX = rows <= 4 ? 32 : 22
  const padY = rows <= 2 ? 28 : rows <= 4 ? 20 : 12
  const badgeSize = rows === 1 ? 60 : rows <= 2 ? 56 : rows <= 4 ? 48 : 36
  const badgeFont = rows <= 4 ? 22 : 16
  const textGap = rows <= 4 ? 24 : 14

  const elements: DeckElement[] = []
  for (let i = 0; i < bullets.length; i += 1) {
    const column = columns === 1 ? 0 : i < perColumn ? 0 : 1
    const row = column === 0 ? i : i - perColumn
    const cardX = box.x + column * (cardWidth + columnGap)
    const cardY = box.y + row * (cardHeight + rowGap)
    elements.push(shapeElement('card', 'roundRect', {
      x: cardX, y: cardY, width: cardWidth, height: cardHeight,
    }, theme.surface, 1, { radius: 18, stroke: theme.border, strokeWidth: 1.5 }))

    const badgeX = cardX + padX
    const badgeY = cardY + Math.round((cardHeight - badgeSize) / 2)
    elements.push(shapeElement('card-index', 'ellipse', {
      x: badgeX, y: badgeY, width: badgeSize, height: badgeSize,
    }, theme.accentSoft))
    elements.push(textElement('bullet-index', String(i + 1), {
      x: badgeX, y: badgeY, width: badgeSize, height: badgeSize,
    }, {
      fontSize: badgeFont,
      minFontSize: 12,
      fontWeight: 700,
      color: theme.text,
      align: 'center',
      valign: 'middle',
      lineHeight: 1.1,
    }))

    const textX = badgeX + badgeSize + textGap
    const textWidth = Math.max(80, cardX + cardWidth - padX - textX)
    elements.push(textElement(`body-${i + 1}`, bullets[i]!, {
      x: textX,
      y: cardY + padY,
      width: textWidth,
      height: Math.max(28, cardHeight - padY * 2),
    }, {
      fontSize: baseFont,
      minFontSize: minFont,
      fontWeight: 500,
      color: theme.text,
      valign: 'middle',
      lineHeight: 1.35,
    }))
  }
  return elements
}

/** 关键数字页：大字号指标卡，数字与标签分层，避免把数据写成要点句子。 */
export function statsCards(
  ctx: LayoutContext,
  stats: Array<{ value: string; label: string }>,
  box: Box,
): DeckElement[] {
  const items = stats.slice(0, 4)
  if (items.length === 0) return []
  const { theme } = ctx
  const gap = 24
  const columns = items.length
  const cardWidth = Math.floor((box.width - gap * (columns - 1)) / columns)
  const cardHeight = Math.min(box.height, columns === 1 ? 320 : 292)
  const top = box.y + Math.round((box.height - cardHeight) / 2)
  const padX = columns > 3 ? 24 : 30
  const valueSize = columns > 3 ? 42 : columns === 1 ? 64 : 52
  const labelSize = columns === 1 ? 22 : 18
  const elements: DeckElement[] = []
  items.forEach((stat, index) => {
    const x = box.x + index * (cardWidth + gap)
    elements.push(shapeElement('card', 'roundRect', {
      x, y: top, width: cardWidth, height: cardHeight,
    }, theme.surface, 1, { radius: 20, stroke: theme.border, strokeWidth: 1.5 }))
    elements.push(shapeElement('card-accent', 'rect', {
      x: x + padX, y: top + 30, width: 56, height: 6,
    }, theme.accent))
    elements.push(textElement('stat-value', stat.value, {
      x: x + padX,
      y: top + Math.round(cardHeight * 0.2),
      width: cardWidth - padX * 2,
      height: Math.round(cardHeight * 0.4),
    }, {
      fontSize: valueSize,
      minFontSize: 22,
      fontWeight: 700,
      color: theme.text,
      valign: 'middle',
      lineHeight: 1.1,
    }))
    elements.push(textElement('stat-label', stat.label, {
      x: x + padX,
      y: top + Math.round(cardHeight * 0.62),
      width: cardWidth - padX * 2,
      height: Math.round(cardHeight * 0.26),
    }, {
      fontSize: labelSize,
      minFontSize: 12,
      fontWeight: 400,
      color: theme.muted,
      valign: 'top',
      lineHeight: 1.35,
    }))
  })
  return elements
}

/**
 * 目录页：左侧大号序号 + 右侧条目，条目之间用细分隔线。
 * 对应 PPTAgent 的 slide functional type「agenda」，长演示先给观众一张地图。
 */
export function agendaList(ctx: LayoutContext, items: string[], box: Box): DeckElement[] {
  const rows = items.slice(0, 7)
  if (rows.length === 0) return []
  const { theme } = ctx
  const rowHeight = Math.min(92, Math.floor(box.height / rows.length))
  const top = box.y + Math.round((box.height - rowHeight * rows.length) / 2)
  const numberWidth = 88
  const elements: DeckElement[] = []
  rows.forEach((item, index) => {
    const y = top + index * rowHeight
    elements.push(textElement(`agenda-index-${index + 1}`, String(index + 1).padStart(2, '0'), {
      x: box.x, y, width: numberWidth, height: rowHeight,
    }, {
      fontSize: 30,
      minFontSize: 18,
      fontWeight: 700,
      color: theme.accent,
      valign: 'middle',
      lineHeight: 1.1,
    }))
    elements.push(textElement(`body-${index + 1}`, item, {
      x: box.x + numberWidth + 28,
      y,
      width: box.width - numberWidth - 28,
      height: rowHeight,
    }, {
      fontSize: 26,
      minFontSize: 16,
      fontWeight: 500,
      color: theme.text,
      valign: 'middle',
      lineHeight: 1.35,
    }))
    if (index < rows.length - 1) {
      elements.push(shapeElement('agenda-divider', 'line', {
        x: box.x + numberWidth + 28,
        y: y + rowHeight - 1,
        width: box.width - numberWidth - 28,
        height: 1,
      }, theme.border, 1, { stroke: theme.border, strokeWidth: 1 }))
    }
  })
  return elements
}

/**
 * 流程页：横向步骤，圆点序号 + 连接线 + 步骤说明。
 * 对应 PPTAgent 的 functional type「process」，把「先做什么、再做什么」从要点列表变成可读路径。
 */
export function stepFlow(ctx: LayoutContext, steps: string[], box: Box): DeckElement[] {
  const items = steps.slice(0, 5)
  if (items.length === 0) return []
  const { theme } = ctx
  const gap = items.length >= 5 ? 18 : 26
  const columnWidth = Math.floor((box.width - gap * (items.length - 1)) / items.length)
  const circleSize = items.length >= 5 ? 52 : 60
  const textHeight = 118
  const blockHeight = circleSize + 24 + textHeight
  const top = box.y + Math.max(0, Math.round((box.height - blockHeight) / 2))
  const circleY = top
  const lineY = circleY + Math.round(circleSize / 2)
  const elements: DeckElement[] = []
  if (items.length > 1) {
    elements.push(shapeElement('step-line', 'line', {
      x: box.x + Math.round(columnWidth / 2),
      y: lineY,
      width: box.width - columnWidth,
      height: 2,
    }, theme.border, 1, { stroke: theme.border, strokeWidth: 2 }))
  }
  items.forEach((item, index) => {
    const x = box.x + index * (columnWidth + gap)
    const circleX = x + Math.round((columnWidth - circleSize) / 2)
    elements.push(shapeElement('step-dot', 'ellipse', {
      x: circleX, y: circleY, width: circleSize, height: circleSize,
    }, theme.accentSoft))
    elements.push(textElement(`step-index-${index + 1}`, String(index + 1), {
      x: circleX, y: circleY, width: circleSize, height: circleSize,
    }, {
      fontSize: items.length >= 5 ? 20 : 22,
      minFontSize: 12,
      fontWeight: 700,
      color: theme.text,
      align: 'center',
      valign: 'middle',
      lineHeight: 1.1,
    }))
    elements.push(textElement(`body-${index + 1}`, item, {
      x,
      y: circleY + circleSize + 24,
      width: columnWidth,
      height: textHeight,
    }, {
      fontSize: items.length >= 5 ? 18 : 21,
      minFontSize: 13,
      fontWeight: 500,
      color: theme.text,
      align: 'center',
      lineHeight: 1.4,
    }))
  })
  return elements
}

/** 两栏对比页：左右各一张带顶部强调条的卡片，保留 body-left/body-right 语义角色。 */
export function twoColumnCards(ctx: LayoutContext, bullets: string[], box: Box): DeckElement[] {
  const { theme } = ctx
  const gap = DECK_GRID.columnGap
  const cardWidth = Math.floor((box.width - gap) / 2)
  const half = Math.ceil(bullets.length / 2)
  const columns: Array<{ role: 'body-left' | 'body-right'; lines: string[]; x: number }> = [
    { role: 'body-left', lines: bullets.slice(0, half), x: box.x },
    { role: 'body-right', lines: bullets.slice(half), x: box.x + cardWidth + gap },
  ]
  const elements: DeckElement[] = []
  for (const column of columns) {
    elements.push(shapeElement('card', 'roundRect', {
      x: column.x, y: box.y, width: cardWidth, height: box.height,
    }, theme.surface, 1, { radius: 18, stroke: theme.border, strokeWidth: 1.5 }))
    elements.push(shapeElement('card-accent', 'rect', {
      x: column.x + 32, y: box.y + 30, width: 56, height: 5,
    }, theme.accent))
    if (column.lines.length === 0) continue
    elements.push(textElement(column.role, bulletsText(column.lines), {
      x: column.x + 32,
      y: box.y + 56,
      width: cardWidth - 64,
      height: Math.max(60, box.height - 88),
    }, {
      fontSize: 24,
      minFontSize: 14,
      fontWeight: 400,
      color: theme.text,
      lineHeight: 1.5,
    }))
  }
  return elements
}
