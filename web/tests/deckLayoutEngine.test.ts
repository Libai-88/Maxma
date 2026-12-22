/**
 * 布局引擎、文本测量与图文槽位的回归测试。
 *
 * 守的是「不靠模型算坐标」：字号由实测决定、要点放不下自动分栏、
 * 图片进固定槽位且不压字、编辑改长文字后字号自动收回框内。
 */
import { describe, expect, test } from 'bun:test'

import { createDeckDoc, createSlideFromSeed } from '@/lib/deckLayouts'
import {
  fallbackTextWidth,
  fitTextToBox,
  wrapTextLines,
  type DeckTextStyle,
} from '@/lib/deckTextMetrics'
import { DECK_IMAGE_LAYOUTS, layoutSlide } from '@/lib/deckLayoutEngine'
import { DECK_TEMPLATE_PACKS, slideFromTemplate } from '@/lib/deckTemplateRuntime'
import { applyDeckOperations } from '@/lib/deckOperations'
import { deckTheme } from '@/lib/deckThemes'
import type { DeckElement, DeckSlide } from '@/types/deck'

const IMG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const BASE_STYLE: DeckTextStyle = {
  fontSize: 24,
  fontWeight: 400,
  fontFamily: 'sans',
  letterSpacing: 0,
  lineHeight: 1.4,
}

function role(slide: DeckSlide, name: string): DeckElement | undefined {
  return slide.elements.find((element) => element.role === name)
}

function textFontSize(slide: DeckSlide, name: string): number | undefined {
  const element = role(slide, name)
  return element && element.type === 'text' ? element.fontSize : undefined
}

describe('文本测量（无 DOM 的确定性路径）', () => {
  test('全角按 1em、拉丁按字符类别估算', () => {
    expect(fallbackTextWidth('测试', BASE_STYLE)).toBe(48)
    const latin = fallbackTextWidth('AB', BASE_STYLE)
    expect(latin).toBeGreaterThan(24)
    expect(latin).toBeLessThan(48)
    expect(fallbackTextWidth('', BASE_STYLE)).toBe(0)
  })

  test('按框宽换行并保留显式换行', () => {
    const lines = wrapTextLines('第一段\n第二段内容很长需要折行', 120, BASE_STYLE)
    expect(lines[0]).toBe('第一段')
    expect(lines.length).toBeGreaterThan(1)
    expect(lines.every((line) => fallbackTextWidth(line, BASE_STYLE) <= 120 + 24)).toBe(true)
  })

  test('超长放不下时逐步缩字号，直到框内或到下限', () => {
    const text = '长'.repeat(80)
    const box = { width: 400, height: 100 }
    const fit = fitTextToBox(text, { ...BASE_STYLE, fontSize: 40 }, box, { minFontSize: 12 })
    expect(fit.fits).toBe(true)
    expect(fit.fontSize).toBeLessThan(40)
    expect(fit.height).toBeLessThanOrEqual(100.5)
  })

  test('到最小字号仍放不下时如实返回 fits=false', () => {
    const fit = fitTextToBox('长'.repeat(600), BASE_STYLE, { width: 200, height: 80 }, { minFontSize: 18 })
    expect(fit.fits).toBe(false)
    expect(fit.fontSize).toBe(18)
  })
})

