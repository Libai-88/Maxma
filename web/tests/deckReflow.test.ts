import { expect, test } from 'bun:test'
import { applyDeckOperations } from '@/lib/deckOperations'
import { createDeckDoc } from '@/lib/deckLayouts'
import { applyDeckReflow, containsDeckBox, deckElementBounds } from '@/lib/deckReflow'

function fixture() {
  const deck = applyDeckOperations(createDeckDoc(), [{ op: 'add_slide', layout: 'blank' }]).deck
  const slide = deck.slides[1]!
  const edited = applyDeckOperations(deck, [
    { op: 'add_element', slideId: slide.id, type: 'text', text: '86 单', name: '结论', x: 80, y: 80, width: 160, height: 85, fontSize: 32 },
    { op: 'add_element', slideId: slide.id, type: 'chart', name: '图表', x: 300, y: 80, width: 560, height: 360, labels: ['试点', '门槛'], series: [{ name: '订单', values: [86, 90] }] },
    { op: 'add_element', slideId: slide.id, type: 'text', text: '备忘', name: '锁定', x: 80, y: 200, width: 160, height: 80 },
  ]).deck
  const page = edited.slides[1]!
  const [text, chart, locked] = page.elements
  const binding = { claimId: 'c'.repeat(24), referenceId: 'r'.repeat(24), signature: 'v86', excerpt: '86' }
  text!.evidence = [binding]
  chart!.evidence = [{ ...binding, point: '试点' }]
  locked!.locked = true
  const scope = { deckId: edited.id, slideId: page.id, revision: edited.revision, elementIds: [text!.id, chart!.id] }
  const edit = { elementId: text!.id, x: 100, y: 80, width: 160, height: 85 }
  return { deck: edited, page, text: text!, chart: chart!, locked: locked!, scope, edit }
}

test('reflow changes only selected geometry and preserves native chart data and evidence objects', () => {
  const { deck, page, text, chart, locked, scope, edit } = fixture()
  const chartEdit = { elementId: chart.id, x: 320, y: chart.y, width: chart.width, height: chart.height }
  const next = applyDeckReflow(deck, scope, [edit, chartEdit])
  expect(next.deck.slides[0]).toBe(deck.slides[0])
  expect(next.slide.elements).toEqual([{ ...text, x: 100 }, { ...chart, x: 320 }, locked])
  expect(next.slide.elements[0]?.evidence).toBe(text.evidence)
  expect(next.slide.elements[1]?.evidence).toBe(chart.evidence)
  expect(next.slide.elements[2]).toBe(locked)
  expect(next.edits).toEqual([edit, chartEdit])
  expect(page.elements[0]?.x).toBe(80)
})

test('rejects modifications beyond geometry, locked targets, stale bases, and new clipping or overlap', () => {
  const { deck, locked, scope, edit, text } = fixture()
  expect(() => applyDeckReflow(deck, scope, [{ ...edit, text: '999 单' }])).toThrow('只允许')
  expect(() => applyDeckReflow(deck, scope, [{ ...edit, elementId: locked.id }])).toThrow('选区外')
  expect(() => applyDeckReflow(deck, { ...scope, elementIds: [locked.id] }, [{ ...edit, elementId: locked.id }])).toThrow('已锁定')
  expect(() => applyDeckReflow({ ...deck, revision: deck.revision + 1 }, scope, [edit])).toThrow('已变更')
  expect(() => applyDeckReflow(deck, scope, [{ ...edit, x: -20 }])).toThrow('超出页面')
  expect(() => applyDeckReflow(deck, scope, [{ ...edit, width: 24, height: 20 }])).toThrow('裁切')
  expect(() => applyDeckReflow(deck, scope, [{ ...edit, x: locked.x, y: locked.y }])).toThrow('遮挡')
  expect(containsDeckBox(text, deckElementBounds({ ...text, rotation: 90 }))).toBe(false)
})
