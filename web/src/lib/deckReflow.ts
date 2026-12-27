import type { DeckDoc, DeckElement } from '../types/deck'
import { deckStageSize } from './deckLayouts'
import { overflowAtCurrentFont } from './deckPreflight'

const geometry = ['x', 'y', 'width', 'height'] as const
export type DeckBox = Pick<DeckElement, typeof geometry[number]>
export interface DeckLayoutEdit extends DeckBox { elementId: string }
export interface DeckReflowScope {
  deckId: string
  slideId: string
  revision: number
  elementIds: string[]
}

export function containsDeckBox(outer: DeckBox, inner: DeckBox, tolerance = 0) {
  return inner.x >= outer.x - tolerance && inner.y >= outer.y - tolerance
    && inner.x + inner.width <= outer.x + outer.width + tolerance
    && inner.y + inner.height <= outer.y + outer.height + tolerance
}

export function deckElementBounds(element: DeckElement): DeckBox {
  const angle = element.rotation * Math.PI / 180
  const width = Math.abs(element.width * Math.cos(angle)) + Math.abs(element.height * Math.sin(angle))
  const height = Math.abs(element.width * Math.sin(angle)) + Math.abs(element.height * Math.cos(angle))
  return { x: element.x + (element.width - width) / 2, y: element.y + (element.height - height) / 2, width, height }
}

function overlap(a: DeckBox, b: DeckBox) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return width > 0 && height > 0 ? width * height / Math.min(a.width * a.height, b.width * b.height) : 0
}

export function matchesDeckReflowBase(deck: DeckDoc, scope: DeckReflowScope) {
  return deck.id === scope.deckId && deck.revision === scope.revision
}

export const STALE_DECK_REFLOW = '演示文稿已变更，请基于当前页重新生成排版。'

export function deckReflowSelection(deck: DeckDoc, scope: DeckReflowScope) {
  if (!matchesDeckReflowBase(deck, scope)) throw new Error(STALE_DECK_REFLOW)
  const slide = deck.slides.find(({ id }) => id === scope.slideId)
  const ids = new Set(scope.elementIds)
  if (!slide || !ids.size || ids.size !== scope.elementIds.length) throw new Error('请重新框选当前页的对象。')
  const selected = slide.elements.filter(({ id, hidden, locked }) => ids.has(id) && !hidden && !locked)
  if (selected.length !== ids.size) throw new Error('选区包含已锁定、隐藏或移除的对象，请重新框选。')
  return { slide, selected, ids }
}

export function applyDeckReflow(deck: DeckDoc, scope: DeckReflowScope, input: unknown) {
  const { slide, selected, ids } = deckReflowSelection(deck, scope)
  if (!Array.isArray(input) || !input.length || input.length > ids.size) throw new Error('请返回至少一个选中对象的排版坐标。')
  const bounds = { x: 0, y: 0, ...deckStageSize(deck.aspect) }
  const edits = new Map<string, DeckLayoutEdit>()
  const originals = new Map(selected.map((element) => [element.id, element]))
  for (const value of input) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('排版坐标格式无效。')
    const { elementId, x, y, width, height } = value
    if (typeof elementId !== 'string' || !ids.has(elementId) || edits.has(elementId)) throw new Error('排版包含选区外或重复的对象。')
    const original = originals.get(elementId)!
    if (Object.keys(value).length !== 5 || ![x, y, width, height].every(Number.isFinite)) {
      throw new Error('每项只允许包含 elementId、x、y、width、height。')
    }
    const next = { ...original, x, y, width, height }
    const label = original.name ?? elementId
    if (width < Math.min(original.width, 24) || height < Math.min(original.height, 20) || !containsDeckBox(bounds, deckElementBounds(next), 0.01)) {
      throw new Error(`「${label}」的坐标超出页面或尺寸过小。`)
    }
    if (next.type === 'text' && original.type === 'text' && (width < original.width || height < original.height)
      && overflowAtCurrentFont(next)) throw new Error(`「${label}」的文本框缩小后会裁切文字。`)
    edits.set(elementId, { elementId, x, y, width, height })
  }

  const elements = slide.elements.map((element) => {
    const edit = edits.get(element.id)
    if (!edit || geometry.every((key) => edit[key] === element[key])) {
      edits.delete(element.id)
      return element
    }
    return { ...element, x: edit.x, y: edit.y, width: edit.width, height: edit.height }
  })
  if (!edits.size) throw new Error('Pi 返回的坐标与原稿相同，请具体说明想调整的位置。')

  // 装饰形状和全幅背景可与正文叠放，只阻止新产生的明显遮挡。
  const visible = elements.map((element, index) => ({ element, before: slide.elements[index]! }))
    .filter(({ element }) => !element.hidden && (element.type !== 'shape' || element.locked)
      && !(element.type !== 'text' && element.width >= bounds.width * 0.95 && element.height >= bounds.height * 0.95))
  for (const [index, a] of visible.entries()) {
    for (const b of visible.slice(index + 1)) {
      if (a.element === a.before && b.element === b.before) continue
      const oldOverlap = overlap(deckElementBounds(a.before), deckElementBounds(b.before))
      const newOverlap = overlap(deckElementBounds(a.element), deckElementBounds(b.element))
      if (newOverlap > 0.12 && newOverlap > oldOverlap + 0.02) {
        throw new Error(`「${a.element.name ?? a.element.id}」与「${b.element.name ?? b.element.id}」发生遮挡。`)
      }
    }
  }
  const updated = { ...slide, elements }
  return { slide: updated, edits: [...edits.values()], deck: { ...deck, slides: deck.slides.map((entry) => entry === slide ? updated : entry) } }
}
