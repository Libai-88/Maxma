/**
 * hooks/chat/turnStore.ts — 轮次缓存的持久化与后端校准（TURN-STORE）。
 *
 * 从 `hooks/useChat.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * ## 为什么状态和操作它的函数必须在同一个文件
 *
 * `turnsCache` / `_persistTimers` 是模块级单例。如果拆成「状态模块 + 操作模块」，
 * 任何一次 import 写错都会造出第二份缓存——线上表现为「切会话后历史丢失」，
 * 而且类型系统看不见。所以这里只导出函数，不导出变量。
 *
 * ## 持久化策略
 *
 * - 写：800ms 尾随防抖（`persistTurns`），关键边界同步落盘（`flushPersistTurns`）
 * - 读：模块加载时从 localStorage 恢复全部会话（`turnsCache`）
 * - 上限：单会话最近 500 轮（与后端 `get_messages` limit 一致）
 * - 配额：超限时按插入顺序清掉一半其它会话的缓存后重试一次
 * - 跨窗口：监听 `storage` 事件同步另一窗口的写入
 */

import type { ChatTurn } from '@/types'
import { TURNS_KEY_PREFIX, useChatStore } from '@/stores/chat'
import { useSessionStore } from '@/stores/session'
import { safeGetItem, safeKeys, safeRemoveItem, safeSetItem } from '@/lib/storage'
import { chatSessionAliveCache } from '@/hooks/sessionAliveCache'
import { api } from '@/api'
import { mapLimit, backendMessagesToTurns, migrateLegacyTurn } from '@/hooks/chatTurns'
import { replaceStickerDirectives } from '@/utils/stickerUtils'
import { createLogger } from '@/utils/logger'

const log = createLogger('chat')

/**
 * 会话轮次缓存：首次 get 时才解析该会话的 localStorage 数据。
 * 旧实现在模块加载期同步解析全部会话（20×500 轮实测约 16ms 阻塞首屏），
 * 而首屏通常只需要当前会话；按需加载后其余会话在点击/恢复时才解析。
 */
class TurnsCache {
  private parsed = new Map<string, ChatTurn[]>()
  private missing = new Set<string>()

  get(sid: string): ChatTurn[] | undefined {
    const cached = this.parsed.get(sid)
    if (cached) return cached
    if (this.missing.has(sid)) return undefined
    let raw: string | null
    try {
      raw = safeGetItem(TURNS_KEY_PREFIX + sid)
    } catch {
      // COMPAT-STORAGE-001：隐私模式/禁用存储时降级为空缓存，不白屏。
      this.missing.add(sid)
      return undefined
    }
    if (!raw) {
      this.missing.add(sid)
      return undefined
    }
    try {
      const data = JSON.parse(raw)
      if (!Array.isArray(data)) {
        this.missing.add(sid)
        return undefined
      }
      const turns = data.map(migrateLegacyTurn)
      this.parsed.set(sid, turns)
      return turns
    } catch (e) {
      log.error(`解析 localStorage 会话 ${sid} 失败:`, e)
      this.missing.add(sid)
      return undefined
    }
  }

  set(sid: string, turns: ChatTurn[]): void {
    this.parsed.set(sid, turns)
    this.missing.delete(sid)
  }

  delete(sid: string): void {
    this.parsed.delete(sid)
    this.missing.delete(sid)
  }

  has(sid: string): boolean {
    return this.parsed.has(sid) || this.missing.has(sid)
  }
}

/** PERF-PERSIST-CAP-001：localStorage 持久化轮次上限（与后端 get_messages
 *  limit=500 一致，刷新后校准不会截出不一致的历史） */
const MAX_PERSISTED_TURNS = 500

