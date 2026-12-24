/**
 * hooks/chat/chatHistory.ts — 历史消息的加载与重建（从 useChat.ts 搬出，R13 D4）。
 *
 * 三条路径共用同一套「后端 → ChatTurn[]」转换：
 *   - loadHistoryFromBackend：本地无缓存时的初始回填
 *   - reloadTurnsFromBackend：会话树导航后强制重建（不做一致性比较）
 *   - loadEarlierHistory：向前补齐整段历史（游标翻到根再一次性重建）
 * 行为与拆分前逐字一致；只把 useChat 的实例状态（sidRef / 通道 / touch）注入。
 */

import type { MutableRefObject } from 'react'

import type { ChatTurn } from '@/types'
import { api } from '@/api'
import { createLogger } from '@/utils/logger'
import { backendMessagesToTurns } from '@/hooks/chatTurns'
import {
  hydrateTurnStickers,
  saveTurnsToStorage,
  touch as touchStore,
  turnsCache,
  type SessionChannel,
} from './turnStore'

const log = createLogger('chat')

export interface ChatRuntime {
  sidRef: MutableRefObject<string>
  activeChannel: { value: SessionChannel }
  touch: () => void
}

export function createChatHistory(rt: ChatRuntime) {
  const { sidRef, activeChannel } = rt
  const touch = rt.touch ?? touchStore

  // 从后端加载历史消息并转换为 ChatTurn[]（localStorage 无缓存时的回退方案）
  // const 会话从 YAML 文件读取，普通会话从 checkpointer 读取
  async function loadHistoryFromBackend(sid: string, ch: SessionChannel) {
    // 防御：空 sessionId 或占位符 sessionId 不加载
    if (!sid || sid === '__pending__') {
      log.debug(`跳过空/占位 sessionId: "${sid}"`)
      return
    }
    try {
      const res = await api.getMessages(sid, 500)
      const hasMore = res.has_more === true
        || (typeof res.total === 'number' && res.total > res.messages.length)
      ch.historyHasMore = hasMore
      ch.historyBefore = typeof res.start_index === 'number'
        ? res.start_index
        : (hasMore ? Math.max(0, (res.total ?? 0) - res.messages.length) : null)
      if (!res.messages || res.messages.length === 0) {
        log.debug(`会话 ${sid} 后端无历史消息`)
        return
      }
      const turns = backendMessagesToTurns(sid, res.messages, res.start_index ?? 0)
      // await 期间若 WS 实时流已写入轮次，跳过历史追加避免重复（交给实时状态机/校准处理）。
      if (turns.length > 0 && ch.turns.length === 0) {
        log.debug(`从后端加载会话 ${sid}: ${turns.length} 条 turn`)
        ch.turns.push(...turns)
        turnsCache.set(sid, turns)
        saveTurnsToStorage(sid, turns)
        void hydrateTurnStickers(sid, turns)
      }
    } catch (e) {
      log.warn(`加载会话 ${sid} 历史失败:`, e)
    }
  }

  /**
   * CACHE-RECONCILE-001：本地 turns 缓存与后端真相校准（实现见模块级
   * reconcileTurnsWithBackend——模块级 connectSession 的 onopen 也要调用）。
   */

  /**
   * TREE-002：树内导航后**强制**从后端重建 turns。
   *
   * 与 reconcileTurnsWithBackend 的区别：那条是"空闲时校准"，有
   * `turns.length === 0` 与"内容一致就跳过"两道守卫——切到另一条分支后
   * 轮次数可能恰好相同（都是 N 轮），于是它判定"无需校准"，界面还停在旧分支。
   * 这里不做一致性比较，直接以后端为准重建。
   */
  async function reloadTurnsFromBackend(): Promise<void> {
    const sid = sidRef.current
    if (!sid || sid === '__pending__') return
    const ch = activeChannel.value
    if (!ch) return
    try {
      const res = await api.getMessages(sid, 500)
      const rebuilt = res.messages && res.messages.length > 0
        ? backendMessagesToTurns(sid, res.messages, res.start_index ?? 0)
        : []
      ch.turns.length = 0
      ch.turns.push(...rebuilt)
      ch.currentTurn = null
      const hasMore = res.has_more === true
        || (typeof res.total === 'number' && res.total > res.messages.length)
      ch.historyHasMore = hasMore
      ch.historyBefore = typeof res.start_index === 'number'
        ? res.start_index
        : (hasMore ? Math.max(0, (res.total ?? 0) - res.messages.length) : null)
      turnsCache.set(sid, rebuilt)
      saveTurnsToStorage(sid, rebuilt)
      if (rebuilt.length > 0) void hydrateTurnStickers(sid, rebuilt)
      touch()
    } catch (e) {
      log.warn('树内导航后重载消息失败:', e)
    }
  }

  /**
   * HISTORY-CURSOR-001：把当前尾部窗口之前的历史一次性补齐。
   *
   * 不采用“每点一次取一页、直接 prepend”的做法：本地 turns 缓存可能来自旧版本，
   * 其 `history-<sid>-<i>` id 是按窗口内下标生成的，直接 prepend 会产生重复轮次。
   * 这里从游标一路翻到 0，按**完整消息数组**重建一次，ID 与顺序都稳定；代价只在
   * 用户明确点“加载更早”时发生，不影响正常打开会话。
   */
  async function loadEarlierHistory(): Promise<void> {
    const sid = sidRef.current
    if (!sid || sid === '__pending__') return
    const ch = activeChannel.value
    if (!ch || ch.historyLoading || !ch.historyHasMore) return
    if (ch.isStreaming || ch.isAwaitingUser || ch.currentTurn) return
    if (ch.historyBefore !== null && ch.historyBefore <= 0) {
      ch.historyHasMore = false
      touch()
      return
    }
    ch.historyLoading = true
    touch()
    try {
      // 先重新取一次尾部窗口：`historyBefore` 只是尾部窗口的起点，不能代表
      // 当前已经加载的尾部消息本身。重建完整历史必须从“尾部一页 + 更早各页”拼起。
      const first = await api.getMessages(sid, 500)
      if (first.messages.length === 0) {
        ch.historyHasMore = false
        return
      }
      let all = first.messages
      let before = typeof first.start_index === 'number'
        ? first.start_index
        : Math.max(0, (first.total ?? all.length) - all.length)
      let hasMore = first.has_more === true || before > 0
      let pages = 1
      // 安全上限：20 万条消息。正常会话远达不到；避免异常游标造成死循环。
      while (hasMore && before > 0 && pages < 400) {
        const page = await api.getMessages(sid, 500, before)
        if (page.messages.length === 0) {
          before = 0
          hasMore = false
          break
        }
        all = [...page.messages, ...all]
        before = typeof page.start_index === 'number'
          ? page.start_index
          : Math.max(0, before - page.messages.length)
        hasMore = page.has_more === true || before > 0
        pages += 1
      }
      if (before > 0) {
        // 没有翻到根：不要用部分历史覆盖已有缓存，保留按钮让用户重试。
        log.warn(`会话 ${sid} 历史未补齐（仍有 ${before} 条更早消息）`)
        ch.historyHasMore = true
        return
      }
      const rebuilt: ChatTurn[] = backendMessagesToTurns(sid, all)
      ch.turns.splice(0, ch.turns.length, ...rebuilt)
      ch.historyHasMore = false
      ch.historyBefore = null
      turnsCache.set(sid, rebuilt)
      saveTurnsToStorage(sid, rebuilt)
      if (rebuilt.length > 0) void hydrateTurnStickers(sid, rebuilt)
      touch()
    } catch (e) {
      log.warn(`会话 ${sid} 加载更早历史失败:`, e)
    } finally {
      ch.historyLoading = false
      touch()
    }
  }

  return { loadHistoryFromBackend, reloadTurnsFromBackend, loadEarlierHistory }
}
