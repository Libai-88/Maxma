// Adapted from Zuvo Studio tests/visual-composer.test.js (ee75c182), MIT.
// See ../src/lib/deckPhoto.LICENSE for the upstream license.
import { describe, expect, test } from 'bun:test'
import { compileDeckBrief, deckDeliveryCheck } from '../src/lib/deckComposition'
import { applyDeckOperations } from '../src/lib/deckOperations'
import { normalizeDeckDoc } from '../src/lib/deckLayouts'
import { deckPhotoElements, photoCrop, photoPosition, photoSize, pickDeckPhoto } from '../src/lib/deckPhoto'
import { fallbackTextWidth } from '../src/lib/deckTextMetrics'
import { deckTheme } from '../src/lib/deckThemes'

const photos = ['one', 'two', 'three'].map((name, index) => ({
  id: 'mat_' + name, width: 1920, height: 1080, detail: 15, coverage: 100,
  zones: [{ zone: index ? '右上' as const : '左下' as const,
    ink: index ? '深字' as const : '白字' as const, clear: 95 }],
}))

function imageHeader(width: number, height: number) {
  const bytes = new Uint8Array(24)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 0x89504e47)
  view.setUint32(12, 0x49484452)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return 'data:image/png;base64,' + btoa(String.fromCharCode(...bytes))
}