describe('布局引擎：自动字号与自动分栏', () => {
  test('封面标题过长会自动缩小字号，不会溢出标题框', () => {
    const theme = deckTheme('midnight')
    const shortSlide = createSlideFromSeed({ layout: 'cover', title: '短标题' }, theme, '16:9')
    const longSlide = createSlideFromSeed({ layout: 'cover', title: '这是一个非常非常长的封面标题'.repeat(4) }, theme, '16:9')
    const shortSize = textFontSize(shortSlide, 'title')!
    const longSize = textFontSize(longSlide, 'title')!
    expect(longSize).toBeLessThan(shortSize)
    expect(longSize).toBeGreaterThanOrEqual(34)
  })

  test('要点多到需要双列时自动排成双列卡片', () => {
    const theme = deckTheme('paper')
    const bullets = Array.from({ length: 10 }, (_, i) => `第 ${i + 1} 条：${'很长的要点说明文字'.repeat(20)}`)
    const slide = createSlideFromSeed({ layout: 'title-bullets', title: '分栏', bullets }, theme, '16:9')
    const bodies = slide.elements.filter((element) => (
      element.type === 'text' && /^body-\d+$/.test(element.role ?? '')
    ))
    expect(bodies).toHaveLength(10)
    const left = bodies.filter((element) => element.x < 640)
    const right = bodies.filter((element) => element.x >= 640)
    expect(left).toHaveLength(5)
    expect(right).toHaveLength(5)
    const leftRightEdge = Math.max(...left.map((element) => element.x + element.width))
    const rightLeftEdge = Math.min(...right.map((element) => element.x))
    expect(leftRightEdge).toBeLessThan(rightLeftEdge)
    expect(slide.elements.filter((element) => element.type === 'shape' && element.role === 'card')).toHaveLength(10)
  })

  test('两条要点以内仍用单列卡片，不无谓拆栏', () => {
    const theme = deckTheme('paper')
    const slide = createSlideFromSeed({ layout: 'title-bullets', title: '单栏', bullets: ['第一条', '第二条'] }, theme, '16:9')
    const bodies = slide.elements.filter((element) => element.type === 'text' && /^body-\d+$/.test(element.role ?? ''))
    expect(bodies).toHaveLength(2)
    expect(role(slide, 'body-left')).toBeUndefined()
    expect(role(slide, 'body-right')).toBeUndefined()
    expect(bodies[0]!.x).toBe(bodies[1]!.x)
    expect(bodies[1]!.y).toBeGreaterThan(bodies[0]!.y)
  })

  test('卡式要点页渲染副标题与圆角卡片装饰，双栏页也有卡片与强调条', () => {
    const theme = deckTheme('midnight')
    const slide = createSlideFromSeed({
      layout: 'title-bullets',
      title: '关键结论',
      subtitle: '一页只讲一个论点',
      bullets: ['增长来自复购', '渠道成本下降', '交付周期缩短'],
    }, theme, '16:9')
    const subtitle = role(slide, 'subtitle')
    expect(subtitle && subtitle.type === 'text' ? subtitle.text : '').toBe('一页只讲一个论点')
    const cards = slide.elements.filter((element) => element.type === 'shape' && element.role === 'card')
    expect(cards).toHaveLength(3)
    expect(cards.every((card) => card.type === 'shape' && card.shape === 'roundRect' && (card.radius ?? 0) >= 12)).toBe(true)
    const two = createSlideFromSeed({
      layout: 'two-column',
      title: '对比',
      bullets: ['甲方案稳妥', '乙方案更快'],
    }, theme, '16:9')
    expect(two.elements.filter((element) => element.type === 'shape' && element.role === 'card')).toHaveLength(2)
    expect(two.elements.filter((element) => element.type === 'shape' && element.role === 'card-accent')).toHaveLength(2)
    expect(role(two, 'body-left') && role(two, 'body-right')).toBeDefined()
  })

  test('stats 版式排关键数字卡片，支持别名并在无数据时降级', () => {
    const theme = deckTheme('midnight')
    const slide = createSlideFromSeed({
      layout: 'kpi',
      title: '关键数字',
      stats: [{ value: '128%', label: '同比增速' }, { value: '4.2 亿', label: '季度营收' }, { value: '18', label: '新开门店' }],
    }, theme, '16:9')
    expect(slide.layout).toBe('stats')
    const values = slide.elements.filter((element) => element.type === 'text' && element.role === 'stat-value')
    expect(values).toHaveLength(3)
    expect(values.every((element) => element.x >= 0 && element.y >= 0 && element.x + element.width <= 1280 && element.y + element.height <= 720)).toBe(true)
    const cards = slide.elements.filter((element) => element.type === 'shape' && element.role === 'card')
    expect(cards).toHaveLength(3)
    const fallback = createSlideFromSeed({ layout: 'stats', title: '无数字', bullets: ['仅文字'] }, theme, '16:9')
    expect(fallback.layout).toBe('title-bullets')
  })

  test('agenda 与 steps 版式落在正文区且元素不越界', () => {
    const theme = deckTheme('paper')
    const agenda = createSlideFromSeed({
      layout: 'agenda', title: '今天讲三件事', bullets: ['收入结构', '渠道效率', '下一步'],
    }, theme, '16:9')
    expect(agenda.layout).toBe('agenda')
    const agendaItems = agenda.elements.filter((element) => /^body-\d+$/.test(element.role ?? ''))
    expect(agendaItems).toHaveLength(3)
    const steps = createSlideFromSeed({
      layout: 'steps', title: '落地路径', bullets: ['现状盘点', '方案设计', '试点验证', '全面推广'],
    }, theme, '16:9')
    expect(steps.layout).toBe('steps')
    expect(steps.elements.filter((element) => element.role === 'step-dot')).toHaveLength(4)
    expect(steps.elements.filter((element) => /^body-\d+$/.test(element.role ?? ''))).toHaveLength(4)
    for (const element of [...agenda.elements, ...steps.elements]) {
      expect(element.x).toBeGreaterThanOrEqual(0)
      expect(element.y).toBeGreaterThanOrEqual(0)
      expect(element.x + element.width).toBeLessThanOrEqual(1280)
      expect(element.y + element.height).toBeLessThanOrEqual(720)
    }
  })

  test('表格页不再同时绘制正文，避免表格与要点重叠', () => {
    const theme = deckTheme('paper')
    const slide = createSlideFromSeed({
      layout: 'table',
      title: '数据',
      bullets: ['不应出现'],
      table: { rows: [['列一', '列二'], ['1', '2']] },
    }, theme, '16:9')
    expect(role(slide, 'table')).toBeDefined()
    expect(role(slide, 'body')).toBeUndefined()
  })
})

