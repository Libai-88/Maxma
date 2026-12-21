/**
 * 导出预检与自动修复：溢出自动收字号、出界/重叠/对比度/图表标签/文案提醒。
 */
import { describe, expect, test } from 'bun:test'

import { autoFixDeck, preflightDeck } from '@/lib/deckPreflight'
import { applyDeckOperations } from '@/lib/deckOperations'
import { createDeckDoc, createSlideFromSeed } from '@/lib/deckLayouts'
import { deckTheme } from '@/lib/deckThemes'
import type { DeckDoc, DeckTextElement } from '@/types/deck'

const IMG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function titleElement(deck: DeckDoc): DeckTextElement {
  const slide = deck.slides[0]!
  const found = slide.elements.find((element) => element.type === 'text' && element.role === 'title')
  if (!found || found.type !== 'text') throw new Error('missing title element')
  return found
}

function codes(report: ReturnType<typeof preflightDeck>): string[] {
  return report.issues.map((issue) => issue.code)
}

describe('正常引擎页面通过预检', () => {
  test('封面 + 要点 + 两栏 + 引用 + 表格 + 图表 + 图文 + 全幅图 无阻断无提醒', () => {
    const theme = deckTheme('paper')
    let deck = createDeckDoc({ title: '季度复盘', themeId: 'paper' })
    deck = applyDeckOperations(deck, [
      { op: 'add_slide', layout: 'section', title: '第一部分' },
      { op: 'add_slide', layout: 'title-bullets', title: '关键结论', bullets: ['复购贡献增长', '渠道成本下降'] },
      { op: 'add_slide', layout: 'two-column', title: '对比', bullets: ['甲方案稳妥', '乙方案更快', '丙方案成本低'] },
      { op: 'add_slide', layout: 'quote', title: '引语', quote: '把复杂留给自己', attribution: '团队共识' },
      { op: 'add_slide', layout: 'closing', title: '谢谢', subtitle: '欢迎提问' },
      { op: 'add_slide', layout: 'table', title: '数据', table: { rows: [['指标', '值'], ['收入', '128']] } },
      { op: 'add_slide', layout: 'chart', title: '趋势', chart: { chartType: 'bar', labels: ['Q1', 'Q2'], series: [{ name: '收入', values: [12, 18] }] } },
      { op: 'add_slide', layout: 'image-right', title: '图文', bullets: ['图在右侧'], image: { src: IMG, alt: '示意', caption: '图 1' } },
      { op: 'add_slide', layout: 'image-left', title: '左图', subtitle: '文字在右', image: { src: IMG } },
      { op: 'add_slide', layout: 'image-top', title: '上图', bullets: ['说明文字'], image: { src: IMG } },
      { op: 'add_slide', layout: 'image-cover', title: '全幅封面', subtitle: '副标题', image: { src: IMG } },
    ]).deck
    expect(theme.id).toBe('paper')
    const report = preflightDeck(deck)
    expect(report.blockers).toEqual([])
    expect(report.warnings).toEqual([])
  })
})

describe('阻断项', () => {
  test('文字溢出是阻断项，自动收字号后消失', () => {
    const deck = createDeckDoc({ title: '收入结构变化与渠道复盘' })
    const title = titleElement(deck)
    title.width = 220
    title.height = 100
    // 标题字号 56 在 220×100 里放不下 12 个字
    const before = preflightDeck(deck)
    expect(codes(before)).toContain('TEXT_OVERFLOW')
    expect(before.blockers.some((issue) => issue.code === 'TEXT_OVERFLOW')).toBe(true)

    const fixed = autoFixDeck(deck)
    expect(fixed.fixed).toBe(1)
    const after = preflightDeck(fixed.deck)
    expect(codes(after)).not.toContain('TEXT_OVERFLOW')
    const fixedTitle = titleElement(fixed.deck)
    expect(fixedTitle.fontSize).toBeLessThan(56)
  })

  test('文字出界是阻断项', () => {
    const deck = createDeckDoc({ title: '出界' })
    const title = titleElement(deck)
    title.x = 1200
    const report = preflightDeck(deck)
    expect(report.blockers.some((issue) => issue.code === 'OUT_OF_SLIDE')).toBe(true)
  })

  test('完全在页面外的装饰元素也被拦下', () => {
    const deck = createDeckDoc({ title: '页外' })
    deck.slides[0]!.elements.push({
      id: 'el_off', type: 'shape', shape: 'rect', x: 2000, y: 2000, width: 100, height: 100,
      rotation: 0, opacity: 1, fill: '#123456', stroke: 'transparent', strokeWidth: 0,
    })
    const report = preflightDeck(deck)
    expect(codes(report)).toContain('OFF_SLIDE')
  })
})

