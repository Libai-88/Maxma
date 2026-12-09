import { describe, expect, test } from 'bun:test'

import { createDefaultProject, createShapeElement, createTextElement, pruneGroups } from '../src/components/workbench/design/canvasModel.ts'
import {
  alignPatch,
  alignSelectionPatch,
  distributePatches,
  expandSelection,
  groupMembers,
  marqueeHits,
  selectionBounds,
  stripGroup,
  toggleSelection,
} from '../src/components/workbench/design/canvasSelection.ts'
import type { DesignElement } from '../src/types/designCanvas.ts'

function element(id: string, x: number, y: number, width = 100, height = 100): DesignElement {
  return {
    id,
    type: 'rect',
    name: id,
    x,
    y,
    width,
    height,
    rotation: 0,
    opacity: 1,
    locked: false,
    hidden: false,
    fill: '#C96F4A',
    stroke: 'transparent',
    strokeWidth: 0,
    radius: 0,
  }
}

function grouped(ids: string[], groupId: string): DesignElement[] {
  return ids.map((id, index) => ({ ...element(id, index * 120, 0), groupId }))
}

describe('画布选区纯函数', () => {
  test('包围盒覆盖全部元素，空集合返回 null，隐藏元素也计入（几何事实）', () => {
    expect(selectionBounds([])).toBeNull()
    const bounds = selectionBounds([element('a', 10, 20, 100, 50), element('b', 200, 80, 40, 40)])
    expect(bounds).toEqual({ x: 10, y: 20, width: 230, height: 100 })
  })

  test('groupMembers 返回整组；无组只返回自身；未知 id 返回空', () => {
    const elements = [...grouped(['a', 'b'], 'g1'), element('c', 400, 0)]
    expect(groupMembers(elements, 'a')).toEqual(['a', 'b'])
    expect(groupMembers(elements, 'c')).toEqual(['c'])
    expect(groupMembers(elements, 'missing')).toEqual([])
  })

  test('expandSelection 展开整组，并按文档顺序去重', () => {
    const elements = [...grouped(['a', 'b'], 'g1'), element('c', 400, 0)]
    expect(expandSelection(elements, ['b'])).toEqual(['a', 'b'])
    expect(expandSelection(elements, ['c', 'a'])).toEqual(['a', 'b', 'c'])
    expect(expandSelection(elements, ['b', 'a'])).toEqual(['a', 'b'])
    expect(expandSelection(elements, [])).toEqual([])
  })

  test('toggleSelection：无组时增删单个，有组时整组进出', () => {
    const elements = [...grouped(['a', 'b'], 'g1'), element('c', 400, 0)]
    expect(toggleSelection(elements, [], 'c')).toEqual(['c'])
    expect(toggleSelection(elements, ['c'], 'c')).toEqual([])
    expect(toggleSelection(elements, [], 'a')).toEqual(['a', 'b'])
    expect(toggleSelection(elements, ['a', 'b'], 'b')).toEqual([])
    expect(toggleSelection(elements, ['c'], 'a')).toEqual(['a', 'b', 'c'])
  })

  test('marqueeHits：相交即命中，隐藏元素不算，默认展开整组', () => {
    const elements = [
      ...grouped(['a', 'b'], 'g1'),
      { ...element('c', 500, 500), hidden: true },
      element('d', 900, 900),
    ]
    const hit = marqueeHits(elements, { x: 0, y: 0, width: 130, height: 200 })
    expect(hit).toEqual(['a', 'b'])
    expect(marqueeHits(elements, { x: 480, y: 480, width: 100, height: 100 })).toEqual([])
    // 展开关掉但相交仍按元素几何判：a(0..100) 与 b(120..220) 都落在 0..130 内。
    expect(marqueeHits(elements, { x: 0, y: 0, width: 130, height: 200 }, false)).toEqual(['a', 'b'])
  })

  test('marqueeHits 与元素完全不相交时不命中（边界相邻不算）', () => {
    const elements = [element('a', 100, 100)]
    expect(marqueeHits(elements, { x: 0, y: 0, width: 100, height: 100 })).toEqual([])
    expect(marqueeHits(elements, { x: 199, y: 0, width: 100, height: 100 })).toEqual([])
    // 199..299 与 100..200 确实相交，命中；要测不相交得从 200 起。
    expect(marqueeHits(elements, { x: 199, y: 0, width: 100, height: 300 })).toEqual(['a'])
    expect(marqueeHits(elements, { x: 201, y: 0, width: 10, height: 10 })).toEqual([])
    expect(marqueeHits(elements, { x: 190, y: 0, width: 10, height: 300 })).toEqual(['a'])
  })

  test('alignPatch 按画板算六个对齐位置', () => {
    const artboard = { width: 1000, height: 800, background: '#fff' }
    const el = element('a', 37, 91, 200, 100)
    expect(alignPatch(el, artboard, 'left')).toEqual({ x: 0 })
    expect(alignPatch(el, artboard, 'hcenter')).toEqual({ x: 400 })
    expect(alignPatch(el, artboard, 'right')).toEqual({ x: 800 })
    expect(alignPatch(el, artboard, 'top')).toEqual({ y: 0 })
    expect(alignPatch(el, artboard, 'vcenter')).toEqual({ y: 350 })
    expect(alignPatch(el, artboard, 'bottom')).toEqual({ y: 700 })
  })

  test('元素间对齐参考系是选区包围盒，不是画板', () => {
    const els = [element('a', 100, 100, 200, 100), element('b', 400, 260, 80, 40)]
    // 包围盒 x=100..480，宽 380。
    const left = alignSelectionPatch(els, 'left')
    expect(left).toEqual([{ id: 'a', patch: { x: 100 } }, { id: 'b', patch: { x: 100 } }])

    const right = alignSelectionPatch(els, 'right')
    // 480 - 200 = 280；480 - 80 = 400。
    expect(right[0]!.patch.x).toBe(280)
    expect(right[1]!.patch.x).toBe(400)

    const hcenter = alignSelectionPatch(els, 'hcenter')
    // 100 + (380-200)/2 = 190；100 + (380-80)/2 = 250。
    expect(hcenter[0]!.patch.x).toBe(190)
    expect(hcenter[1]!.patch.x).toBe(250)

    expect(alignSelectionPatch([], 'left')).toEqual([])
  })

  test('元素间垂直对齐同理', () => {
    const els = [element('a', 0, 100, 100, 200), element('b', 300, 420, 100, 40)]
    const top = alignSelectionPatch(els, 'top')
    expect(top).toEqual([{ id: 'a', patch: { y: 100 } }, { id: 'b', patch: { y: 100 } }])
    // 包围盒 y=100..460，高 360。
    const bottom = alignSelectionPatch(els, 'bottom')
    expect(bottom[0]!.patch.y).toBe(260)
    expect(bottom[1]!.patch.y).toBe(420)
    const vcenter = alignSelectionPatch(els, 'vcenter')
    // 100 + (360-200)/2 = 180；100 + (360-40)/2 = 260。
    expect(vcenter[0]!.patch.y).toBe(180)
    expect(vcenter[1]!.patch.y).toBe(260)
  })

  test('水平等距分布：首尾不动，中间按边距均分', () => {
    // 宽度 100，三元素原始 x = 0 / 150 / 500，首尾跨度 0..600，总宽 300，
    // 两个间隙各 150，所以中间那个落在 250。
    const els = [element('a', 0, 0, 100, 100), element('b', 150, 0, 100, 100), element('c', 500, 0, 100, 100)]
    const patches = distributePatches(els, 'horizontal')
    expect(patches).toHaveLength(1)
    expect(patches[0]).toEqual({ id: 'b', patch: { x: 250 } })
  })

  test('等距分布按排序后的位置算，与传入顺序无关；宽窄不同也均分边距', () => {
    const wide = element('wide', 0, 0, 200, 100)
    const narrow = element('narrow', 260, 0, 50, 100)
    const tail = element('tail', 600, 0, 100, 100)
    // 传入顺序乱序：跨度 0..700，总宽 350，两个间隙各 175。
    // narrow 应落在 200+175 = 375。
    const patches = distributePatches([tail, narrow, wide], 'horizontal')
    expect(patches).toEqual([{ id: 'narrow', patch: { x: 375 } }])
  })

  test('垂直等距分布同理', () => {
    const els = [element('a', 0, 0, 100, 100), element('b', 0, 120, 100, 100), element('c', 0, 400, 100, 100)]
    // 跨度 0..500，总高 300，两个间隙各 100，中间落在 200。
    expect(distributePatches(els, 'vertical')).toEqual([{ id: 'b', patch: { y: 200 } }])
  })

  test('少于三个元素没有可分布的中间项，返回空', () => {
    expect(distributePatches([], 'horizontal')).toEqual([])
    expect(distributePatches([element('a', 0, 0)], 'horizontal')).toEqual([])
    expect(distributePatches([element('a', 0, 0), element('b', 300, 0)], 'horizontal')).toEqual([])
  })

  test('元素本来就重叠（负间隙）时也能分布，结果不越界于原跨度之外', () => {
    const els = [element('a', 0, 0, 100, 100), element('b', 10, 0, 100, 100), element('c', 50, 0, 100, 100)]
    const patches = distributePatches(els, 'horizontal')
    // 跨度 0..150，总宽 300，间隙 (150-300)/2 = -75，中间在 25。
    expect(patches[0]).toEqual({ id: 'b', patch: { x: 25 } })
  })

  test('pruneGroups 剥掉只剩一个成员的组标签，保留真组与无组元素', () => {
    const elements: DesignElement[] = [
      ...grouped(['a', 'b'], 'g1'),
      { ...element('solo', 400, 0), groupId: 'g2' },
      element('plain', 600, 0),
    ]
    const pruned = pruneGroups(elements)
    expect(pruned[0]!.groupId).toBe('g1')
    expect(pruned[1]!.groupId).toBe('g1')
    expect('groupId' in (pruned[2] as object)).toBe(false)
    expect('groupId' in (pruned[3] as object)).toBe(false)
  })

  test('stripGroup 删键而不是写 undefined', () => {
    const stripped = stripGroup({ ...element('a', 0, 0), groupId: 'g1' })
    expect('groupId' in (stripped as object)).toBe(false)
  })

  test('旧项目序列化里没有 groupId 时，归一化不凭空造组', () => {
    const project = createDefaultProject('旧稿')
    project.elements = [createShapeElement('rect', 10, 10, 100, 100, []), createTextElement(0, 0, [])]
    for (const item of project.elements) expect('groupId' in (item as object)).toBe(false)
  })
})