export function saveTurnsToStorage(sid: string, data: ChatTurn[]) {
  const key = TURNS_KEY_PREFIX + sid
  // PERF-PERSIST-CAP-001：localStorage 只保留最近 500 轮——长会话无限增长
  // 会让每次全量 JSON.stringify 越来越大（每轮 800ms 防抖全量序列化，
  // 累计 O(n²)）。后端 get_messages 上限同样是 500 条，刷新后校准一致。
  const toPersist = data.length > MAX_PERSISTED_TURNS ? data.slice(-MAX_PERSISTED_TURNS) : data
  const tryWrite = () => {
    const serialized = JSON.stringify(toPersist)
    // UTF-16 码元 ×2 近似字节：只用于日志与配额判断，省掉每次持久化分配一份 Blob。
    const size = serialized.length * 2
    if (!safeSetItem(key, serialized)) {
      // COMPAT-STORAGE-001：存储不可用（SecurityError）与配额超限统一走
      // 下面的清理/降级路径
      throw new DOMException('storage unavailable', 'QuotaExceededError')
    }
    return size
  }
  try {
    const size = tryWrite()
    log.debug(`保存会话 ${sid} 到 localStorage: ${data.length} 条 turn, 约 ${(size / 1024).toFixed(1)} KB, key=${key}`)
  } catch (e) {
    // 修复：配额超限后无清理 → 后续所有保存全部静默失败，用户无感知地丢失持久化。
    // 策略：删除其他会话中最早（按 localStorage 键的写入顺序近似）的缓存，腾出空间后重试一次。
    if (e instanceof DOMException && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED')) {
      log.warn(`localStorage 配额超限，尝试清理其他会话缓存后重试 (key=${key})`)
      // B-014: collect every other session's turns cache key. Eviction is
      // FIFO by localStorage insertion order (the iteration order returned by
      // localStorage.key(i) reflects insertion order in modern browsers), NOT
      // LRU — we do not track access timestamps. The first half of the
      // oldest-inserted keys is dropped to make room for the current write.
      const otherKeys = safeKeys().filter(k => k.startsWith(TURNS_KEY_PREFIX) && k !== key)
      // 删除一半最旧的缓存（最多保留一半），按键在 localStorage 中的顺序（近似 FIFO）
      const toEvict = otherKeys.slice(0, Math.max(1, Math.ceil(otherKeys.length / 2)))
      for (const k of toEvict) {
        safeRemoveItem(k)
        const evictedSid = k.slice(TURNS_KEY_PREFIX.length)
        turnsCache.delete(evictedSid)
        log.warn(`配额压力下清理会话 ${evictedSid} 的缓存`)
      }
      // 重试一次
      try {
        const size = tryWrite()
        log.debug(`清理后重试成功: 会话 ${sid}, ${data.length} 条 turn, 约 ${(size / 1024).toFixed(1)} KB`)
      } catch (e2) {
        log.error(`清理后仍无法保存会话 ${sid} (key=${key}):`, e2)
        // 最后手段：移除当前会话自己的缓存键，避免留下部分写入的脏数据
        safeRemoveItem(key)
      }
    } else {
      log.error(`保存会话 ${sid} 到 localStorage 失败 (key=${key}):`, e)
      let total = 0
      for (const k of safeKeys()) {
        total += k.length + (safeGetItem(k) || '').length
      }
      log.warn(`localStorage 当前总估算用量: ${(total * 2 / 1024).toFixed(1)} KB`)
    }
  }
}

export function disconnectSession(sid: string) {
  touch()
  // 统一走 store 的 disconnectChannel（DELETE-SESSION-001：删除流程与
  // 会话逐出共用同一清理逻辑，避免双实现漂移）
  useChatStore.getState().disconnectChannel(sid)
  chatSessionAliveCache.remove(sid)
}

// Lazy store accessors —— zustand 的 getState() 只能在运行时访问（模块加载期尚无 store 实例）
export function getChatStore() { return useChatStore.getState() }

/**
 * React 重渲染桥。通道对象可变（等价旧 Vue 响应式的对象突变），
 * 因此每次同步逻辑结束（含提前 return）排一次 bump 版本号。
 * 浏览器里按帧合并（流式 token 可到几十次/秒），测试环境仍走微任务保持原时序。
 */
