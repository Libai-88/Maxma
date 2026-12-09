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

/** 去掉 groupId 字段（解组用）；不要留 `groupId: undefined` 这种键。 */
export function stripGroup(element: DesignElement): DesignElement {
  const { groupId: _drop, ...rest } = element
  return rest as DesignElement
}
