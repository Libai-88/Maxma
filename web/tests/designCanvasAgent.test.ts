import { describe, expect, test } from 'bun:test'

import type { DesignAsset } from '../src/types/designCanvas.ts'
import {
  applyDesignOperations,
  summarizeDesignProject,
} from '../src/components/workbench/design/canvasAgentOperations.ts'
import { createDefaultProject } from '../src/components/workbench/design/canvasModel.ts'

const imageAsset: DesignAsset = {
  id: 'asset-1',
  name: 'hero.png',
  mime: 'image/png',
  width: 320,
  height: 180,
  dataUrl: 'data:image/png;base64,AA==',
  createdAt: 1,
}

describe('Agent 画布操作模型', () => {
  test('一批 add_text/add_shape/rename 顺序执行，并选中最后新增元素', () => {
    const result = applyDesignOperations(createDefaultProject('未命名设计'), [
      { op: 'rename', name: '发布会主视觉' },
      {
        op: 'add_text',
        text: '让设计自己发生',
        x: 72,
        y: 80,
        width: 720,
        height: 220,
        fontSize: 72,
        fontWeight: 700,
        color: '#16181D',
      },
      {
        op: 'add_shape',
        shape: 'rect',
        x: 72,
        y: 760,
        width: 380,
        height: 120,
        fill: '#C96F4A',
        radius: 24,
      },
    ])

    expect(result.changed).toBe(true)
    expect(result.addedIds).toHaveLength(2)
    expect(result.project.name).toBe('发布会主视觉')
    expect(result.project.elements).toHaveLength(2)
    expect(result.project.elements[0]?.type).toBe('text')
    expect(result.project.elements[1]?.type).toBe('rect')
    expect(result.selectedId).toBe(result.addedIds[1])
  })

  test('add_image 只给宽度时按原图比例算高度，并写出 assetId', () => {
    const result = applyDesignOperations(createDefaultProject(), [
      {
        op: 'add_image',
        asset: imageAsset,
        x: 60,
        y: 60,
        width: 640,
        name: '主图',
        fit: 'cover',
      },
    ])

    const element = result.project.elements[0]
    expect(element?.type).toBe('image')
    if (element?.type !== 'image') throw new Error('expected image')
    expect(element.assetId).toBe('asset-1')
    expect(element.width).toBe(640)
    expect(element.height).toBe(360)
    expect(element.x).toBe(60)
  })

  test('update/remove/reorder 在同一个项目快照上继续生效，且不改变元素 type', () => {
    const base = applyDesignOperations(createDefaultProject(), [
      { op: 'add_shape', shape: 'rect', name: '底层', x: 10, y: 10, width: 200, height: 100 },
      { op: 'add_shape', shape: 'ellipse', name: '顶层', x: 30, y: 30, width: 200, height: 100 },
    ])
    const [firstId, secondId] = base.addedIds
    if (!firstId || !secondId) throw new Error('missing ids')

    const result = applyDesignOperations(base.project, [
      { op: 'update', id: secondId, patch: { x: 300, y: 260, fill: '#2F5D7C' } },
      { op: 'reorder', id: firstId, direction: 'up' },
    ], base.selectedId)

    expect(result.project.elements.map((element) => element.name)).toEqual(['顶层', '底层'])
    const moved = result.project.elements.find((element) => element.id === secondId)
    expect(moved?.x).toBe(300)
    expect(moved?.y).toBe(260)

    expect(() => applyDesignOperations(base.project, [
      { op: 'update', id: secondId, patch: { type: 'text' } },
    ])).toThrow('不允许改变元素 type')
  })

  test('坐标夹紧在画板内，超长文本与未知操作被明确拒绝', () => {
    const result = applyDesignOperations(createDefaultProject(), [
      { op: 'add_shape', shape: 'rect', x: 5000, y: -80, width: 300, height: 100 },
    ])
    const element = result.project.elements[0]
    expect(element?.x).toBe(780)
    expect(element?.y).toBe(0)

    expect(() => applyDesignOperations(createDefaultProject(), [
      { op: 'add_text', text: '' },
    ])).toThrow('add_text 需要非空 text')
    expect(() => applyDesignOperations(createDefaultProject(), [
      { op: 'explode' } as never,
    ])).toThrow('未知 operation')
    expect(() => applyDesignOperations(createDefaultProject(), [])).toThrow('operations 不能为空')
  })

  test('read 摘要只保留长文本预览，并带出选中元素', () => {
    const longText = '长'.repeat(400)
    const result = applyDesignOperations(createDefaultProject('摘要项目'), [
      { op: 'add_text', text: longText, name: '正文' },
    ])
    const summary = summarizeDesignProject(result.project, result.selectedId)
    const element = summary.elements[0]

    expect(summary.name).toBe('摘要项目')
    expect(summary.elementCount).toBe(1)
    expect(summary.selectedId).toBe(element?.id)
    expect(String(element?.text)).toHaveLength(321)
    expect(String(element?.text).endsWith('…')).toBe(true)
  })

  test('add_shape 携带渐变与投影，add_image 携带投影', () => {
    const result = applyDesignOperations(createDefaultProject('渐变'), [
      {
        op: 'add_shape',
        shape: 'rect',
        gradient: { type: 'linear', angle: 180, from: '#F7F3EA', to: '#2F5D7C' },
        shadow: { color: '#16181D', blur: 24, offsetX: 0, offsetY: 12, opacity: 0.2 },
      },
      { op: 'add_image', asset: imageAsset, shadow: { color: '#16181D', blur: 8, offsetX: 0, offsetY: 4, opacity: 0.2 } },
    ])
    const [shape, image] = result.project.elements
    expect(shape?.type).toBe('rect')
    if (shape?.type === 'rect') {
      expect(shape.gradient).toEqual({ type: 'linear', angle: 180, from: '#F7F3EA', to: '#2F5D7C' })
      expect(shape.shadow?.blur).toBe(24)
    }
    if (image?.type === 'image') {
      expect(image.shadow).toMatchObject({ blur: 8, offsetY: 4 })
    }
  })

  test('artboard 操作未传 gradient 时保留旧渐变，传 null 才清掉', () => {
    const seeded = applyDesignOperations(createDefaultProject('底'), [
      { op: 'artboard', gradient: { type: 'linear', angle: 90, from: '#FFFFFF', to: '#E9E1D2' } },
    ])
    expect(seeded.project.artboard.gradient?.angle).toBe(90)

    const resized = applyDesignOperations(seeded.project, [
      { op: 'artboard', width: 800, height: 600 },
    ])
    expect(resized.project.artboard).toMatchObject({ width: 800, height: 600 })
    expect(resized.project.artboard.gradient?.angle).toBe(90)

    const cleared = applyDesignOperations(resized.project, [
      { op: 'artboard', gradient: null },
    ])
    expect(cleared.project.artboard.gradient).toBeUndefined()
  })

  test('group 给至少两个元素打同一个 groupId，摘要里带出来', () => {
    const seeded = applyDesignOperations(createDefaultProject('组'), [
      { op: 'add_shape', shape: 'rect', name: 'A' },
      { op: 'add_shape', shape: 'rect', name: 'B' },
    ])
    const ids = seeded.project.elements.map((element) => element.id)
    expect(ids).toHaveLength(2)

    const grouped = applyDesignOperations(seeded.project, [{ op: 'group', ids }])
    const groupIds = grouped.project.elements.map((element) => element.groupId)
    expect(groupIds[0]).toBeTruthy()
    expect(groupIds[0]).toBe(groupIds[1])
    expect(grouped.selectedIds.sort()).toEqual([...ids].sort())

    const summary = summarizeDesignProject(grouped.project, null, grouped.selectedIds)
    expect(summary.elements.every((element) => element.groupId === groupIds[0])).toBe(true)
    expect(summary.selectedIds.sort()).toEqual([...ids].sort())
  })

  test('group 少于两个元素时报错，不产生半成品组', () => {
    const seeded = applyDesignOperations(createDefaultProject('组'), [
      { op: 'add_shape', shape: 'rect', name: 'A' },
    ])
    const id = seeded.project.elements[0]!.id
    expect(() => applyDesignOperations(seeded.project, [{ op: 'group', ids: [id] }])).toThrow()
  })

  test('ungroup 传组里任一 id 就解散整组，并留下最后一个组的其他成员不动', () => {
    const seeded = applyDesignOperations(createDefaultProject('组'), [
      { op: 'add_shape', shape: 'rect', name: 'A' },
      { op: 'add_shape', shape: 'rect', name: 'B' },
      { op: 'add_shape', shape: 'rect', name: 'C' },
    ])
    const [a, b] = seeded.project.elements.map((element) => element.id)
    // 只成 a+b 一组；c 保持独立，验证解组只被动到目标组。
    const grouped = applyDesignOperations(seeded.project, [
      { op: 'group', ids: [a!, b!] },
    ])
    expect(grouped.project.elements.filter((element) => element.groupId).length).toBe(2)

    const ungrouped = applyDesignOperations(grouped.project, [{ op: 'ungroup', ids: [b!] }])
    expect(ungrouped.project.elements.every((element) => !element.groupId)).toBe(true)
  })

  test('ungroup 的选区里没有组时报错', () => {
    const seeded = applyDesignOperations(createDefaultProject('组'), [
      { op: 'add_shape', shape: 'rect', name: 'A' },
    ])
    const id = seeded.project.elements[0]!.id
    expect(() => applyDesignOperations(seeded.project, [{ op: 'ungroup', ids: [id] }])).toThrow()
  })

  test('select 接受 ids 数组，结果里 selectedId 为 null、selectedIds 全量', () => {
    const seeded = applyDesignOperations(createDefaultProject('选'), [
      { op: 'add_shape', shape: 'rect', name: 'A' },
      { op: 'add_shape', shape: 'rect', name: 'B' },
    ])
    const [a, b] = seeded.project.elements.map((element) => element.id)
    const picked = applyDesignOperations(seeded.project, [{ op: 'select', ids: [a!, b!] }])
    expect(picked.selectedIds.sort()).toEqual([a!, b!].sort())
    expect(picked.selectedId).toBeNull()

    const single = applyDesignOperations(seeded.project, [{ op: 'select', id: a! }])
    expect(single.selectedIds).toEqual([a!])
    expect(single.selectedId).toBe(a!)

    const none = applyDesignOperations(seeded.project, [{ op: 'select', id: null }])
    expect(none.selectedIds).toEqual([])
    expect(none.selectedId).toBeNull()
  })

  test('移除组里一个成员后，剩一个成员的组标签被剥掉', () => {
    const seeded = applyDesignOperations(createDefaultProject('组'), [
      { op: 'add_shape', shape: 'rect', name: 'A' },
      { op: 'add_shape', shape: 'rect', name: 'B' },
    ])
    const [a, b] = seeded.project.elements.map((element) => element.id)
    const grouped = applyDesignOperations(seeded.project, [{ op: 'group', ids: [a!, b!] }])
    const removed = applyDesignOperations(grouped.project, [{ op: 'remove', id: a! }])
    expect(removed.project.elements).toHaveLength(1)
    expect('groupId' in (removed.project.elements[0] as object)).toBe(false)
  })

  test('align 按选区包围盒左对齐，而不是画板左边缘', () => {
    const seeded = applyDesignOperations(createDefaultProject('对齐'), [
      { op: 'add_shape', shape: 'rect', x: 100, y: 0, width: 200, height: 100, name: 'A' },
      { op: 'add_shape', shape: 'rect', x: 400, y: 200, width: 80, height: 100, name: 'B' },
    ])
    const result = applyDesignOperations(
      seeded.project,
      [{ op: 'align', target: 'left' }],
      null,
      seeded.project.elements.map((element) => element.id),
    )
    expect(result.project.elements.map((element) => element.x)).toEqual([100, 100])
    expect(result.messages.some((message) => message.includes('左边缘'))).toBe(true)
  })

  test('align 的 target 非法时报错', () => {
    const seeded = applyDesignOperations(createDefaultProject('对齐'), [
      { op: 'add_shape', shape: 'rect', name: 'A' },
    ])
    expect(() => applyDesignOperations(seeded.project, [
      { op: 'align', target: 'diagonal' as unknown as 'left' },
    ])).toThrow()
  })

  test('distribute 只挪中间元素，首尾保持不动', () => {
    const seeded = applyDesignOperations(createDefaultProject('分布'), [
      { op: 'add_shape', shape: 'rect', x: 0, y: 0, width: 100, height: 100, name: 'A' },
      { op: 'add_shape', shape: 'rect', x: 150, y: 0, width: 100, height: 100, name: 'B' },
      { op: 'add_shape', shape: 'rect', x: 500, y: 0, width: 100, height: 100, name: 'C' },
    ])
    const result = applyDesignOperations(
      seeded.project,
      [{ op: 'distribute', axis: 'horizontal' }],
      null,
      seeded.project.elements.map((element) => element.id),
    )
    const xs = result.project.elements.map((element) => element.x)
    expect(xs).toEqual([0, 250, 500])
    expect(result.messages.some((message) => message.includes('水平等距'))).toBe(true)
  })

  test('distribute 少于三个元素时报错', () => {
    const seeded = applyDesignOperations(createDefaultProject('分布'), [
      { op: 'add_shape', shape: 'rect', name: 'A' },
      { op: 'add_shape', shape: 'rect', name: 'B' },
    ])
    expect(() => applyDesignOperations(
      seeded.project,
      [{ op: 'distribute', axis: 'horizontal' }],
      null,
      seeded.project.elements.map((element) => element.id),
    )).toThrow()
  })
})