let touchScheduled = false

export function touch() {
  if (touchScheduled) return
  touchScheduled = true
  const flush = () => {
    touchScheduled = false
    getChatStore().bump()
  }
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(flush)
  } else {
    queueMicrotask(flush)
  }
}
export function getSessionStore() { return useSessionStore.getState() }

export const refreshSessions = () => getSessionStore().refreshSessions().catch(() => {/* 保留现有列表，静默失败 */})
// 模块级缓存：首次读取某个会话时才解析它的 localStorage 数据。
export const turnsCache = new TurnsCache()

// MULTI-WINDOW-002：跨窗口 turns 缓存同步。storage 事件由"其他窗口"的
// 持久化触发（本窗口写入不触发自身事件）——窗口 A 产生新轮次后，窗口 B
// 的缓存与当前聊天视图即时更新，不再各自持有全量覆盖写、互相抹掉对方
// 的数据（刷新后另一窗口的新消息丢失）。
// 空闲守卫：流式/审批等待/进行中轮次不重建（避免打断当前窗口的工作），
// 仅更新缓存，下次切换/刷新生效。
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (!event.key || !event.key.startsWith(TURNS_KEY_PREFIX)) return
    const sid = event.key.slice(TURNS_KEY_PREFIX.length)
    if (!event.newValue) {
      // PERF-CACHE-LEAK-001：另一窗口删除了该会话的缓存 → 本窗口同步
      // 释放内存缓存（此前残留导致删除的会话 turns 永不回收）
      turnsCache.delete(sid)
      const ch = getChatStore().channels.get(sid)
      if (ch && ch.initialized && !ch.isStreaming && !ch.isAwaitingUser && !ch.currentTurn) {
        ch.turns.length = 0
      }
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(event.newValue)
    } catch {
      return
    }
    if (!Array.isArray(parsed)) return
    turnsCache.set(sid, parsed as ChatTurn[])
    const ch = getChatStore().channels.get(sid)
    if (ch && ch.initialized && !ch.isStreaming && !ch.isAwaitingUser && !ch.currentTurn) {
      ch.turns.splice(0, ch.turns.length, ...(parsed as ChatTurn[]))
    }
  })

  // PERF-CACHE-LEAK-001：本窗口删除会话后，session store 派发此事件
  // 释放 turnsCache 内存（直接 import 会与 stores/session 循环依赖）
  window.addEventListener('maxma:turnscache-invalidate', ((e: CustomEvent<{ sid: string }>) => {
    if (e.detail?.sid) {
      turnsCache.delete(e.detail.sid)
    }
  }) as EventListener)
}

/** 清空会话时失效内存 turnsCache，防止切回会话后已清空的消息复活 */
export function invalidateTurnsCache(sid: string) {
  turnsCache.delete(sid)
}

// ── SessionChannel 定义 ────────────────────────────────────

// SessionChannel 定义在 stores/chat.ts，由 @/stores/chat 导出
export type SessionChannel = import('@/stores/chat').SessionChannel

export function getOrCreateChannel(sid: string): SessionChannel {
  return getChatStore().getOrCreateChannel(sid) as SessionChannel
}

// ── CHAT-UX-012：失败轮次绑定 ──────────────────────────────
// 轮次以失败（error/超时/连接中断）终结落库时，记录其在 turns 中的索引；
// handleRetryLast 优先重试该轮的用户消息，避免失败后又发新消息时重试错位
// 到最新一轮。done（成功完成）到达时清除。字段挂在 channel 状态上（与
// error 同处），以交叉类型扩展，不改 stores/chat.ts 的 SessionChannel 定义。
export type ChannelWithFailedTurn = SessionChannel & { failedTurnIndex?: number | null }

