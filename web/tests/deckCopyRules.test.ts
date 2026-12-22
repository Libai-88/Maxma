/**
 * 文案规矩：字数预算、套话、破折号排比与标题标点。
 */
import { describe, expect, test } from 'bun:test'

import {
  DECK_COPY_BUDGET,
  copyUnits,
  lintDeckCopy,
  lintSlideCopy,
} from '@/lib/deckCopyRules'
import { applyDeckOperations } from '@/lib/deckOperations'
import { createDeckDoc } from '@/lib/deckLayouts'

describe('视觉字数', () => {
  test('汉字按 1，拉丁每 5 字约合 1，空白不计', () => {
    expect(copyUnits('关键结论')).toBe(4)
    expect(copyUnits('Q3 营收增长 18%')).toBe(5)
    expect(copyUnits('')).toBe(0)
  })
})

describe('一页文案检查', () => {
  test('符合预算的文案不产生提醒', () => {
    const issues = lintSlideCopy({
      title: '收入结构变化',
      subtitle: '2026 年第三季度经营复盘',
      bullets: ['复购贡献增长 12%', '渠道成本下降 4%', '新客转化持平'],
    })
    expect(issues).toEqual([])
  })

  test('标题超预算、带结尾标点', () => {
    const issues = lintSlideCopy({
      title: '这是一个明显超过十四个字预算而且还在继续写的标题。',
    })
    const codes = issues.map((issue) => issue.code)
    expect(codes).toContain('TITLE_TOO_LONG')
    expect(codes).toContain('TITLE_TRAILING_PUNCT')
  })

  test('要点过多与单条超长', () => {
    const long = '这一条要点写得非常非常长已经超过了二十二个字的建议上限所以应该被提醒'
    const issues = lintSlideCopy({ title: '结构', bullets: ['一', '二', '三', '四', long] })
    expect(issues.some((issue) => issue.code === 'TOO_MANY_BULLETS')).toBe(true)
    const longIssue = issues.find((issue) => issue.code === 'BULLET_TOO_LONG')
    expect(longIssue?.index).toBe(4)
  })

  test('套话与破折号排比会被检出', () => {
    const issues = lintSlideCopy({
      title: '全面赋能业务增长',
      bullets: ['打造闭环抓手——打通生态壁垒'],
    })
    expect(issues.some((issue) => issue.code === 'CLICHE' && issue.field === 'title')).toBe(true)
    expect(issues.some((issue) => issue.code === 'CLICHE' && issue.field === 'bullets')).toBe(true)
    expect(issues.some((issue) => issue.code === 'DASH_RHETORIC')).toBe(true)
  })

  test('AI 模板腔会被检出', () => {
    const issues = lintSlideCopy({
      title: '在当今数字化时代',
      bullets: ['随着业务的快速发展，团队全面升级', '综上所述，这是一个新篇章'],
    })
    const toneIssues = issues.filter((issue) => issue.code === 'AI_TONE')
    expect(toneIssues.length).toBeGreaterThanOrEqual(2)
    expect(toneIssues.some((issue) => issue.field === 'title')).toBe(true)
  })

  test('栏目式标题会被提醒改成结论', () => {
    const issues = lintSlideCopy({ title: '三季度经营情况分析', bullets: ['复购贡献增长 12%'] })
    expect(issues.some((issue) => issue.code === 'TOPIC_TITLE' && issue.field === 'title')).toBe(true)
    const claim = lintSlideCopy({ title: '复购贡献增长 12%' })
    expect(claim.some((issue) => issue.code === 'TOPIC_TITLE')).toBe(false)
  })

  test('预算常量保持可读的默认值', () => {
    expect(DECK_COPY_BUDGET.titleUnits).toBe(14)
    expect(DECK_COPY_BUDGET.bulletsPerSlide).toBe(3)
    expect(DECK_COPY_BUDGET.bulletUnits).toBe(22)
  })
})

describe('工具返回与整份扫描', () => {
  test('add_slide 超预算要点会在 messages 里给出文案提醒', () => {
    const deck = createDeckDoc({ title: '提醒' })
    const result = applyDeckOperations(deck, [{
      op: 'add_slide',
      layout: 'title-bullets',
      title: '全面赋能渠道增长',
      bullets: ['一', '二', '三', '四'],
    }])
    expect(result.messages.some((line) => line.startsWith('文案提醒：'))).toBe(true)
  })

  test('lintDeckCopy 带页码定位到具体幻灯片', () => {
    const deck = createDeckDoc({ title: '全面赋能增长' })
    const issues = lintDeckCopy(deck)
    expect(issues.length).toBeGreaterThan(0)
    expect(issues[0]!.slideIndex).toBe(0)
    expect(issues[0]!.slideId).toBe(deck.slides[0]!.id)
  })
})
