import { describe, expect, test } from 'bun:test'

import type { DeckDoc } from '@/types/deck'
import {
  applyDeckTheme,
  createDeckDoc,
  createSlideFromSeed,
  deckStageSize,
  normalizeDeckDoc,
  slideTitle,
} from '@/lib/deckLayouts'
import { applyDeckOperations, countDeckWords, summarizeDeck } from '@/lib/deckOperations'
import { DECK_TEMPLATE_PACKS } from '@/lib/deckTemplateRuntime'
import { deckTheme } from '@/lib/deckThemes'

function textOf(deck: DeckDoc, slideIndex: number, role: string): string {
  const slide = deck.slides[slideIndex]!
  const element = slide.elements.find((item) => item.type === 'text' && item.role === role)
  return element && element.type === 'text' ? element.text : ''
}

describe('演示文稿文档模型', () => {
  test('默认文档只有一张封面，标题与画布比例正确', () => {
    const deck = createDeckDoc({ title: '季度复盘' })
    expect(deck.slides).toHaveLength(1)
    expect(deck.title).toBe('季度复盘')
    expect(deck.aspect).toBe('16:9')
    expect(slideTitle(deck.slides[0]!)).toBe('季度复盘')
    expect(deckStageSize('16:9')).toEqual({ width: 1280, height: 720 })
    expect(deckStageSize('4:3')).toEqual({ width: 1280, height: 960 })
  })

  test('版式种子生成真实元素，要点页使用卡片与序号徽标', () => {
    const theme = deckTheme('paper')
    const slide = createSlideFromSeed({
      layout: 'title-bullets',
      title: '关键结论',
      bullets: ['增长来自复购', '渠道成本下降'],
    }, theme, '16:9')
    expect(slide.elements.length).toBeGreaterThanOrEqual(3)
    const bodies = slide.elements.filter((item) => item.type === 'text' && /^body-\d+$/.test(item.role ?? ''))
    expect(bodies.map((item) => (item.type === 'text' ? item.text : ''))).toEqual(['增长来自复购', '渠道成本下降'])
    const cards = slide.elements.filter((item) => item.type === 'shape' && item.role === 'card')
    expect(cards).toHaveLength(2)
    expect(slide.elements.some((item) => item.type === 'text' && item.role === 'bullet-index')).toBe(true)
  })

  test('损坏输入被归一化而不是抛错', () => {
    const deck = normalizeDeckDoc({ slides: [{ elements: [{ type: 'unknown' }] }] })
    expect(deck.slides).toHaveLength(1)
    expect(deck.slides[0]!.elements).toHaveLength(0)
    expect(deck.title).toBe('未命名演示')
  })

  test('切换主题会映射主题色，但保留用户自定义颜色', () => {
    const deck = createDeckDoc({ title: '主题', themeId: 'midnight' })
    const custom = applyDeckOperations(deck, [{
      op: 'add_element',
      slideId: deck.slides[0]!.id,
      element: {
        type: 'shape', shape: 'rect', x: 10, y: 10, width: 100, height: 100, fill: '#123456',
      },
    }]).deck
    const themed = applyDeckTheme(custom, 'paper')
    expect(themed.themeId).toBe('paper')
    const shapes = themed.slides[0]!.elements.filter((item) => item.type === 'shape')
    expect(shapes.some((item) => item.type === 'shape' && item.fill === '#123456')).toBe(true)
    expect(themed.slides[0]!.background).toBe(deckTheme('paper').background)
  })
})