/** 失败轮次落库 → 记录失败轮索引（该轮刚被推入 turns 末尾）。 */
export function markFailedTurn(ch: SessionChannel): void {
  ;(ch as ChannelWithFailedTurn).failedTurnIndex = ch.turns.length - 1
}
// 轮次成功完成时在 done 分支内联清除 failedTurnIndex（单调用点，不设辅助函数）。

/** 持久化防抖（PERF-002）：流式期间 done/memory/工具事件高频触发 persistTurns，
 *  每次全量 JSON.stringify 到 localStorage 是 O(n) 主线程序列化，长会话下
 *  累计 O(n²) 卡顿。改为 800ms 尾随防抖；关键边界（切会话/断开）用
 *  flushPersistTurns 同步落盘，防止退出/切换时丢失最新数据。 */
const PERSIST_DEBOUNCE_MS = 800
const _persistTimers = new Map<string, ReturnType<typeof setTimeout>>()

export function persistTurns(sid: string) {
  const ch = getChatStore().channels.get(sid)
  if (!ch) {
    log.warn(`跳过保存 sid="${sid}": 通道不存在`)
    return
  }
  const snapshot = [...ch.turns]
  log.debug(`持久化会话 ${sid}: ${snapshot.length} 条 turn (防抖 ${PERSIST_DEBOUNCE_MS}ms)`)
  turnsCache.set(sid, snapshot)
  const existing = _persistTimers.get(sid)
  if (existing) clearTimeout(existing)
  _persistTimers.set(sid, setTimeout(() => {
    _persistTimers.delete(sid)
    saveTurnsToStorage(sid, snapshot)
  }, PERSIST_DEBOUNCE_MS))
}

/** 同步落盘：取消挂起的防抖定时器并立即写入（切会话/WS 断开/组件卸载前调用）。 */
export function flushPersistTurns(sid: string) {
  const timer = _persistTimers.get(sid)
  if (timer) {
    clearTimeout(timer)
    _persistTimers.delete(sid)
  }
  const ch = getChatStore().channels.get(sid)
  if (!ch) return
  const snapshot = [...ch.turns]
  turnsCache.set(sid, snapshot)
  saveTurnsToStorage(sid, snapshot)
}

/**
 * 页面离开（刷新/关闭窗口）兜底落盘（PAGE-LEAVE-001）。
 * 刷新时 Chromium 不保证触发 WS onclose，进行中的 currentTurn（流式/等待审批）
 * 只存在于内存 → 该轮消息与部分回复从 UI 永久丢失且无法从后端回显。
 * pagehide 在刷新/关闭前同步触发，localStorage 为同步 API 可安全写入。
 * 与 onclose/onopen 的中断轮次清理互斥：此处已复位 currentTurn/isStreaming，
 * 后续 onclose 的 `isStreaming && currentTurn` 守卫不会双推。
 */
export function flushAllTurnsOnPageLeave(): void {
  const store = getChatStore()
  for (const [sid, ch] of store.channels) {
    if (!ch.initialized) continue
    if (ch.isStreaming && ch.currentTurn) {
      const interrupted = ch.currentTurn
      if (!interrupted.finalAnswer) {
        interrupted.finalAnswer = '（连接中断，回复未完成）'
      }
      ch.turns.push(interrupted)
      ch.currentTurn = null
      ch.isStreaming = false
      ch.streamPhase = ch.error ? 'error' : 'idle'
      ch.streamStartedAt = null
      ch.isAwaitingUser = false
      ch._awaitingToolName = null
      if (!ch.privateMode) {
        flushPersistTurns(sid)
      }
    } else if (ch.turns.length > 0) {
      flushPersistTurns(sid)
    }
  }
}

// STICKER-MULTI-001：多指令替换改由 stickerUtils.replaceStickerDirectives
// 统一处理（每个类别各自取贴纸、全部原位替换）。此前的 STICKER_DIRECTIVE_RE
// 无 /g 标志，只替换第一条指令，其余被剥除；带 g 的正则又会在 .test() 间
// 共享 lastIndex（REGEX-STATE-001）。局部新建正则避免两难。

