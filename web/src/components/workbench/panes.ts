/**
 * Workbench Pane 注册表（唯一入口）。
 *
 * tab 顺序、中文名、运行环境依赖、keep-alive 策略和组件加载器都只在这里
 * 声明。WorkbenchHost 只负责布局、宽度和挂载策略，不再手写 tab 清单或
 * `activeTab === ...` 分支；测试直接覆盖这里的纯函数，防止“UI 说有、
 * 运行时没有”的死入口回潮。
 *
 * 组件用动态 import 声明，首次访问才加载：CodeMirror、浏览器面板不会
 * 挤进 ChatView 首屏 chunk。
 */

import type { ComponentType } from 'react'
import {
  FolderClosed,
  Frame,
  GitCompareArrows,
  Globe2,
  Boxes,
  LibraryBig,
  ListChecks,
  Brain,
  Presentation,
  SquareTerminal,
  type LucideIcon,
} from 'lucide-react'

import type { WorkbenchPaneProps } from './paneProps'
import type { WorkbenchTab } from '@/types/workbench'
import { WORKBENCH_PANE_DATA } from './panes.generated'

export type WorkbenchPaneComponent = ComponentType<WorkbenchPaneProps>
export type WorkbenchPaneGroup = 'conversation' | 'design' | 'workspace' | 'browse'

export interface WorkbenchPaneGroupMeta {
  id: WorkbenchPaneGroup
  label: string
}

export const WORKBENCH_PANE_GROUPS: readonly WorkbenchPaneGroupMeta[] = [
  { id: 'conversation', label: '对话' },
  { id: 'design', label: '设计' },
  { id: 'workspace', label: '工作区' },
  { id: 'browse', label: '网页' },
] as const

export interface WorkbenchPaneMeta {
  id: WorkbenchTab
  label: string
  /** 面板在选择器里的用途分组；宿主不再手写第二份层级。 */
  group: WorkbenchPaneGroup
  /** 一句话说明，展开目录时帮助用户判断该打开哪个面板。 */
  summary: string
  icon: LucideIcon
  /** `desktop` 需要 preload 的文件/命令桥；`browser` 还需要原生浏览器桥。 */
  requires: 'none' | 'desktop' | 'browser'
  /** 挂载后是否保留状态。编辑器草稿、命令输出必须保活。 */
  keepAlive: boolean
  /** Pane 内容容器的滚动/内边距策略；宿主不再按 tab 写分支。 */
  bodyClassName: string
  /** 首次访问时才执行的组件加载器（代码分割）。 */
  load: () => Promise<{ default: WorkbenchPaneComponent }>
}

/** 图标与动态 import 是 UI 专属绑定；顺序、文案、requires、popout 和 keepAlive 均来自统一注册表。 */
const PANE_UI: Record<WorkbenchTab, { icon: LucideIcon; load: () => Promise<{ default: WorkbenchPaneComponent }> }> = {
  reasoning: { icon: Brain, load: () => import('./ReasoningPane').then((module) => ({ default: module.ReasoningPane })) },
  tasks: { icon: ListChecks, load: () => import('./TasksPane').then((module) => ({ default: module.TasksPane })) },
  canvas: { icon: Frame, load: () => import('./design/DesignCanvasPane').then((module) => ({ default: module.DesignCanvasPane })) },
  deck: { icon: Presentation, load: () => import('./deck/DeckPane').then((module) => ({ default: module.DeckPane })) },
  assets: { icon: LibraryBig, load: () => import('./AssetsPane').then((module) => ({ default: module.AssetsPane })) },
  materials: { icon: Boxes, load: () => import('./MaterialsPane').then((module) => ({ default: module.MaterialsPane })) },
  files: { icon: FolderClosed, load: () => import('./FilesPane').then((module) => ({ default: module.FilesPane })) },
  changes: { icon: GitCompareArrows, load: () => import('./ChangesPane').then((module) => ({ default: module.ChangesPane })) },
  commands: { icon: SquareTerminal, load: () => import('./CommandPane').then((module) => ({ default: module.CommandPane })) },
  browser: { icon: Globe2, load: () => import('./BrowserPane').then((module) => ({ default: module.BrowserPane })) },
}

export const WORKBENCH_PANES: readonly WorkbenchPaneMeta[] = WORKBENCH_PANE_DATA.map((meta) => ({
  ...meta,
  ...PANE_UI[meta.id],
}))

export const WORKBENCH_PANE_LABELS = Object.fromEntries(
  WORKBENCH_PANES.map((pane) => [pane.id, pane.label]),
) as Record<WorkbenchTab, string>

export interface WorkbenchBridgeAvailability {
  /** `window.maxmaDesktop.pickPath` 等文件/命令桥。 */
  desktop: boolean
  /** `window.maxmaDesktop.browser` 原生浏览器桥。 */
  browser: boolean
}

/** 按真实运行时桥与已启用插件生成可用 tab；纯 Web 或已禁用插件不出现死入口。 */
export function availableWorkbenchTabs(
  bridge: WorkbenchBridgeAvailability,
  disabledPanes: readonly string[] = [],
): WorkbenchTab[] {
  const disabled = new Set(disabledPanes)
  return WORKBENCH_PANES.filter((pane) => {
    if (disabled.has(pane.id)) return false
    if (pane.requires === 'desktop') return bridge.desktop
    if (pane.requires === 'browser') return bridge.desktop && bridge.browser
    return true
  }).map((pane) => pane.id)
}

/** 按用途分组，供“展开面板”选择器直接渲染；不把全部入口横排堆在标题下。 */
export function groupedWorkbenchPanes(tabs: readonly WorkbenchTab[]): Array<
  WorkbenchPaneGroupMeta & { panes: WorkbenchPaneMeta[] }
> {
  return WORKBENCH_PANE_GROUPS.flatMap((group) => {
    const panes = WORKBENCH_PANES.filter((pane) => pane.group === group.id && tabs.includes(pane.id))
    return panes.length ? [{ ...group, panes }] : []
  })
}

/**
 * 解析当前会话该显示的 tab。持久化的 activeTab 可能来自旧版本或被删掉的
 * 能力（例如浏览器桥未注入），此时回到推理，而不是渲染空壳。
 */
export function resolveWorkbenchTab(
  tabs: readonly WorkbenchTab[],
  preferred: WorkbenchTab | undefined,
): WorkbenchTab {
  if (preferred && tabs.includes(preferred)) return preferred
  return tabs[0] ?? 'reasoning'
}

/** 把当前激活 Pane 加入已打开列表（去重、保持顺序）；未关闭的页签切换时保持挂载。 */
export function rememberVisitedPane(
  visited: readonly WorkbenchTab[],
  active: WorkbenchTab,
): WorkbenchTab[] {
  return visited.includes(active) ? [...visited] : [...visited, active]
}

/** 关闭一个已打开 Pane：返回剩余页签与应切换到的相邻页签；没有剩余页签时 nextActive 为 null。 */
export function closeOpenPane(
  opened: readonly WorkbenchTab[],
  closing: WorkbenchTab,
  active: WorkbenchTab,
): { openTabs: WorkbenchTab[]; nextActive: WorkbenchTab | null } {
  const openTabs = opened.filter((tab) => tab !== closing)
  if (active !== closing && openTabs.includes(active)) return { openTabs, nextActive: active }
  if (openTabs.length === 0) return { openTabs, nextActive: null }
  const closedIndex = Math.max(0, opened.indexOf(closing))
  return { openTabs, nextActive: openTabs[Math.min(closedIndex, openTabs.length - 1)] ?? null }
}