describe('图文槽位', () => {
  test('image-right：图片进固定 4:3 槽位，文字列与图片不重叠', () => {
    const theme = deckTheme('midnight')
    const slide = createSlideFromSeed({
      layout: 'image-right',
      title: '图文页',
      bullets: ['左侧说明一', '左侧说明二'],
      image: { src: IMG, alt: '示意图', caption: '图 1 示意' },
    }, theme, '16:9')
    const image = role(slide, 'image')
    const body = role(slide, 'body')
    const caption = role(slide, 'caption')
    expect(image && image.type === 'image').toBe(true)
    expect(body && body.type === 'text').toBe(true)
    expect(caption && caption.type === 'text').toBe(true)
    if (!image || !body || image.type !== 'image') return
    expect(image.fit).toBe('cover')
    expect(Math.abs(image.width / image.height - 4 / 3)).toBeLessThan(0.02)
    expect(body.x + body.width).toBeLessThanOrEqual(image.x)
    expect(image.x + image.width).toBeLessThanOrEqual(1280 - 88)
  })

  test('image-left 镜像摆放；image-cover 全幅图 + 遮罩 + 标题', () => {
    const theme = deckTheme('paper')
    const left = createSlideFromSeed({
      layout: 'image-left', title: '左图', image: { src: IMG },
    }, theme, '16:9')
    const image = role(left, 'image')
    expect(image && image.x).toBe(88)
    const cover = createSlideFromSeed({
      layout: 'image-cover', title: '全幅图', subtitle: '副标题', image: { src: IMG },
    }, theme, '16:9')
    const coverImage = role(cover, 'image')
    const scrim = role(cover, 'scrim')
    expect(coverImage && coverImage.x === 0 && coverImage.width === 1280).toBe(true)
    expect(scrim).toBeDefined()
    const title = role(cover, 'title')
    expect(title && title.type === 'text' && title.text).toBe('全幅图')
  })

  test('图片版式缺图片或格式非法时回退文字版式并给出告警', () => {
    const theme = deckTheme('midnight')
    const result = layoutSlide({ layout: 'image-right', title: '缺图', bullets: ['要点'] }, theme, '16:9')
    expect(result.layout).toBe('title-bullets')
    expect(result.warnings.length).toBeGreaterThan(0)
    expect(result.elements.some((element) => element.type === 'image')).toBe(false)
  })

  test('没有显式版式但带图片时自动用图文版式', () => {
    const theme = deckTheme('midnight')
    const slide = createSlideFromSeed({ title: '自动图文', image: { src: IMG } }, theme, '16:9')
    expect(DECK_IMAGE_LAYOUTS).toContain(slide.layout as typeof DECK_IMAGE_LAYOUTS[number])
    expect(role(slide, 'image')).toBeDefined()
  })
})