/**
 * RECONCILE-KEEP-001：校准前把本地独有的系统留痕搬到后端轮上。
 *
 * pi 的 transcript 只有 user/assistant 文本，`model_fallback`（换过渠道）和
 * `turn_error`（为什么失败）只存在于本地。此前校准直接 `splice` 覆盖，刷新一次
 * 这些留痕就没了——实测表现正是"R14 降级卡刷新后消失"。这里按相同
 * userMessage+finalAnswer 对齐，只搬这两类系统事件。
 */
const LOCAL_ONLY_DETAILS = new Set(['model_fallback', 'turn_error'])

/** 只取系统事件的签名（events 是联合类型，非系统事件没有 detail/content）。 */
function systemEventSignature(e: ChatTurn['events'][number]): string {
  const s = e as { kind: string; detail?: string; content?: string }
  return `${s.kind}:${s.detail ?? ''}:${s.content ?? ''}`
}

export function carryLocalSystemEvents(local: ChatTurn[], backend: ChatTurn[]): ChatTurn[] {
  if (local.length === 0) return backend
  const byKey = new Map<string, ChatTurn[]>()
  for (const t of local) {
    const q = byKey.get(t.userMessage) ?? []
    q.push(t)
    byKey.set(t.userMessage, q)
  }
  for (const b of backend) {
    // 只按 userMessage 顺序配对：后端轮的 finalAnswer 是历史占位文案
    //（"这一轮处理未生成文字回复…"），和本地"（发生错误，回复未完成）"不同，
    // 用 finalAnswer 一起做 key 会让整条留痕对不上。
    const src = byKey.get(b.userMessage)?.shift()
    if (!src?.events?.length) continue
    const carry = src.events.filter((e) => {
      const s = e as { kind: string; detail?: string }
      return s.kind === 'system' && LOCAL_ONLY_DETAILS.has(s.detail ?? '')
    })
    if (carry.length === 0) continue
    if (!b.events) b.events = []
    const seen = new Set(b.events.map(systemEventSignature))
    for (const e of carry) {
      const sig = systemEventSignature(e)
      if (!seen.has(sig)) {
        b.events.push(e)
        seen.add(sig)
      }
    }
  }
  return backend
}

async function hydrateTurnSticker(turn: ChatTurn): Promise<boolean> {
  if (!turn.finalAnswer) return false
  const withDirectives = await replaceStickerDirectives(turn.finalAnswer)
  if (withDirectives === turn.finalAnswer) return false
  turn.finalAnswer = withDirectives
  return true
}

export async function hydrateTurnStickers(sid: string, turns: ChatTurn[]): Promise<void> {
  // PERF-HYDRATE-001：长会话恢复时此前 Promise.all 一次性并发 N 个
  // 贴纸请求（100+ 轮 = 100+ 并发请求），限制为 4 并发。
  const changed = (await mapLimit(turns, 4, hydrateTurnSticker)).some(Boolean)
  if (changed) persistTurns(sid)
}

// BackendMessage / backendMessagesToTurns 已抽到 hooks/chatTurns.ts

/**
 * CACHE-RECONCILE-001：本地 turns 缓存与后端真相校准。
 *
 * 此前缓存命中后从不与后端比对（缓存即真相）：多窗口/另一设备发生
 * undo、消息清理时，刷新后仍显示旧缓存；"回复未完成"占位符也永久
 * 保留（后端其实已成功）。本函数在以下时机做一次校准：
 *   - WS 重连成功（onopen）
 *   - 缓存恢复后（watch sessionId 路径）
 * 规则：
 *   - 仅在后端返回 source="sidecar"（完整消息）时校准；SessionMap
 *     fallback 是截断/限轮历史，不能作为校准依据（会误删本地缓存）。
 *   - 仅在本会话空闲（无流式、无审批等待、无 currentTurn）时执行，
 *     绝不打断进行中的轮次。
 *   - 轮次数不同，或最后一轮内容不一致（如占位符 vs 真实回复）→
 *     以后端重建本地 turns 并落盘。
 */
