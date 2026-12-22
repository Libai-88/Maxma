/**
 * 设计体检：文字过载、纯文字、版式单调、小字与文案 AI 腔。
 */
import { describe, expect, test } from 'bun:test'

import { auditDeck } from '@/lib/deckAudit'
import { applyDeckOperations } from '@/lib/deckOperations'
import { createDeckDoc } from '@/lib/deckLayouts'

const IMG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

describe('设计体检', () => {
  test('连续同版式文字页触发单调、过载与无视觉项', () => {
    let deck = createDeckDoc({ title: '季度复盘' })
    for (let i = 0; i < 3; i += 1) {
      deck = applyDeckOperations(deck, [{
        op: 'add_slide',
        layout: 'title-bullets',
        title: `结论 ${i + 1}`,
        bullets: ['第一条要点', '第二条要点', '第三条要点', '第四条要点'],
      }]).deck
    }
    const report = auditDeck(deck)
    const codes = report.issues.map((issue) => issue.code)
    expect(codes).toContain('TEXT_HEAVY')
    expect(codes).toContain('LAYOUT_MONOTONY')
    expect(codes).toContain('NO_VISUAL_MEDIA')
    expect(codes).toContain('NO_CLOSING')
    expect(report.verdict).not.toBe('good')
    expect(report.dimensions.content).toBeLessThan(100)
    expect(report.dimensions.coherence).toBeLessThan(100)
    expect(new Set(report.issues.map((issue) => `${issue.code}|${issue.slideId}`)).size).toBe(report.issues.length)
  })

  test('带关键数字与图表的页面不再提示无视觉锚点', () => {
    let deck = createDeckDoc({ title: '经营数据' })
    deck = applyDeckOperations(deck, [
      { op: 'add_slide', layout: 'stats', title: '关键数字', stats: [{ value: '128%', label: '同比增速' }, { value: '4.2 亿', label: '季度营收' }] },
      { op: 'add_slide', layout: 'chart', title: '收入趋势', chart: { chartType: 'bar', labels: ['Q1', 'Q2'], series: [{ name: '收入', values: [12, 18] }] } },
      { op: 'add_slide', layout: 'image-right', title: '现场', bullets: ['交付现场'], image: { src: IMG } },
    ]).deck
    const report = auditDeck(deck)
    expect(report.issues.map((issue) => issue.code)).not.toContain('NO_VISUAL_MEDIA')
    expect(report.score).toBeGreaterThan(85)
  })

  test('预检阻断计入 high 并降低结论等级', () => {
    const deck = createDeckDoc({ title: '阻断' })
    const title = deck.slides[0]!.elements.find((element) => element.type === 'text' && element.role === 'title')!
    title.x = 1200
    const report = auditDeck(deck)
    const block = report.issues.find((issue) => issue.code === 'OUT_OF_SLIDE')
    expect(block?.severity).toBe('high')
    expect(report.verdict).toBe('needs-work')
    expect(report.issues[0]?.severity).toBe('high')
  })

  test('三维分项返回 content / design / coherence', () => {
    const deck = createDeckDoc({ title: '季度复盘' })
    const report = auditDeck(deck)
    expect(Object.keys(report.dimensions).sort()).toEqual(['coherence', 'content', 'design'])
    expect(report.summary).toContain('内容')
    expect(report.summary).toContain('连贯')
  })

  test('文案 AI 腔与套话进入体检问题', () => {
    let deck = createDeckDoc({ title: '在当今数字化时代' })
    deck = applyDeckOperations(deck, [{
      op: 'add_slide',
      layout: 'title-bullets',
      title: '全面赋能增长',
      bullets: ['综上所述，打造闭环抓手'],
    }]).deck
    const codes = auditDeck(deck).issues.map((issue) => issue.code)
    expect(codes).toContain('COPY_AI_TONE')
    expect(codes).toContain('COPY_CLICHE')
  })
})