describe('演示文稿增量操作', () => {
  test('add_slide 逐页追加并返回新页 ID 与选中页', () => {
    const deck = createDeckDoc({ title: '逐页' })
    const result = applyDeckOperations(deck, [{
      op: 'add_slide',
      layout: 'title-bullets',
      title: '第二页',
      bullets: ['要点'],
    }])
    expect(result.changed).toBe(true)
    expect(result.deck.slides).toHaveLength(2)
    expect(result.addedSlideIds).toHaveLength(1)
    expect(result.selectedSlideId).toBe(result.addedSlideIds[0]!)
    expect(result.deck.revision).toBe(1)
  })

  test('add_template_page 按模板单页插入并把标题与要点填进槽位', () => {
    const deck = createDeckDoc({ title: '模板单页' })
    const pack = DECK_TEMPLATE_PACKS.find((item) => item.pages.some((page) => (
      page.elements.some((element) => element.type === 'text' && element.role === 'body')
        && page.elements.some((element) => element.type === 'text' && element.role === 'title')
    )))!
    const pageIndex = pack.pages.findIndex((page) => (
      page.elements.some((element) => element.type === 'text' && element.role === 'body')
        && page.elements.some((element) => element.type === 'text' && element.role === 'title')
    ))
    const result = applyDeckOperations(deck, [{
      op: 'add_template_page',
      templateId: pack.id,
      pageIndex,
      title: '模板页标题',
      bullets: ['要点甲', '要点乙'],
    }])
    expect(result.changed).toBe(true)
    expect(result.deck.slides).toHaveLength(2)
    const slide = result.deck.slides[1]!
    expect(slide.layout).toBe(pack.pages[pageIndex]!.layout)
    const title = slide.elements.find((element) => element.type === 'text' && element.role === 'title')
    expect(title && title.type === 'text' ? title.text : '').toBe('模板页标题')
    const bodyText = slide.elements
      .filter((element) => element.type === 'text' && element.role === 'body')
      .map((element) => (element.type === 'text' ? element.text : ''))
      .join('\n')
    expect(bodyText).toContain('• 要点甲')
    expect(bodyText).toContain('• 要点乙')
    expect(result.messages.some((line) => line.includes('模板'))).toBe(true)
  })

  test('add_template_page 拒绝未知模板与越界页索引，且不落半截改动', () => {
    const deck = createDeckDoc({ title: '模板边界' })
    expect(() => applyDeckOperations(deck, [{
      op: 'add_template_page', templateId: 'nope', pageIndex: 0, title: 'x',
    }])).toThrow(/未知模板包/)
    expect(() => applyDeckOperations(deck, [{
      op: 'add_template_page', templateId: 'report_core', pageIndex: 99, title: 'x',
    }])).toThrow(/pageIndex/)
    expect(deck.slides).toHaveLength(1)
  })

  test('update_slide 修改标题会写回已有 title 元素', () => {
    const deck = createDeckDoc({ title: '原标题' })
    const slideId = deck.slides[0]!.id
    const result = applyDeckOperations(deck, [{ op: 'update_slide', slideId, title: '新标题' }])
    expect(textOf(result.deck, 0, 'title')).toBe('新标题')
  })

  test('revision 冲突时拒绝编辑已有内容，但允许追加新页', () => {
    const deck = createDeckDoc({ title: '冲突' })
    const slideId = deck.slides[0]!.id
    expect(() => applyDeckOperations(deck, [{ op: 'update_slide', slideId, title: 'x' }], { baseRevision: 9 }))
      .toThrow(/已被修改/)
    const appended = applyDeckOperations(deck, [{ op: 'add_slide', title: '新页' }], { baseRevision: 9 })
    expect(appended.deck.slides).toHaveLength(2)
  })

  test('任一操作失败则整份文档不落盘', () => {
    const deck = createDeckDoc({ title: '原子' })
    expect(() => applyDeckOperations(deck, [
      { op: 'add_slide', title: '会被回滚' },
      { op: 'remove_element', slideId: deck.slides[0]!.id, elementId: 'missing' },
    ])).toThrow(/找不到元素/)
    expect(deck.slides).toHaveLength(1)
  })

  test('删除最后一页会被拒绝', () => {
    const deck = createDeckDoc({ title: '唯一页' })
    expect(() => applyDeckOperations(deck, [{ op: 'remove_slide', slideId: deck.slides[0]!.id }]))
      .toThrow(/至少保留一张/)
  })

  test('add_element 与 update_element 支持文字与图表', () => {
    const deck = createDeckDoc({ title: '元素' })
    const slideId = deck.slides[0]!.id
    const added = applyDeckOperations(deck, [{
      op: 'add_element',
      slideId,
      element: { type: 'text', text: '正文', x: 100, y: 200, width: 400, height: 100, fontSize: 28 },
    }])
    const elementId = added.addedElementIds[0]!
    const updated = applyDeckOperations(added.deck, [{
      op: 'update_element', slideId, elementId, patch: { text: '改后的正文' },
    }])
    const target = updated.deck.slides[0]!.elements.find((item) => item.id === elementId)
    expect(target && target.type === 'text' ? target.text : '').toBe('改后的正文')

    const chart = applyDeckOperations(updated.deck, [{
      op: 'add_element',
      slideId,
      element: {
        type: 'chart', chartType: 'bar', x: 80, y: 180, width: 900, height: 420,
        labels: ['Q1', 'Q2'], series: [{ name: '收入', values: [12, 18] }],
      },
    }])
    const chartElement = chart.deck.slides[0]!.elements.find((item) => item.type === 'chart')
    expect(chartElement && chartElement.type === 'chart' ? chartElement.labels : []).toEqual(['Q1', 'Q2'])
  })

  test('超出元素上限的图片被拒绝而不是写入半截数据', () => {
    const deck = createDeckDoc({ title: '图片' })
    expect(() => applyDeckOperations(deck, [{
      op: 'add_element',
      slideId: deck.slides[0]!.id,
      element: { type: 'image', src: 'not-a-data-url', x: 0, y: 0, width: 100, height: 100 },
    }])).toThrow(/无法创建 image/)
  })

  test('摘要包含页序、标题与元素坐标，供模型核对', () => {
    const deck = applyDeckOperations(createDeckDoc({ title: '摘要' }), [{
      op: 'add_slide', layout: 'section', title: '第二章',
    }]).deck
    const summary = summarizeDeck(deck, deck.slides[1]!.id)
    expect(summary.slideCount).toBe(2)
    expect(summary.slides[1]!.title).toBe('第二章')
    expect(summary.selectedSlideId).toBe(deck.slides[1]!.id)
    expect(summary.slides[1]!.elements.some((item) => item.type === 'text')).toBe(true)
    expect(countDeckWords(deck)).toBeGreaterThan(0)
  })
})
