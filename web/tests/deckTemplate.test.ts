import { describe, expect, test } from 'bun:test'

import type { DeckThemeId } from '@/types/deck'
import { deckTheme } from '@/lib/deckThemes'
import { deckTokenColors, mixColor, resolveDeckToken } from '@/lib/deckTokens'
import {
  DECK_TEMPLATE_PACKS,
  deckTemplatePack,
  deckTemplateSummaries,
  isDeckTemplatePackId,
  slideFromTemplate,
} from '@/lib/deckTemplateRuntime'

describe('模板语义色', () => {
  test('token 按主题解析，普通色值原样返回', () => {
    const theme = deckTheme('paper')
    expect(resolveDeckToken('@text', theme)).toBe(theme.text)
    expect(resolveDeckToken('@accent', theme)).toBe(theme.accent)
    expect(resolveDeckToken('#123456', theme)).toBe('#123456')
    expect(resolveDeckToken('transparent', theme)).toBe('transparent')
  })

  test('inverse 在深色与浅色主题下都与底色反差', () => {
    const dark = deckTokenColors(deckTheme('midnight'))
    const light = deckTokenColors(deckTheme('paper'))
    expect(dark.inverse).toBe(deckTheme('midnight').surface)
    expect(light.inverse).toBe(deckTheme('paper').text)
    expect(dark.inverseText).toBe(deckTheme('midnight').text)
    expect(light.inverseText).toBe(deckTheme('paper').surface)
  })

  test('mixColor 端点与中点正确', () => {
    expect(mixColor('#000000', '#FFFFFF', 0)).toBe('#000000')
    expect(mixColor('#000000', '#FFFFFF', 1)).toBe('#FFFFFF')
    expect(mixColor('#000000', '#FFFFFF', 0.5)).toBe('#808080')
    expect(mixColor('#000000', '#FFFFFF', 5)).toBe('#FFFFFF')
  })
})

describe('内置模板包', () => {
  test('三套模板都在，页数符合预期', () => {
    expect(DECK_TEMPLATE_PACKS).toHaveLength(3)
    const counts = Object.fromEntries(DECK_TEMPLATE_PACKS.map((pack) => [pack.id, pack.pages.length]))
    expect(counts).toEqual({ report_core: 13, presentation_core: 20, presentation_core_43: 16 })
  })

  test('每套模板都有封面与结尾，且许可证可追溯', () => {
    for (const pack of DECK_TEMPLATE_PACKS) {
      expect(pack.pages.some((page) => page.role === 'cover')).toBe(true)
      expect(pack.source.repo).toBe('hugohe3/ppt-master')
      expect(pack.source.license).toBe('MIT')
      for (const page of pack.pages) {
        // blank 版式是有意留白，其余版式必须带结构。
        if (page.role === 'blank') continue
        expect(page.elements.length).toBeGreaterThan(0)
      }
    }
  })

  test('模板元素几何全部落在画布内', () => {
    for (const pack of DECK_TEMPLATE_PACKS) {
      const height = pack.aspect === '4:3' ? 960 : 720
      for (const page of pack.pages) {
        for (const element of page.elements) {
          expect(element.x).toBeGreaterThanOrEqual(0)
          expect(element.y).toBeGreaterThanOrEqual(0)
          expect(element.x + element.width).toBeLessThanOrEqual(1280 + 1)
          expect(element.y + element.height).toBeLessThanOrEqual(height + 1)
        }
      }
    }
  })

  test('模板包 ID 查询与校验', () => {
    expect(deckTemplatePack('report_core')?.name).toBe('报告核心')
    expect(deckTemplatePack('nope')).toBeNull()
    expect(isDeckTemplatePackId('presentation_core')).toBe(true)
    expect(isDeckTemplatePackId('nope')).toBe(false)
  })
})