describe('Zuvo photo composition', () => {
  test('the subject moves the title, alternate photos avoid repetition, and native crop keeps its aspect', () => {
    const initial = pickDeckPhoto([photos[0]!], [])!
    const withFocus = pickDeckPhoto([photos[0]!], [], { x: 230 / 1280, y: 470 / 720 })!
    expect(initial.heading.x).toBe(.25)
    expect(withFocus.heading.x).toBe(.75)
    const next = pickDeckPhoto(photos, [{ id: withFocus.asset.id, heading: withFocus.heading }])!
    expect(next.asset.id).not.toBe(withFocus.asset.id)

    const wide = { ...photos[0]!, width: 2400 }
    const frame = { width: 1280, height: 720 }
    const position = photoPosition(wide, frame, { x: .7, y: .5 }, { x: .75, y: .5 })
    const crop = photoCrop(wide.width, wide.height, frame.width, frame.height, position)
    expect(crop.width / crop.height).toBeCloseTo(16 / 9, 8)
    expect(crop.x).toBeGreaterThan(0)
    expect((wide.width * .7 - crop.x) / crop.width).toBeCloseTo(.75, 8)
  })

  test('rejects weak photos and only resolves material from the current lookup', () => {
    for (const props of [{ width: 480 }, { flat: true }, { unavailable: true }, { coverage: 30 }]) {
      expect(pickDeckPhoto([{ ...photos[0]!, ...props }], [])).toBeUndefined()
    }
    expect(photoSize(imageHeader(480, 320))).toEqual({ width: 480, height: 320 })
    const { deck } = compileDeckBrief({
      title: '宣传', audience: '访客', objective: '介绍校园',
      pages: [{ title: '学校', kind: 'cover', image: { materialId: 'mat_foreign', caption: '校景' } }],
    }, () => null)
    expect(deck.slides[0]?.elements.some(({ type }) => type === 'image')).toBe(false)
  })

  test('promotion skips a reused photograph even when it was added under another material ID', () => {
    const gate = imageHeader(1800, 1000)
    const materials = Object.fromEntries([
      ['mat_gate', gate], ['mat_copy', gate], ['mat_alt', imageHeader(1700, 1000)],
    ].map(([id, content]) => [id!, { title: '校园校门', kind: 'image' as const, content: content!, source: 'https://example.org/' + id }]))
    const compile = (alternatives: { materialId: string; caption: string }[]) => compileDeckBrief({
      title: '校园宣传', audience: '访客', objective: '了解校园', profile: 'promotion', coverage: ['校园参访', '办学特色'],
      pages: [
        { title: '走进校园', design: { layout: 'poster', subject: '校园校门' },
          image: { materialId: 'mat_gate', caption: '校园校门' } },
        { title: '办学特色', design: { layout: 'statement', topic: '办学特色' } },
        { title: '校园参访三站', design: { layout: 'milestones', topic: '校园参访' }, bullets: ['校园校门｜签到', '展厅｜看展', '图书馆｜参观'] },
        { title: '校园校门', design: { layout: 'editorial', subject: '校园校门', topic: '校园参访' },
          image: { materialId: 'mat_copy', caption: '校园校门', alternatives } },
        { title: '预约参访', design: { layout: 'statement' }, bullets: ['查看预约时间'] },
      ],
    }, (id) => materials[id] ?? null, undefined, { mat_gate: {}, mat_copy: {}, mat_alt: {} })
    const { deck } = compile([{ materialId: 'mat_alt', caption: '校园校门另一视角' }])
    expect(deck.slides[3]?.promotionDesign?.materialId).toBe('mat_alt')
    const repeated = compile([])
    expect(repeated.diagnostics.some(({ page, message }) => page === 4 && message.includes('重复'))).toBe(true)
    expect(deckDeliveryCheck(repeated.deck).blockers.some(({ slideIndex }) => slideIndex === 3)).toBe(true)
  })

  test('photo headlines fit common Chinese titles on one line at a readable size', () => {
    const title = deckPhotoElements({ title: '教育部直属的全国重点大学', subtitle: '', bullets: [],
      caption: '校园实景', pick: pickDeckPhoto([photos[0]!], [])!, cover: false, theme: deckTheme('paper') })
      .find((element) => element.type === 'text' && element.role === 'title')
    expect(title).toBeDefined()
    if (title?.type !== 'text') throw new Error('Missing headline')
    expect(title.fontSize).toBeGreaterThanOrEqual(40)
    expect(fallbackTextWidth(title.text, title)).toBeLessThan(title.width * .97)
  })

  test('university promotion requires an identifiable cover and a sourced academic claim in the visible draft', () => {
    const sources = {
      mat_wall: { kind: 'image' as const, title: '武汉理工大学西院藤蔓墙', content: imageHeader(1900, 1100), source: 'https://example.org/wall' },
      mat_gate: { kind: 'image' as const, title: '武汉理工大学西院校门', content: imageHeader(1800, 1100), source: 'https://example.org/gate' },
      mat_lib: { kind: 'image' as const, title: '校园图书馆', content: imageHeader(1700, 1100), source: 'https://example.org/library' },
      mat_fact: { kind: 'text' as const, title: '人才培养', content: '学校设立国家卓越工程师学院，推进产教融合。', source: 'https://example.org/academic' },
    }
    const build = (repair: boolean) => compileDeckBrief({
      title: '武汉理工大学', audience: '考生', objective: '介绍学校', profile: 'promotion',
      coverage: ['人才培养', '校园参访'],
      pages: [
        { title: '武汉理工大学', design: { layout: 'poster', subject: '武汉理工大学西院' },
          image: { materialId: 'mat_wall', caption: '武汉理工大学西院藤蔓墙',
            ...(repair ? { alternatives: [{ materialId: 'mat_gate', caption: '武汉理工大学西院校门' }] } : {}) } },
        { title: '人才培养', design: { layout: 'milestones', topic: '人才培养' },
          bullets: ['校企协作｜进入产业现场', '实践学习｜完成工程任务', repair ? '国家卓越工程师学院｜推进产教融合' : '展望未来｜培养工程人才'],
          evidence: [{ materialId: 'mat_fact', excerpt: '学校设立国家卓越工程师学院，推进产教融合。',
            source: { claimId: 'claim', referenceId: 'wrong-line' } }] },
        { title: '校园参访', design: { layout: 'editorial', subject: '校园图书馆', topic: '校园参访' },
          bullets: ['校园图书馆欢迎来访'], image: { materialId: 'mat_lib', caption: '校园图书馆' } },
        { title: '预约参访', design: { layout: 'statement' }, bullets: ['查看预约时间'] },
      ],
    }, (id) => sources[id as keyof typeof sources] ?? null, () => {
      const wrongLine = { claimId: 'claim', referenceId: 'wrong-line', signature: 'line', excerpt: '学校位于武汉。' }
      return { binding: wrongLine, currentBinding: wrongLine, measure: null }
    }, { mat_wall: {}, mat_gate: {}, mat_lib: {} })
    const initial = build(false)
    expect(initial.diagnostics.some(({ message }) => message.includes('大学封面'))).toBe(true)
    expect(deckDeliveryCheck(initial.deck).blockers.some(({ message }) => message.includes('办学正文'))).toBe(true)
    const deck = normalizeDeckDoc(build(true).deck)
    expect(deck.slides[0]?.promotionDesign?.materialId).toBe('mat_gate')
    expect(deck.slides[1]?.promotionDesign?.verifiedFact).toBe('国家卓越工程师学院')
    expect(deck.slides[1]?.notes).toContain('https://example.org/academic')
    expect(deck.slides[1]?.elements.some((element) => element.evidence?.some(({ referenceId }) => referenceId === 'wrong-line'))).toBe(false)
    expect(deckDeliveryCheck(deck).blockers).toEqual([])
    const fact = deck.slides[1]?.elements.find((element) => element.type === 'text' && element.text === '国家卓越工程师学院')
    if (fact?.type !== 'text') throw new Error('Missing academic claim')
    fact.text = '产教融合'
    expect(deckDeliveryCheck(deck).blockers.some(({ message }) => message.includes('办学正文'))).toBe(true)
  })

  test('cover and feature use editable elements and preserve crop through document normalization', () => {
    const { deck, diagnostics } = compileDeckBrief({
      title: '宣传', audience: '访客', objective: '介绍校园',
      pages: [
        { title: '学校', kind: 'cover', bullets: ['走进校园'], image: { materialId: 'mat_one', caption: '东区', focus: { x: .2, y: .7 } } },
        { title: '南湖图书馆', kind: 'image', bullets: ['校园中的阅读空间'],
          image: { materialId: 'mat_one', caption: '东区', alternatives: [{ materialId: 'mat_two', caption: '南湖' }] } },
      ],
    }, (id) => ({ kind: 'image', title: id, content: imageHeader(2100, 1400), source: 'https://example.org/' + id }))
    expect(diagnostics).toEqual([])
    const normalized = normalizeDeckDoc(deck)
    const [cover, feature] = normalized.slides
    const coverPhoto = cover!.elements.find((item) => item.type === 'image')
    expect(coverPhoto).toMatchObject({ materialId: 'mat_one', width: 1280, height: 720, fit: 'cover' })
    expect(coverPhoto?.type === 'image' && Number.isFinite(coverPhoto.position?.x)).toBe(true)
    const featurePhoto = feature!.elements.find((item) => item.type === 'image')!
    const featureTitle = feature!.elements.find(({ role }) => role === 'title')!
    expect(featurePhoto).toMatchObject({ materialId: 'mat_two', width: 550, height: 526 })
    expect(featureTitle.x + featureTitle.width <= featurePhoto.x || featurePhoto.x + featurePhoto.width <= featureTitle.x).toBe(true)
    const title = cover!.elements.find(({ role }) => role === 'title')!
    const edited = applyDeckOperations(normalized, [{ op: 'update_element', slideId: cover!.id, elementId: title.id, patch: { text: '新标题' } }]).deck
    expect(edited.slides[0]!.elements.find(({ id }) => id === title.id)).toMatchObject({ text: '新标题' })
    expect(edited.slides[0]!.elements.find(({ type }) => type === 'image')).toEqual(coverPhoto)
    expect(feature?.notes).toContain('https://example.org/mat_two')
  })
})
