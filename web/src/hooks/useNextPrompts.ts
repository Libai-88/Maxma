import { useEffect, useRef } from 'react'

import { filterNextPrompts } from '@/lib/nextPrompts'
import { api } from '@/api'
import { useSetting } from '@/hooks/useSetting'
import { useChatStore } from '@/stores/chat'

/**
 * NEXT-PROMPT-001：一轮答完（`taskReview` 出现）后，去要三条"用户下一句会说什么"。
 *
 * 为什么不在 `sessionEvents` 里做：事件归约是纯函数，往里塞网络请求会让它的
 * 单测变成集成测，而且断线重放时同一个 done 会重复触发请求。这里是 React 侧，
 * 用 `sessionId:turnId` 做幂等键，重渲染不会重复打。
 *
 * 为什么允许"要不到就算了"：这是锦上添花的功能，任何失败都只让 chips 不出现。
 * 8 秒还没回来就把骨架撤掉——挂着三条灰条比不显示更像坏了。
 */
export function useNextPrompts({
  sessionId,
  turnId,
  answer,
  question,
  provider,
  model,
  isStreaming,
}: {
  sessionId: string | null
  turnId: string | null
  answer: string
  question: string
  /** 前端当前选中的渠道/模型：后端重启后会话内的 model 可能还没恢复，靠它兜底解析。 */
  provider: string
  model: string
  isStreaming: boolean
}): void {
  const enabled = useSetting('nextPromptSuggestions', true)
  const keyRef = useRef<string | null>(null)

  useEffect(() => {
    if (!sessionId || !enabled || !turnId) return
    const key = `${sessionId}:${turnId}`
    if (keyRef.current === key) return
    keyRef.current = key

    const channel = () => useChatStore.getState().channels.get(sessionId)
    const ch = channel()
    if (!ch) return
    ch.nextPrompts = { turnId, items: [], loading: true }
    useChatStore.getState().bump()

    // 后端单次约 6s，解析不过会重试一次（预算 8s 内），所以前端放到 15s，
    // 只当"真卡住"时兜底撤掉骨架。
    const timer = setTimeout(() => {
      const cur = channel()
      if (cur?.nextPrompts?.turnId === turnId && cur.nextPrompts.loading) {
        cur.nextPrompts = null
        useChatStore.getState().bump()
      }
    }, 15000)

    void api
      .nextPrompts(sessionId, { question, answer, provider, model })
      .then((res) => {
        const cur = channel()
        // 中途换了轮次（用户又发了一条）就丢弃：建议只对刚答完的那一轮有效。
        if (!cur || cur.nextPrompts?.turnId !== turnId) return
        cur.nextPrompts = { turnId, items: filterNextPrompts(res.suggestions, answer, question), loading: false }
        useChatStore.getState().bump()
      })
      .catch(() => {
        const cur = channel()
        if (cur?.nextPrompts?.turnId === turnId) {
          cur.nextPrompts = null
          useChatStore.getState().bump()
        }
      })
      .finally(() => clearTimeout(timer))
  }, [sessionId, turnId, answer, question, provider, model, enabled])

  // 新一轮一开始，上一轮的建议就不该继续挂在输入框上方。
  useEffect(() => {
    if (!isStreaming || !sessionId) return
    const ch = useChatStore.getState().channels.get(sessionId)
    if (ch?.nextPrompts) {
      ch.nextPrompts = null
      useChatStore.getState().bump()
    }
  }, [isStreaming, sessionId])
}