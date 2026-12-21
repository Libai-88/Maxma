/**
 * 槽位容量约束：模板槽位放不下时缩字号、截断并把超出内容退到备注。
 */
import { describe, expect, test } from 'bun:test'

import { slotCapacityLines, textFitsBox, trimTextToSlot } from '@/lib/deckSlotLimits'
import { fitTextToBox } from '@/lib/deckTextMetrics'
import { DECK_TEMPLATE_PACKS, slideFromTemplate } from '@/lib/deckTemplateRuntime'
import type { DeckTextElement } from '@/types/deck'

const STYLE = { fontSize: 16, fontWeight: 400 as const, fontFamily: 'sans' as const, letterSpacing: 0, lineHeight: 1.4 }
const BOX = { width: 240, height: 60 }

describe('槽位容量', () => {
  test('容量按行数算', () => {
    expect(slotCapacityLines(BOX, 16, 1.4)).toBe(2)
    expect(slotCapacityLines({ width: 240, height: 30 }, 16, 1.4)).toBe(1)
  })

  test('放得下的文字原样保留', () => {
    const result = trimTextToSlot('第一行\n第二行', STYLE, BOX, 16)
    expect(result.fits).toBe(true)
    expect(result.text).toBe('第一行\n第二行')
    expect(result.dropped).toBe('')
  })

  test('放不下的文字按行截断并加省略号，剩余内容交还调用方', () => {
    const text = Array.from({ length: 6 }, (_, i) => `第 ${i + 1} 行内容`).join('\n')
    const result = trimTextToSlot(text, STYLE, BOX, 16)
    expect(result.fits).toBe(false)
    expect(result.text.split('\n').length).toBe(2)
    expect(result.text.endsWith('…')).toBe(true)
    expect(result.dropped).toContain('第 3 行内容')
    const check = fitTextToBox(result.text, STYLE, BOX, { maxFontSize: 16, minFontSize: 16 })
    expect(check.fits).toBe(true)
  })
})

describe('模板槽位填超的降级', () => {
  test('要点超出版式容量时：剩余进备注并记录版式提醒，槽内文字仍放得下', () => {
    const pack = DECK_TEMPLATE_PACKS.find((item) => item.pages.some((page) => (
      page.elements.some((element) => element.type === 'text' && element.role === 'body')
    )))!
    const page = pack.pages.find((item) => (
      item.elements.some((element) => element.type === 'text' && element.role === 'body')
    ))!
    const bullets = Array.from({ length: 12 }, (_, i) => `要点 ${i + 1}：${'很长的说明文字'.repeat(10)}`)
    const slide = slideFromTemplate(page, {
      aspect: pack.aspect,
      themeId: pack.themeId,
      sourceAspect: pack.aspect,
      title: '容量降级测试',
      bullets,
    })
    const body = slide.elements.find((element): element is DeckTextElement => (
      element.type === 'text' && element.role === 'body'
    ))
    expect(body).toBeDefined()
    expect(slide.layoutWarnings?.length ?? 0).toBeGreaterThan(0)
    expect(slide.notes).toContain('【排版降级】')
    expect(slide.notes).toMatch(/要点|槽位/)
    // 槽内文字必须仍在框内（没有撑破网格）
    expect(textFitsBox(body!, body!.text)).toBe(true)
  })

  test('标题填超时同样降级到备注且不溢出槽位', () => {
    const pack = DECK_TEMPLATE_PACKS[0]!
    const page = pack.pages.find((item) => item.role === 'cover') ?? pack.pages[0]!
    const title = '非常长的标题'.repeat(20)
    const slide = slideFromTemplate(page, {
      aspect: pack.aspect,
      themeId: pack.themeId,
      sourceAspect: pack.aspect,
      title,
    })
    const titleElement = slide.elements.find((element): element is DeckTextElement => (
      element.type === 'text' && element.role === 'title'
    ))
    expect(titleElement).toBeDefined()
    expect(titleElement!.text.length).toBeLessThan(title.length)
    expect(slide.notes).toContain('【排版降级】')
    expect(textFitsBox(titleElement!, titleElement!.text)).toBe(true)
  })

  test('未填内容时模板占位文案不受影响', () => {
    const pack = DECK_TEMPLATE_PACKS[0]!
    const page = pack.pages[0]!
    const slide = slideFromTemplate(page, {
      aspect: pack.aspect,
      themeId: pack.themeId,
      sourceAspect: pack.aspect,
    })
    expect(slide.notes).toBe('')
    expect(slide.layoutWarnings).toBeUndefined()
  })
})
