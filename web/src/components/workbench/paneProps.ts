/**
 * Workbench Pane 的统一入参。
 *
 * 每个 Pane 只依赖这份上下文，不直接认识 ChatView 或 WorkbenchHost；
 * 新增 Pane 不需要改宿主，只要在 panes.ts 注册并实现组件。
 */

import { createContext } from 'react'
import type { ChatTurn } from '@/types'
import type { GoalChannelState } from '@/stores/chat'
import type { CanvasCard, WorkbenchTab } from '@/types/workbench'

export interface WorkbenchDecisionPayload {
  action: string
  data?: unknown
}

export interface ArtifactActionPayload {
  artifactId: string
  actionId: string
  token: string
}

export interface WorkbenchPaneProps {
  /** 工作台是否可见；浏览器原生 view 用它决定 hide。 */
  isOpen: boolean
  /** 当前激活的 tab；仅浏览器这类原生层组件需要。 */
  activeTab: WorkbenchTab
  /** 当前 Pane 是否可见；由宿主统一计算，避免每个 Pane 重复判断 tab。 */
  visible: boolean
  /** 命令面板等浮层打开时，原生 view 必须让开。 */
  overlayOpen: boolean
  sessionId?: string
  allTurns: ChatTurn[]
  taskTrackerData: Record<string, unknown> | null
  goalState: GoalChannelState | null
  cards: CanvasCard[]
  onArtifactAction: (payload: ArtifactActionPayload) => void
  onRemoveCard: (id: string) => void
  /** 会话级决策动作（user_response / approve_and_auto / plan_respond）。 */
  onDecisionAction?: (payload: WorkbenchDecisionPayload) => boolean | void
}

const EMPTY_TURNS: ChatTurn[] = []

/**
 * 只有这两个 Pane 消费随 token 变化的聊天数据；其余 Pane 通过 context 隔离，
 * 流式输出时不会收到新的 allTurns 引用而整棵重渲染。
 */
export const TURN_STREAM_PANES: ReadonlySet<WorkbenchTab> = new Set<WorkbenchTab>(['reasoning', 'tasks'])

export function paneConsumesTurnStream(tab: WorkbenchTab): boolean {
  return TURN_STREAM_PANES.has(tab)
}

export interface WorkbenchLiveData {
  allTurns: ChatTurn[]
  taskTrackerData: Record<string, unknown> | null
  goalState: GoalChannelState | null
}

export const DEFAULT_LIVE_DATA: WorkbenchLiveData = {
  allTurns: EMPTY_TURNS,
  taskTrackerData: null,
  goalState: null,
}

export const WorkbenchLiveDataContext = createContext<WorkbenchLiveData>(DEFAULT_LIVE_DATA)

export type FileReadingMode = 'focus' | 'compare'

/** 展开同一个文件面板，不重新挂载编辑器或文档。 */
export const FileReadingLayoutContext = createContext<{
  canCompare: boolean
  setReading: (mode: FileReadingMode | null) => void
  prepareReadingTransition: () => void
  revealChat: () => void
} | null>(null)

export type WorkbenchBasePaneProps = Omit<
  WorkbenchPaneProps,
  'activeTab' | 'visible' | 'overlayOpen' | 'allTurns' | 'taskTrackerData' | 'goalState'
>

/** 为指定 Pane 生成 props：非消费方固定 activeTab/allTurns 等引用，避免宿主重绘时被连带重绘。 */
export function selectPanePropsForTab(
  base: WorkbenchBasePaneProps,
  tab: WorkbenchTab,
  options: { active: boolean; browserActiveTab?: WorkbenchTab; browserOverlayOpen?: boolean },
  live?: WorkbenchLiveData,
): WorkbenchPaneProps {
  const contextData = paneConsumesTurnStream(tab) && live ? live : DEFAULT_LIVE_DATA
  return {
    ...base,
    activeTab: tab === 'browser' ? (options.browserActiveTab ?? tab) : tab,
    visible: options.active,
    overlayOpen: tab === 'browser' ? Boolean(options.browserOverlayOpen) : false,
    allTurns: contextData.allTurns,
    taskTrackerData: contextData.taskTrackerData,
    goalState: contextData.goalState,
  }
}