describe('提醒项', () => {
  test('两个文字块重叠提示可能压字', () => {
    let deck = createDeckDoc({ title: '重叠' })
    deck = applyDeckOperations(deck, [
      { op: 'add_element', slideId: deck.slides[0]!.id, element: { type: 'text', text: '甲文字块', x: 100, y: 300, width: 300, height: 80, fontSize: 20 } },
      { op: 'add_element', slideId: deck.slides[0]!.id, element: { type: 'text', text: '乙文字块', x: 140, y: 320, width: 300, height: 80, fontSize: 20 } },
    ]).deck
    expect(codes(preflightDeck(deck))).toContain('OVERLAP')
  })

  test('深底深字给出低对比度提醒', () => {
    let deck = createDeckDoc({ title: '对比度', themeId: 'midnight' })
    deck = applyDeckOperations(deck, [
      { op: 'add_element', slideId: deck.slides[0]!.id, element: { type: 'text', text: '几乎看不见', x: 100, y: 500, width: 300, height: 60, fontSize: 22, color: '#0A0A0A' } },
    ]).deck
    expect(codes(preflightDeck(deck))).toContain('LOW_CONTRAST')
  })

  test('字号过小给出提醒', () => {
    let deck = createDeckDoc({ title: '小字' })
    deck = applyDeckOperations(deck, [
      { op: 'add_element', slideId: deck.slides[0]!.id, element: { type: 'text', text: '小字注释', x: 100, y: 500, width: 300, height: 40, fontSize: 10 } },
    ]).deck
    expect(codes(preflightDeck(deck))).toContain('SMALL_TEXT')
  })

  test('图表分类名称超过 8 字提示会被截断', () => {
    let deck = createDeckDoc({ title: '图表' })
    deck = applyDeckOperations(deck, [{
      op: 'add_slide', layout: 'chart', title: '趋势',
      chart: { chartType: 'bar', labels: ['华东区域销售额度表', '华南区域销售额度表'], series: [{ name: '收入', values: [1, 2] }] },
    }]).deck
    expect(codes(preflightDeck(deck))).toContain('CHART_LABEL_TRUNCATED')
  })

  test('文案套话与图片版式降级都会进预检提醒', () => {
    const deck = createDeckDoc({ title: '全面赋能增长' })
    const withFallback = applyDeckOperations(deck, [{
      op: 'add_slide', layout: 'image-right', title: '缺图页', bullets: ['仍按文字排版'],
    }]).deck
    const report = preflightDeck(withFallback)
    expect(codes(report)).toContain('COPY_CLICHE')
    expect(codes(report)).toContain('LAYOUT')
  })

  test('自动修复不放大正常字号', () => {
    const deck = createDeckDoc({ title: '正常' })
    const before = JSON.stringify(deck)
    const fixed = autoFixDeck(deck)
    expect(fixed.fixed).toBe(0)
    expect(JSON.stringify(fixed.deck)).toBe(before)
  })
})

describe('版式降级提醒随幻灯片持久化', () => {
  test('缺图回退的提醒写入 layoutWarnings 并在规范化后保留', () => {
    const theme = deckTheme('midnight')
    const slide = createSlideFromSeed({ layout: 'image-right', title: '缺图', bullets: ['要点'] }, theme, '16:9')
    expect(slide.layout).toBe('title-bullets')
    expect(slide.layoutWarnings?.length ?? 0).toBeGreaterThan(0)
  })
})

