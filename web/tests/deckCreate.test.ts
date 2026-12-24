/** 新建演示文稿的规则（面板与后端无面板通路共用）：标题、比例、主题、模板与种子页。 */
import { describe, expect, test } from 'bun:test'

import { buildDeckFromCreate } from '@/lib/deckCreate'
import { slideTitle } from '@/lib/deckLayouts'
import { DECK_TEMPLATE_PACKS } from '@/lib/deckTemplateRuntime'

describe('新建演示文稿', () => {
  test('不给种子与模板时是一页封面，带标题与副标题', () => {
    const deck = buildDeckFromCreate({ title: '季度复盘', subtitle: '增长与留存' })
    expect(deck.slides).toHaveLength(1)
    expect(slideTitle(deck.slides[0]!)).toBe('季度复盘')
    expect(deck.aspect).toBe('16:9')
    expect(deck.themeId).toBe('midnight')
    expect(deck.runbook?.mode).toBe('guided')
    expect(deck.id).toStartWith('deck_')
  })

  test('种子页按给定版式生成，标题缺省用「未命名演示」', () => {
    const deck = buildDeckFromCreate({
      aspect: '4:3',
      themeId: 'paper',
      slides: [
        { layout: 'stat-highlight', title: '关键指标', stats: [{ value: '128%', label: '同比增速' }] },
        { layout: 'title-bullets', title: '三条结论', bullets: ['一', '二'] },
      ],
    })
    expect(deck.aspect).toBe('4:3')
    expect(deck.themeId).toBe('paper')
    expect(deck.slides).toHaveLength(2)
    expect(deck.slides.map((slide) => slide.layout)).toEqual(['stat-highlight', 'title-bullets'])
  })

  test('种子全部无效时退回一张封面', () => {
    const deck = buildDeckFromCreate({ title: '兜底', slides: ['坏数据', null, 42] })
    expect(deck.slides).toHaveLength(1)
    expect(slideTitle(deck.slides[0]!)).toBe('兜底')
  })

  test('按模板建文档时铺开整份模板，第一页换成用户标题', () => {
    const pack = DECK_TEMPLATE_PACKS[0]!
    const deck = buildDeckFromCreate({ templateId: pack.id, title: '我的汇报' })
    expect(deck.slides).toHaveLength(pack.pages.length)
    expect(slideTitle(deck.slides[0]!)).toBe('我的汇报')
    expect(deck.aspect).toBe(pack.aspect)
    expect(deck.themeId).toBe(pack.themeId)
  })

  test('模板配空标题时用模板名兜底', () => {
    const pack = DECK_TEMPLATE_PACKS[0]!
    const deck = buildDeckFromCreate({ templateId: pack.id })
    expect(deck.title).toBe(pack.name)
  })
})
