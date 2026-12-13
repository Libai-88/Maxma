/**
 * stores/extensionUi.ts — 扩展对话框队列（EXT-UI-001）。
 *
 * pi 扩展通过 `ctx.ui.select/confirm/input/editor` 请求用户交互。kernel 把它转成
 * `extension_ui_request` WS 帧，这里排队并交给 `ExtensionPromptDialog` 渲染；
 * 用户答复后由调用方发 `extension_ui_response`。
 *
 * ## 为什么单独一个 store，不塞进 chat channel
 *
 * 扩展对话框是**全局模态**：它不属于某一轮对话，也不该被回合切换清掉。
 * 审批卡（ask_user）挂在具体工具调用上，语义是"这次调用能不能跑"；
 * 扩展对话框语义是"这个扩展想问你一件事"。两者生命周期不同，混放会互相干扰。
 *
 * ## 为什么是队列
 *
 * pi 允许扩展嵌套/并发请求（`ExtensionRunner.withUIPrompt` 会合并外层区间）。
 * 一次只显示一个，答复后自动出下一个。
 */

import { create } from 'zustand'

import type { ExtensionUiRequestEvent } from '@/types'

export type ExtensionUiRequest = ExtensionUiRequestEvent['payload']

/** 前端回给后端的应答体（与 kernel `ExtensionUiReply` 同形）。 */
export interface ExtensionUiReply {
  value?: string
  confirmed?: boolean
  cancelled?: boolean
}

/** 扩展状态栏/挂件（pi RPC 的 setStatus / setWidget）。 */
export interface ExtensionUiWidget {
  lines: string[]
  placement: 'aboveEditor' | 'belowEditor'
}

interface SessionUiState {
  statuses: Record<string, string>
  widgets: Record<string, ExtensionUiWidget>
  /** set_editor_text 的待消费文本；输入框挂载/切换会话后取走。 */
  editorText: string | null
}

interface ExtensionUiState {
  /** 待处理的对话框（FIFO）。队首即当前展示的那条。 */
  queue: ExtensionUiRequest[]
  /** 会话级 fire-and-forget UI 状态（状态栏、挂件、编辑器预填）。 */
  uiBySession: Record<string, SessionUiState>
  /** 收到一条扩展请求。notify 不入队，直接弹 toast。 */
  push: (req: ExtensionUiRequest) => void
  /** 弹出队首并返回（用户答复后调用）。 */
  shift: () => ExtensionUiRequest | null
  /** 清空（会话切换/断线时）。 */
  clear: () => void
  /** setStatus(key, text)；text 为空时删除该状态项。 */
  setStatus: (sessionId: string, key: string, text: string | undefined) => void
  /** setWidget(key, lines, placement)；lines 为空时删除该挂件。 */
  setWidget: (
    sessionId: string,
    key: string,
    lines: string[] | undefined,
    placement: 'aboveEditor' | 'belowEditor',
  ) => void
  /** set_editor_text：暂存，等输入框消费。 */
  setEditorText: (sessionId: string, text: string) => void
  /** 取走待消费的编辑器文本（取后清空，避免重复覆盖用户输入）。 */
  consumeEditorText: (sessionId: string) => string | null
  /** 会话删除时回收其 UI 状态。 */
  clearSession: (sessionId: string) => void
}

function emptySessionUi(): SessionUiState {
  return { statuses: {}, widgets: {}, editorText: null }
}

export const useExtensionUiStore = create<ExtensionUiState>((set, get) => ({
  queue: [],
  uiBySession: {},

  push: (req) => {
    set((s) => ({ queue: [...s.queue, req] }))
  },

  shift: () => {
    const [head, ...rest] = get().queue
    set({ queue: rest })
    return head ?? null
  },

  clear: () => set({ queue: [] }),

  setStatus: (sessionId, key, text) => {
    set((s) => {
      const current = s.uiBySession[sessionId] ?? emptySessionUi()
      const statuses = { ...current.statuses }
      if (text === undefined || text === '') delete statuses[key]
      else statuses[key] = text
      return {
        uiBySession: {
          ...s.uiBySession,
          [sessionId]: { ...current, statuses },
        },
      }
    })
  },

  setWidget: (sessionId, key, lines, placement) => {
    set((s) => {
      const current = s.uiBySession[sessionId] ?? emptySessionUi()
      const widgets = { ...current.widgets }
      if (!lines || lines.length === 0) delete widgets[key]
      else widgets[key] = { lines, placement }
      return {
        uiBySession: {
          ...s.uiBySession,
          [sessionId]: { ...current, widgets },
        },
      }
    })
  },

  setEditorText: (sessionId, text) => {
    set((s) => {
      const current = s.uiBySession[sessionId] ?? emptySessionUi()
      return {
        uiBySession: {
          ...s.uiBySession,
          [sessionId]: { ...current, editorText: text },
        },
      }
    })
  },

  consumeEditorText: (sessionId) => {
    const current = get().uiBySession[sessionId]
    if (current?.editorText === null || current?.editorText === undefined) return null
    const text = current.editorText
    set((s) => ({
      uiBySession: {
        ...s.uiBySession,
        [sessionId]: { ...current, editorText: null },
      },
    }))
    return text
  },

  clearSession: (sessionId) => {
    set((s) => {
      if (!s.uiBySession[sessionId]) return s
      const next = { ...s.uiBySession }
      delete next[sessionId]
      return { uiBySession: next }
    })
  },
}))