describe('set_image 操作与编辑后的字号回收', () => {
  test('纯文字页插入图片会重排为图文版式并保留原要点', () => {
    const deck = createDeckDoc({ title: '插图' })
    const first = applyDeckOperations(deck, [{
      op: 'add_slide', layout: 'title-bullets', title: '两栏内容', bullets: ['要点甲', '要点乙'],
    }]).deck
    const slideId = first.slides[1]!.id
    const next = applyDeckOperations(first, [{
      op: 'set_image', slideId, image: { src: IMG, alt: '配图', caption: '图注' },
    }]).deck
    const slide = next.slides[1]!
    expect(slide.layout).toBe('image-right')
    expect(slide.elements.some((element) => element.type === 'image')).toBe(true)
    const body = slide.elements.find((element) => element.type === 'text' && element.role === 'body')
    expect(body && body.type === 'text' ? body.text : '').toContain('要点甲')
    expect(body && body.type === 'text' ? body.text : '').toContain('要点乙')
    const caption = slide.elements.find((element) => element.type === 'text' && element.role === 'caption')
    expect(caption && caption.type === 'text' ? caption.text : '').toBe('图注')
  })

  test('已有图片原位替换，不改变版式与元素数量', () => {
    const deck = createDeckDoc({ title: '换图' })
    const withImage = applyDeckOperations(deck, [{
      op: 'add_slide', layout: 'image-left', title: '左图页', image: { src: IMG, alt: '旧图' },
    }]).deck
    const slideId = withImage.slides[1]!.id
    const before = withImage.slides[1]!.elements.length
    const replaced = applyDeckOperations(withImage, [{
      op: 'set_image', slideId, image: { src: IMG, alt: '新图' },
    }]).deck.slides[1]!
    expect(replaced.elements.length).toBe(before)
    expect(replaced.layout).toBe('image-left')
    const image = replaced.elements.find((element) => element.type === 'image')
    expect(image && image.type === 'image' ? image.alt : '').toBe('新图')
  })

  test('含自定义元素的页面拒绝自动套槽位，不悄悄毁掉版面', () => {
    const deck = createDeckDoc({ title: '自定义' })
    const slideId = deck.slides[0]!.id
    const custom = applyDeckOperations(deck, [{
      op: 'add_element', slideId,
      element: { type: 'shape', shape: 'rect', x: 10, y: 10, width: 100, height: 80, fill: '#123456' },
    }]).deck
    expect(() => applyDeckOperations(custom, [{
      op: 'set_image', slideId, image: { src: IMG },
    }])).toThrow(/自定义元素/)
  })

  test('update_slide 把标题改长后字号自动收小', () => {
    const deck = createDeckDoc({ title: '短标题' })
    const slideId = deck.slides[0]!.id
    const before = deck.slides[0]!.elements.find((element) => element.type === 'text' && element.role === 'title')
    const beforeSize = before && before.type === 'text' ? before.fontSize : 0
    const next = applyDeckOperations(deck, [{
      op: 'update_slide', slideId, title: '一个足够长的标题用来触发字号回收'.repeat(4),
    }]).deck
    const after = next.slides[0]!.elements.find((element) => element.type === 'text' && element.role === 'title')
    const afterSize = after && after.type === 'text' ? after.fontSize : 0
    expect(beforeSize).toBeGreaterThan(0)
    expect(afterSize).toBeGreaterThan(0)
    expect(afterSize).toBeLessThan(beforeSize)
  })

  test('模板正文槽填入超长要点时字号收进槽位', () => {
    const pack = DECK_TEMPLATE_PACKS.find((item) => item.pages.some((page) => (
      page.elements.some((element) => element.type === 'text' && element.role === 'body')
    )))!
    const page = pack.pages.find((item) => (
      item.elements.some((element) => element.type === 'text' && element.role === 'body')
    ))!
    const base = slideFromTemplate(page, { aspect: pack.aspect, themeId: pack.themeId, sourceAspect: pack.aspect })
    const original = base.elements.find((element) => element.type === 'text' && element.role === 'body')
    expect(original).toBeDefined()
    if (!original || original.type !== 'text') return
    const filled = slideFromTemplate(page, {
      aspect: pack.aspect,
      themeId: pack.themeId,
      sourceAspect: pack.aspect,
      bullets: Array.from({ length: 8 }, () => '很长的模板要点内容用于把固定槽位撑满直到触发字号收缩'),
    })
    const after = filled.elements.find((element) => element.type === 'text' && element.role === 'body')
    expect(after).toBeDefined()
    if (!after || after.type !== 'text') return
    expect(after.fontSize).toBeLessThan(original.fontSize)
  })
})
