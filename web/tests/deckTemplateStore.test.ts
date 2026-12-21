import { describe, expect, test } from 'bun:test'

import type { DeckDoc } from '@/types/deck'
import { deckTheme } from '@/lib/deckThemes'
import { deckTokenColors } from '@/lib/deckTokens'
import { createDeckDoc } from '@/lib/deckLayouts'
import { colorToTemplateToken, deckToTemplatePack } from '@/lib/deckTemplateStore'
import { slideFromTemplate } from '@/lib/deckTemplateRuntime'

function deckWithShapes(): DeckDoc {
  const base = createDeckDoc({ title: '品牌模板', themeId: 'paper' })
  const theme = deckTheme('paper')
  return {
    ...base,
    slides: [
      {
        ...base.slides[0]!,
        elements: [
          {
            id: 'el_shape', type: 'shape', shape: 'rect',
            x: 40, y: 40, width: 200, height: 80, rotation: 0, opacity: 1,
            fill: theme.accent, stroke: 'transparent', strokeWidth: 0,
          },
          {
            id: 'el_text', type: 'text', role: 'title', text: '标题',
            x: 40, y: 160, width: 400, height: 80, rotation: 0, opacity: 1,
            fontSize: 40, fontWeight: 700, fontFamily: 'sans', color: theme.text,
            align: 'left', valign: 'top', lineHeight: 1.3, letterSpacing: 0,
          },
          {
            id: 'el_image', type: 'image', src: 'data:image/png;base64,AAAA', alt: '图',
            x: 40, y: 280, width: 300, height: 200, rotation: 0, opacity: 1, fit: 'cover',
          },
        ],
      },
    ],
  }
}

describe('自定义模板：从文档反解', () => {
  test('主题色被反解成语义 token', () => {
    const theme = deckTheme('paper')
    expect(colorToTemplateToken(theme.accent, theme)).toBe('@accent')
    expect(colorToTemplateToken(theme.text, theme)).toBe('@text')
    expect(colorToTemplateToken(theme.background, theme)).toBe('@background')
  })

  test('非主题色原样保留，不被主题吃掉', () => {
    const theme = deckTheme('paper')
    expect(colorToTemplateToken('#123456', theme)).toBe('#123456')
  })

  test('派生色（surfaceAlt/borderStrong）也能反解', () => {
    const theme = deckTheme('midnight')
    const table = deckTokenColors(theme)
    expect(colorToTemplateToken(table.surfaceAlt!, theme)).toBe('@surfaceAlt')
    expect(colorToTemplateToken(table.borderStrong!, theme)).toBe('@borderStrong')
  })

  test('transparent 与非色值原样返回', () => {
    const theme = deckTheme('ink')
    expect(colorToTemplateToken('transparent', theme)).toBe('transparent')
    expect(colorToTemplateToken('', theme)).toBe('')
  })
})

describe('自定义模板：文档转模板包', () => {
  test('按页保留结构，颜色收敛成 token', () => {
    const pack = deckToTemplatePack(deckWithShapes(), { name: '品牌模板' })
    expect(pack.name).toBe('品牌模板')
    expect(pack.aspect).toBe('16:9')
    expect(pack.themeId).toBe('paper')
    expect(pack.pages).toHaveLength(1)
    const page = pack.pages[0]!
    const shape = page.elements.find((element) => element.type === 'shape')
    expect(shape && shape.type === 'shape' ? shape.fill : '').toBe('@accent')
    const text = page.elements.find((element) => element.type === 'text')
    expect(text && text.type === 'text' ? text.color : '').toBe('@text')
    expect(page.background).toBe('@background')
  })

  test('图片内容被换成占位图，不把素材带进模板', () => {
    const pack = deckToTemplatePack(deckWithShapes())
    const image = pack.pages[0]!.elements.find((element) => element.type === 'image')
    expect(image && image.type === 'image' ? image.src.startsWith('data:image/svg+xml') : false).toBe(true)
  })

  test('自定义模板套用后同样跟随主题换肤', () => {
    const pack = deckToTemplatePack(deckWithShapes(), { name: '换肤' })
    const page = pack.pages[0]!
    const onPaper = slideFromTemplate(page, { aspect: '16:9', themeId: 'paper', sourceAspect: pack.aspect })
    const onInk = slideFromTemplate(page, { aspect: '16:9', themeId: 'ink', sourceAspect: pack.aspect })
    const fillOf = (slide: typeof onPaper) => {
      const shape = slide.elements.find((element) => element.type === 'shape')
      return shape && shape.type === 'shape' ? shape.fill : ''
    }
    expect(fillOf(onPaper)).toBe(deckTheme('paper').accent)
    expect(fillOf(onInk)).toBe(deckTheme('ink').accent)
    expect(fillOf(onPaper)).not.toBe(fillOf(onInk))
  })

  test('表与图表不进模板骨架，其余元素保留', () => {
    const base = deckWithShapes()
    const withTable: DeckDoc = {
      ...base,
      slides: [{
        ...base.slides[0]!,
        elements: [
          ...base.slides[0]!.elements,
          {
            id: 'el_table', type: 'table', rows: [['a', 'b']], fontSize: 16, color: '#000000',
            headerFill: '#111111', headerColor: '#FFFFFF', borderColor: '#CCCCCC', headerRow: true,
            x: 0, y: 0, width: 100, height: 100, rotation: 0, opacity: 1,
          },
        ],
      }],
    }
    const pack = deckToTemplatePack(withTable)
    const types = pack.pages[0]!.elements.map((element) => element.type)
    expect(types).not.toContain('table')
    expect(types).toHaveLength(3)
  })

  test('空文档产出的模板包没有页，不会被当成可用模板', () => {
    const base = createDeckDoc({ title: '空' })
    const empty: DeckDoc = { ...base, slides: [{ ...base.slides[0]!, elements: [] }] }
    expect(deckToTemplatePack(empty).pages).toHaveLength(0)
  })

  test('模板包 ID 前缀可区分内置与自定义', () => {
    expect(deckToTemplatePack(deckWithShapes()).id.startsWith('custom_')).toBe(true)
  })
})
