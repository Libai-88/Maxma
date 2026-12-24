/**
 * 窗口布局纯函数：分栏比例、吸附、浮窗矩形与面板顺序。
 * 这些规则只处理几何与顺序，不触碰 React 与网络状态。
 */

import type { WorkbenchTab } from '@/types/workbench'
import { WORKBENCH_PANE_DATA } from '@/components/workbench/panes.generated'

export const SPLIT_PANE_IDS = ['files', 'changes', 'commands'] as const
export type SplitPaneId = typeof SPLIT_PANE_IDS[number]
export type SplitMode = 'split' | 'primary' | 'secondary'

export interface SplitLayoutState {
  mode: SplitMode
  ratio: number
}

export type SplitLayouts = Record<SplitPaneId, SplitLayoutState>

export interface FloatingRect {
  x: number
  y: number
  width: number
  height: number
}

export interface ViewportSize {
  width: number
  height: number
}

export const SPLIT_DEFAULTS: SplitLayouts = {
  files: { mode: 'split', ratio: 38 },
  changes: { mode: 'split', ratio: 36 },
  commands: { mode: 'split', ratio: 36 },
}

export const SPLIT_BOUNDS: Record<SplitPaneId, { min: number; max: number }> = {
  files: { min: 18, max: 82 },
  changes: { min: 18, max: 82 },
  commands: { min: 20, max: 72 },
}

export const SPLIT_SNAP_POINTS: Record<SplitPaneId, readonly number[]> = {
  files: [25, 38, 50, 65, 75],
  changes: [25, 36, 50, 65, 75],
  commands: [25, 36, 50, 65],
}

export const DEFAULT_PANE_ORDER: readonly WorkbenchTab[] = WORKBENCH_PANE_DATA.map((pane) => pane.id)

export const POPOUT_PANES: readonly WorkbenchTab[] = WORKBENCH_PANE_DATA.filter((pane) => pane.popout).map((pane) => pane.id)

/** 共享集合实例，避免各宿主各自 new Set 产生重复定义。 */
export const WORKBENCH_TAB_SET: ReadonlySet<WorkbenchTab> = new Set(DEFAULT_PANE_ORDER)
export const POPOUT_PANE_SET: ReadonlySet<WorkbenchTab> = new Set(POPOUT_PANES)

export const WORKBENCH_SNAP_WIDTHS = [380, 520, 680, 860] as const
export const WORKBENCH_MAXIMIZE_PULL = 64
export const FLOATING_MIN_SIZE = { width: 360, height: 260 } as const

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function clampSplitRatio(id: SplitPaneId, value: number): number {
  const bounds = SPLIT_BOUNDS[id]
  const fallback = SPLIT_DEFAULTS[id].ratio
  const numeric = Number.isFinite(value) ? value : fallback
  return Math.round(Math.min(bounds.max, Math.max(bounds.min, numeric)))
}

export function snapSplitRatio(id: SplitPaneId, value: number, threshold = 4): number {
  const clamped = clampSplitRatio(id, value)
  for (const point of SPLIT_SNAP_POINTS[id]) {
    if (Math.abs(clamped - point) <= threshold) return point
  }
  return clamped
}

export function normalizeSplitLayouts(raw: unknown): SplitLayouts {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {}
  const out = {} as SplitLayouts
  for (const id of SPLIT_PANE_IDS) {
    const entry = source[id] && typeof source[id] === 'object' && !Array.isArray(source[id])
      ? source[id] as Record<string, unknown>
      : {}
    const mode = entry.mode === 'split' || entry.mode === 'primary' || entry.mode === 'secondary'
      ? entry.mode
      : 'split'
    const ratioValue = finite(entry.ratio)
    out[id] = {
      mode,
      ratio: clampSplitRatio(id, ratioValue ?? SPLIT_DEFAULTS[id].ratio),
    }
  }
  return out
}

export function normalizePaneOrder(raw: unknown): WorkbenchTab[] {
  const valid = new Set<WorkbenchTab>(DEFAULT_PANE_ORDER)
  const ordered: WorkbenchTab[] = []
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string' && valid.has(item as WorkbenchTab) && !ordered.includes(item as WorkbenchTab)) {
        ordered.push(item as WorkbenchTab)
      }
    }
  }
  for (const item of DEFAULT_PANE_ORDER) {
    if (!ordered.includes(item)) ordered.push(item)
  }
  return ordered
}

/** 将 source 移到 target 的位置；不存在或相同则原样返回。 */
export function reorderPaneOrder<T>(order: readonly T[], source: T, target: T): T[] {
  if (source === target) return [...order]
  const from = order.indexOf(source)
  const to = order.indexOf(target)
  if (from < 0 || to < 0) return [...order]
  const next = [...order]
  const [moved] = next.splice(from, 1)
  if (moved === undefined) return [...order]
  next.splice(to, 0, moved)
  return next
}

export function snapWorkbenchWidth(value: number, threshold = 10): number {
  for (const point of WORKBENCH_SNAP_WIDTHS) {
    if (Math.abs(value - point) <= threshold) return point
  }
  return value
}

export function clampFloatingRect(
  rect: FloatingRect,
  viewport: ViewportSize,
  padding = 8,
): FloatingRect {
  const maxWidth = Math.max(FLOATING_MIN_SIZE.width, viewport.width - padding * 2)
  const maxHeight = Math.max(FLOATING_MIN_SIZE.height, viewport.height - padding * 2)
  const width = Math.min(maxWidth, Math.max(FLOATING_MIN_SIZE.width, Math.round(rect.width)))
  const height = Math.min(maxHeight, Math.max(FLOATING_MIN_SIZE.height, Math.round(rect.height)))
  const maxX = Math.max(padding, viewport.width - width - padding)
  const maxY = Math.max(padding, viewport.height - height - padding)
  return {
    x: Math.min(maxX, Math.max(padding, Math.round(rect.x))),
    y: Math.min(maxY, Math.max(padding, Math.round(rect.y))),
    width,
    height,
  }
}

export function defaultFloatingRect(viewport: ViewportSize): FloatingRect {
  const width = Math.min(760, Math.max(FLOATING_MIN_SIZE.width, viewport.width - 120))
  const height = Math.min(620, Math.max(FLOATING_MIN_SIZE.height, viewport.height - 140))
  return clampFloatingRect({
    x: Math.max(32, (viewport.width - width) / 2 + 48),
    y: Math.max(48, (viewport.height - height) / 2 - 8),
    width,
    height,
  }, viewport)
}