const _reconcileInFlight = new Set<string>()
export async function reconcileTurnsWithBackend(sid: string, ch: SessionChannel) {
  if (!sid || sid === '__pending__') return
  if (_reconcileInFlight.has(sid)) return
  // 空闲守卫：流式/审批/进行中轮次不做校准（本地空轮次同样要与后端校准，否则他窗口/统一入口写入的消息不显示）
  if (ch.isStreaming || ch.isAwaitingUser || ch.currentTurn) return
  _reconcileInFlight.add(sid)
  try {
    const res = await api.getMessages(sid, 500)
    if (!res.messages || res.messages.length === 0 || res.source !== 'sidecar') {
      return
    }
    const backendTurns = backendMessagesToTurns(sid, res.messages, res.start_index ?? 0)
    if (backendTurns.length === 0) return

    // 空闲守卫复查（await 期间状态可能变化）
    if (ch.isStreaming || ch.isAwaitingUser || ch.currentTurn) return

    const hasMore = res.has_more === true
      || (typeof res.total === 'number' && res.total > res.messages.length)
    ch.historyHasMore = hasMore
    ch.historyBefore = hasMore
      ? (typeof res.start_index === 'number'
          ? res.start_index
          : Math.max(0, (res.total ?? 0) - res.messages.length))
      : null

    const local = ch.turns
    const countDiffers = backendTurns.length !== local.length
    // 内容比对：最后一轮的 userMessage/finalAnswer 是否一致
    let contentDiffers = false
    if (!countDiffers && local.length > 0) {
      const b = backendTurns[backendTurns.length - 1]
      const l = local[local.length - 1]
      contentDiffers = b.userMessage !== l.userMessage || b.finalAnswer !== l.finalAnswer
    }
    if (!countDiffers && !contentDiffers) return

    if (hasMore) {
      // HISTORY-CURSOR-001：后端只返回尾部窗口，不能把本地更长的历史截短。
      // `startIndex` 是尾部窗口第一条消息的绝对下标；本地前 startIndex 轮正是
      // 它之前的历史，拼上后端窗口即可得到连续、无重复的完整前缀。
      // 本地比窗口起点还短时说明缓存太旧，先接受尾部窗口，再用“加载更早”补齐。
      const prefix = typeof res.start_index === 'number'
        ? res.start_index
        : Math.max(0, (res.total ?? 0) - res.messages.length)
      if (local.length >= prefix) {
        log.warn(`会话 ${sid} 后端只返回尾部窗口（本地 ${local.length} 轮 / 后端 ${backendTurns.length} 轮），保留前 ${prefix} 轮并校准尾部`)
        const merged = [...local.slice(0, prefix), ...carryLocalSystemEvents(local.slice(prefix), backendTurns)]
        ch.turns.splice(0, ch.turns.length, ...merged)
        turnsCache.set(sid, merged)
        saveTurnsToStorage(sid, merged)
        touch()
        void hydrateTurnStickers(sid, backendTurns)
        return
      }
    }

    log.warn(`会话 ${sid} 缓存与后端不一致（本地 ${local.length} 轮 vs 后端 ${backendTurns.length} 轮，内容差异=${contentDiffers}），以后端为准重建`)
    const rebuilt = carryLocalSystemEvents(local, backendTurns)
    ch.turns.splice(0, ch.turns.length, ...rebuilt)
    turnsCache.set(sid, rebuilt)
    saveTurnsToStorage(sid, rebuilt)
    touch()
    void hydrateTurnStickers(sid, rebuilt)
  } catch (e) {
    log.debug(`会话 ${sid} 校准失败（保留本地缓存）:`, e)
  } finally {
    _reconcileInFlight.delete(sid)
  }
}

// ── WebSocket 生命周期（每 Session 独立管理） ──────────────

// isValidSessionId / getReconnectDelay 已抽到 hooks/chatTurns.ts

