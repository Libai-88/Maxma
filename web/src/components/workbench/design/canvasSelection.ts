/**
 * 多选与分组的纯函数层：包围盒、命中测试、选区归约、对齐补丁。
 *
 * 抽出来有两个理由：CanvasStage 已接近 800 行体量棘轮，Konva 事件层也没法单测；
 * 这里的函数只吃普通对象，可以直接测。
 */
import type { DesignArtboard, DesignElement } from '@/types/designCanvas'

export interface SelectionBounds {
  x: number
  y: number
  width: number
  height: number
}

export type AlignTarget = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom'

/** 元素集合的包围盒；空集合返回 null。 */
export function selectionBounds(elements: readonly DesignElement[]): SelectionBounds | null {
  if (elements.length === 0) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const element of elements) {
    minX = Math.min(minX, element.x)
    minY = Math.min(minY, element.y)
    maxX = Math.max(maxX, element.x + element.width)
    maxY = Math.max(maxY, element.y + element.height)
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

/** id → 该 id 所在组的全部成员；无组或 id 不存在时返回空/自身。 */
export function groupMembers(elements: readonly DesignElement[], id: string): string[] {
  const target = elements.find((element) => element.id === id)
  if (!target) return []
  if (!target.groupId) return [id]
  return elements.filter((element) => element.groupId === target.groupId).map((element) => element.id)
}

/**
 * 展开选区里的所有组，按文档顺序去重。
 *
 * 顺序统一由元素数组决定，而不是由点击顺序决定：图层顺序与绘制顺序一致，
 * 后续对齐、变换都按这个顺序取稳定结果。
 */
export function expandSelection(elements: readonly DesignElement[], ids: readonly string[]): string[] {
  const picked = new Set<string>()
  for (const id of ids) for (const member of groupMembers(elements, id)) picked.add(member)
  if (picked.size === 0) return []
  return elements.filter((element) => picked.has(element.id)).map((element) => element.id)
}

/** 切换一个 id（组则整组进 / 整组出），返回新选区。 */
export function toggleSelection(
  elements: readonly DesignElement[],
  current: readonly string[],
  id: string,
): string[] {
  const members = groupMembers(elements, id)
  if (members.length === 0) return [...current]
  const allIn = members.every((member) => current.includes(member))
  const next = allIn
    ? current.filter((item) => !members.includes(item))
    : [...current, ...members]
  return expandSelection(elements, next)
}

/** 框选：包围盒与矩形相交即命中，隐藏元素不算。 */
export function marqueeHits(
  elements: readonly DesignElement[],
  rect: SelectionBounds,
  expandGroups = true,
): string[] {
  const hit = elements
    .filter((element) => !element.hidden
      && element.x < rect.x + rect.width
      && element.x + element.width > rect.x
      && element.y < rect.y + rect.height
      && element.y + element.height > rect.y)
    .map((element) => element.id)
  return expandGroups ? expandSelection(elements, hit) : hit
}

/** 对齐画板：返回该元素的几何补丁；多选时对每个元素各算一次。 */
export function alignPatch(
  element: DesignElement,
  artboard: DesignArtboard,
  target: AlignTarget,
): { x?: number; y?: number } {
  switch (target) {
    case 'left':
      return { x: 0 }
    case 'hcenter':
      return { x: Math.round((artboard.width - element.width) / 2) }
    case 'right':
      return { x: Math.round(artboard.width - element.width) }
    case 'top':
      return { y: 0 }
    case 'vcenter':
      return { y: Math.round((artboard.height - element.height) / 2) }
    case 'bottom':
      return { y: Math.round(artboard.height - element.height) }
    default:
      return {}
  }
}

export type DistributeAxis = 'horizontal' | 'vertical'

/**
 * 元素间对齐：把选区当成一个整体，对齐到**选区包围盒**的边或中线。
 *
 * 与 `alignPatch` 的区别是参考系：那个对齐画板，这个对齐彼此。多选时用户要
 * 「这些图标左对齐」指的是它们自己，不是画板左边缘。
 */
export function alignSelectionPatch(
  elements: readonly DesignElement[],
  target: AlignTarget,
): { id: string; patch: { x?: number; y?: number } }[] {
  const bounds = selectionBounds(elements)
  if (!bounds) return []
  return elements.map((element) => {
    switch (target) {
      case 'left':
        return { id: element.id, patch: { x: Math.round(bounds.x) } }
      case 'hcenter':
        return { id: element.id, patch: { x: Math.round(bounds.x + (bounds.width - element.width) / 2) } }
      case 'right':
        return { id: element.id, patch: { x: Math.round(bounds.x + bounds.width - element.width) } }
      case 'top':
        return { id: element.id, patch: { y: Math.round(bounds.y) } }
      case 'vcenter':
        return { id: element.id, patch: { y: Math.round(bounds.y + (bounds.height - element.height) / 2) } }
      case 'bottom':
        return { id: element.id, patch: { y: Math.round(bounds.y + bounds.height - element.height) } }
      default:
        return { id: element.id, patch: {} }
    }
  })
}

/**
 * 等距分布：**只动中间的元素**，首尾不动。
 *
 * 按元素在轴向上的**边距**均分，而不是按中心点——中心点均分会让宽窄不同的
 * 元素之间看起来疏密不匀。少于三个元素没有「中间」可动，返回空数组。
 */
export function distributePatches(
  elements: readonly DesignElement[],
  axis: DistributeAxis,
): { id: string; patch: { x?: number; y?: number } }[] {
  if (elements.length < 3) return []
  const horizontal = axis === 'horizontal'
  const sorted = [...elements].sort((a, b) => (horizontal ? a.x - b.x : a.y - b.y))
  const first = sorted[0]!
  const last = sorted[sorted.length - 1]!
  const spanStart = horizontal ? first.x : first.y
  const spanEnd = horizontal ? last.x + last.width : last.y + last.height
  const totalSize = sorted.reduce((sum, element) => sum + (horizontal ? element.width : element.height), 0)
  // 首尾之间要均分的是「空隙总量」，可以是负数（元素本来就重叠），此时按负间隙压缩。
  const gap = (spanEnd - spanStart - totalSize) / (sorted.length - 1)
  const patches: { id: string; patch: { x?: number; y?: number } }[] = []
  let cursor = spanStart
  for (const [index, element] of sorted.entries()) {
    // 按索引判首尾，不要按对象身份比 `element !== first`：元素是普通对象，
    // 一旦有 `{...}` 或反序列化副本，「首尾不动」就会退化成「全都挪」。
    const isEdge = index === 0 || index === sorted.length - 1
    if (!isEdge) {
      patches.push({
        id: element.id,
        patch: horizontal ? { x: Math.round(cursor) } : { y: Math.round(cursor) },
      })
    }
    cursor += (horizontal ? element.width : element.height) + gap
  }
  return patches
}

/** 去掉 groupId 字段（解组用）；不要留 `groupId: undefined` 这种键。 */
export function stripGroup(element: DesignElement): DesignElement {
  const { groupId: _drop, ...rest } = element
  return rest as DesignElement
}
