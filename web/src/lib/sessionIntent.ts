/**
 * 「想开一个新会话」这件事，现在有四个入口：标签栏「+ 新会话」、会话抽屉的「新建」、
 * 命令面板的「新建会话」、以及全局快捷键 Ctrl/Cmd+N。
 *
 * 四处各写一遍判断的后果已经出现过一次：标签栏、抽屉、命令面板都学会了「当前本来就
 * 空着就别再开」，唯独 Ctrl+N 还在无条件 createSession——连按两次就多出两个同名的
 * 「新会话」标签。判断只该有一份，所以收进这里。
 *
 * planNewSession 是纯决策：给什么状态就做什么决定，测试不必碰真实 store。
 * startNewSession 只负责把 store 里的现状喂进去——组件和快捷键都调它。
 */

import { useChatStore } from '@/stores/chat'
import { useSessionStore } from '@/stores/session'
import { focusComposer, isEmptySession } from '@/lib/newSession'
import { showToast } from '@/lib/toast'

/** 复用空会话时那句话；四个入口共用，改文案只改这里。 */
export const EMPTY_SESSION_HINT = '当前会话还没开始，直接写就好'

export type NewSessionOutcome = 'created' | 'reused'

export interface NewSessionDeps {
  /** 当前会话（拿不到就是没选中任何会话） */
  current: { message_count?: number } | null | undefined
  /** 当前会话是否正在生成回复 */
  streaming: boolean
  create: () => Promise<unknown>
  notify: (message: string) => void
  focus: () => void
}

export async function planNewSession(deps: NewSessionDeps): Promise<NewSessionOutcome> {
  if (isEmptySession(deps.current, deps.streaming)) {
    deps.notify(EMPTY_SESSION_HINT)
    deps.focus()
    return 'reused'
  }
  await deps.create()
  return 'created'
}

/** 当前这一块是不是一块干净的空白（空会话且没在生成）。 */
export function isCurrentSessionEmpty(): boolean {
  const { sessionId, sessions } = useSessionStore.getState()
  const current = sessions.find((session) => session.session_id === sessionId)
  const streaming = Boolean(sessionId && useChatStore.getState().channels.get(sessionId)?.isStreaming)
  return isEmptySession(current, streaming)
}

/**
 * 四个入口都调这一个：该复用就复用（附一句解释 + 光标回输入框），否则真的新建。
 * 返回 'reused' / 'created'，调用方据此决定要不要补一次导航。
 */
export function startNewSession(): Promise<NewSessionOutcome> {
  const { sessionId, sessions, createSession } = useSessionStore.getState()
  const current = sessions.find((session) => session.session_id === sessionId)
  const streaming = Boolean(sessionId && useChatStore.getState().channels.get(sessionId)?.isStreaming)
  return planNewSession({
    current,
    streaming,
    create: createSession,
    notify: (message) => showToast(message),
    focus: focusComposer,
  })
}
