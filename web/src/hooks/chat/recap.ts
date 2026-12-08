/**
 * hooks/chat/recap.ts — 对话闲置回顾（RECAP）。
 *
 * 从 `hooks/useChat.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * 后端在会话闲置若干秒后生成一段进展回顾，前端把它插成一条 system 事件。
 * 调度与去重都在这里；唯一的外部依赖是「把结果持久化」——由 `useChat.ts`
 * 注入，避免本模块反向 import 持久化层（那会形成环）。
 */

import { api } from '@/api'
import { useChatStore } from '@/stores/chat'
const RECAP_CONFIG_TTL_MS = 60_000
let recapConfigCache: { enabled: boolean; idleSeconds: number } | null = null
let recapConfigAt = 0
let recapConfigPromise: Promise<{ enabled: boolean; idleSeconds: number }> | null = null

async function getRecapConfig(): Promise<{ enabled: boolean; idleSeconds: number }> {
  const now = Date.now()
  if (recapConfigCache && now - recapConfigAt < RECAP_CONFIG_TTL_MS) return recapConfigCache
  if (recapConfigPromise) return recapConfigPromise
  recapConfigPromise = api.getSettings(['recap.enabled', 'recap.idleSeconds'])
    .then((data) => {
      const idleRaw = Number(data?.['recap.idleSeconds'])
      recapConfigCache = {
        enabled: data?.['recap.enabled'] !== false,
        idleSeconds: Number.isFinite(idleRaw) && idleRaw >= 60 ? Math.min(idleRaw, 600) : 240,
      }
      recapConfigAt = Date.now()
      return recapConfigCache
    })
    .catch(() => ({ enabled: false, idleSeconds: 240 }))
    .finally(() => { recapConfigPromise = null })
  return recapConfigPromise
}

const recapTimers = new Map<string, ReturnType<typeof setTimeout>>()

/** 用户活动 → 重置该会话的回顾计时（发送/审批/取消时调用）。 */
export function recapTouch(sid: string): void {
  const timer = recapTimers.get(sid)
  if (timer) {
    clearTimeout(timer)
    recapTimers.delete(sid)
  }
}

/**
 * 轮次完成 → 按配置调度一次闲置回顾。
 *
 * `persist` 由调用方注入：回顾结果落在当前通道的 turns 里，需要走那条
 * 800ms 防抖的持久化路径；本模块不认识它。
 */
export function recapSchedule(sid: string, persist: (sid: string) => void): void {
  void getRecapConfig().then((cfg) => {
    if (!cfg.enabled) return
    recapTouch(sid)
    const timer = setTimeout(() => {
      recapTimers.delete(sid)
      void runRecap(sid, persist)
    }, cfg.idleSeconds * 1000)
    recapTimers.set(sid, timer)
  })
}

async function runRecap(sid: string, persist: (sid: string) => void): Promise<void> {
  const ch = useChatStore.getState().channels.get(sid)
  if (!ch || !ch.initialized || !ch.connected) return
  // 流式/审批等待/进行中轮次不打扰
  if (ch.isStreaming || ch.isAwaitingUser || ch.currentTurn) return
  // 无任何对话内容时不回顾
  if (ch.turns.length === 0) return
  try {
    const res = await api.recapSession(sid)
    const answer = (res?.answer ?? '').trim()
    if (!answer) return
    const content = `📋 对话回顾：${answer}`
    const target = useChatStore.getState().channels.get(sid)
    if (!target) return
    if (target.currentTurn) {
      target.currentTurn.events.push({ kind: 'system', detail: 'recap', content, timestamp: Date.now() })
    } else {
      target.turns.push({
        id: `recap-${sid}-${Date.now()}`,
        userMessage: '',
        refs: [],
        events: [{ kind: 'system', detail: 'recap', content, timestamp: Date.now() }],
        memoryEvents: [],
        finalAnswer: null,
      })
      if (!target._privateAtSend) persist(sid)
    }
  } catch {
    /* 回顾失败静默（网络/模型临时不可用不打扰用户） */
  }
}