describe('模板套用', () => {
  test('封面页套用后标题被替换，颜色解析成真实色值', () => {
    const pack = deckTemplatePack('report_core')!
    const cover = pack.pages.find((page) => page.role === 'cover')!
    const slide = slideFromTemplate(cover, {
      aspect: '16:9',
      themeId: 'paper',
      sourceAspect: pack.aspect,
      title: '季度经营复盘',
      subtitle: '2026 年第四季度',
    })
    const title = slide.elements.find((element) => element.type === 'text' && element.role === 'title')
    expect(title && title.type === 'text' ? title.text : '').toBe('季度经营复盘')
    const subtitle = slide.elements.find((element) => element.type === 'text' && element.role === 'subtitle')
    expect(subtitle && subtitle.type === 'text' ? subtitle.text : '').toBe('2026 年第四季度')
    expect(slide.background).toBe(deckTheme('paper').text)
    for (const element of slide.elements) {
      if (element.type === 'shape') {
        expect(element.fill.startsWith('@')).toBe(false)
        expect(element.stroke.startsWith('@')).toBe(false)
      }
      if (element.type === 'text') expect(element.color.startsWith('@')).toBe(false)
    }
  })

  test('bullets 按行填进 body 槽，未给文本时保留占位文案', () => {
    const pack = deckTemplatePack('presentation_core')!
    const content = pack.pages.find((page) => page.layout === 'two_content')!
    const filled = slideFromTemplate(content, {
      aspect: '16:9',
      themeId: 'midnight',
      sourceAspect: pack.aspect,
      bullets: ['要点一', '要点二', '要点三', '要点四'],
    })
    const bodies = filled.elements.filter((element) => element.type === 'text' && element.role === 'body')
    expect(bodies.length).toBeGreaterThan(0)
    const joined = bodies.map((element) => (element.type === 'text' ? element.text : '')).join('\n')
    expect(joined).toContain('• 要点一')
    expect(joined).toContain('• 要点四')

    const blank = slideFromTemplate(content, {
      aspect: '16:9',
      themeId: 'midnight',
      sourceAspect: pack.aspect,
    })
    const blankBodies = blank.elements.filter((element) => element.type === 'text' && element.role === 'body')
    expect(blankBodies.length).toBeGreaterThan(0)
    expect(blankBodies.every((element) => element.type === 'text' && element.text.length > 0)).toBe(true)

    const threeCard = pack.pages.find((page) => page.layout === 'three_card')!
    const cards = slideFromTemplate(threeCard, {
      aspect: '16:9',
      themeId: 'midnight',
      sourceAspect: pack.aspect,
      title: '三卡',
      bullets: ['卡片一内容', '卡片二内容', '卡片三内容'],
    })
    const cardBodies = cards.elements.filter((element) => element.type === 'text' && element.role === 'body')
    expect(cardBodies.map((element) => (element.type === 'text' ? element.text : ''))).toEqual([
      '• 卡片一内容',
      '• 卡片二内容',
      '• 卡片三内容',
    ])
    const sparse = slideFromTemplate(threeCard, {
      aspect: '16:9',
      themeId: 'midnight',
      sourceAspect: pack.aspect,
      title: '三卡',
      bullets: ['只填一张'],
    })
    const sparseBodies = sparse.elements.filter((element) => element.type === 'text' && element.role === 'body')
    expect(sparseBodies.map((element) => (element.type === 'text' ? element.text : ''))).toEqual(['• 只填一张', '', ''])
  })

  test('4:3 模板套到 4:3 文档时纵向铺满，元素不被裁切', () => {
    const pack = deckTemplatePack('presentation_core_43')!
    const cover = pack.pages.find((page) => page.role === 'cover')!
    const slide = slideFromTemplate(cover, {
      aspect: '4:3',
      themeId: 'ink',
      sourceAspect: pack.aspect,
      title: '课堂讲义',
    })
    for (const element of slide.elements) {
      expect(element.x + element.width).toBeLessThanOrEqual(1281)
      expect(element.y + element.height).toBeLessThanOrEqual(961)
    }
    const title = slide.elements.find((element) => element.type === 'text' && element.role === 'title')
    expect(title && title.type === 'text' ? title.text : '').toBe('课堂讲义')
  })

  test('跨比例套用（16:9 模板进 4:3 文档）时纵向居中且不越界', () => {
    const pack = deckTemplatePack('presentation_core')!
    const cover = pack.pages.find((page) => page.role === 'cover')!
    const slide = slideFromTemplate(cover, {
      aspect: '4:3',
      themeId: 'midnight',
      sourceAspect: pack.aspect,
      title: '跨比例',
    })
    for (const element of slide.elements) {
      expect(element.y).toBeGreaterThanOrEqual(0)
      expect(element.y + element.height).toBeLessThanOrEqual(961)
    }
  })

  test('同一模板在不同主题下解析出不同色值', () => {
    const pack = deckTemplatePack('report_core')!
    const cover = pack.pages.find((page) => page.role === 'cover')!
    const make = (themeId: DeckThemeId) => slideFromTemplate(cover, {
      aspect: '16:9', themeId, sourceAspect: pack.aspect, title: 'T',
    })
    expect(make('midnight').background).not.toBe(make('paper').background)
    expect(make('ink').background).not.toBe(make('clay').background)
  })

  test('画廊摘要带封面预览且页数正确', () => {
    const summaries = deckTemplateSummaries()
    expect(summaries).toHaveLength(3)
    for (const summary of summaries) {
      expect(summary.pageCount).toBeGreaterThan(0)
      expect(summary.preview.elements.length).toBeGreaterThan(0)
      expect(summary.preview.background.startsWith('@')).toBe(false)
      for (const element of summary.preview.elements) {
        if (element.type === 'text') expect(element.color.startsWith('@')).toBe(false)
      }
    }
  })

  test('生成元素 ID 唯一，可安全写入文档', () => {
    const pack = deckTemplatePack('presentation_core')!
    const slide = slideFromTemplate(pack.pages[1]!, {
      aspect: '16:9', themeId: 'midnight', sourceAspect: pack.aspect,
    })
    const ids = slide.elements.map((element) => element.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(slide.id.startsWith('slide_')).toBe(true)
  })
})
