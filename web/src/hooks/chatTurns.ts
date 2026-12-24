/**
 * hooks/chatTurns.ts — 对话轮次的**纯函数层**（从 useChat.ts 抽出，2026-11-17）。
 *
 * 为什么单独成文件：useChat.ts 原来 2842 行、没有任何测试，但其中真正承载
 * 历史缺陷的那几段（后端历史 → 轮次重建、旧缓存迁移、事件扫描、重连退避）
 * 全是**不碰 DOM / 不碰 WS** 的纯函数。抽出来之后它们能在 `bun test` 里直测，
 * 不必为了跑一条断言去启动 React、store 与 WS。
 *
 * 纪律：本文件只做纯计算，不许 import store / api / DOM / React。
 * 一旦某个函数需要读状态或发请求，它就不属于这里。
 */

import type { ChatTurn, ToolCall, ThinkingBlock, TurnEvent, MemoryToolEvent, PiUsage } from '@/types'
import type { SessionChannel } from '@/stores/chat'
import { parseToolReceipt } from '@/lib/objectReferences'
import { parseReferences, stripAtFileMarkers, stripInjectedContext } from '@/utils/references'

/** 用户消息尾部的时间后缀（发送时附加，历史回看要剥掉）。 */
export const TIME_SUFFIX_RE = /（\d{4}-\d{2}-\d{2} \w{3} \d{2}:\d{2}）$/

/** 并发执行 map 回调，最多 limit 个同时在途（PERF-HYDRATE-001）。 */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const idx = next++
      results[idx] = await fn(items[idx])
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker())
  await Promise.all(workers)
  return results
}

/** 会话 ID 格式验证：由后端 uuid.uuid4().hex 生成（32 位 hex，无连字符）。 */
const SID_RE = /^[0-9a-f]{32}$/i

export function isValidSessionId(sid: string): boolean {
  return SID_RE.test(sid)
}

/** 计算指数退避延迟（毫秒）：1s → 2s → 4s → 8s → … → 最大 30s，附加 ±25% jitter 防 thundering herd。 */
export function getReconnectDelay(attempts: number): number {
  const base = 1000
  const maxDelay = 30000
  const raw = Math.min(base * Math.pow(2, attempts), maxDelay)
  const jitter = 0.75 + Math.random() * 0.5
  return Math.round(raw * jitter)
}

/** pi 消息内容块的结构化投影（HISTORY-FIDELITY-001）。 */
export interface BackendMessageBlock {
  type: 'text' | 'thinking' | 'toolCall' | 'image' | string
  text?: string
  thinking?: string
  redacted?: boolean
  id?: string
  name?: string
  arguments?: Record<string, unknown>
  namespace?: string
  data?: string
  mimeType?: string
  /** HISTORY-IMAGE-001：大图只回引用，前端按需拉取。 */
  image_ref?: { message: number; block: number }
  bytes?: number
}

/** 后端返回的 [{role, content}] 形状（pi 的 assistant 消息自带用量元数据）。 */
export interface BackendMessage {
  role: string
  content: string
  blocks?: BackendMessageBlock[]
  /** toolResult 的配对键与结果元数据 */
  tool_call_id?: string
  tool_name?: string
  tool_data?: Record<string, unknown>
  run_id?: string
  is_error?: boolean
  duration_ms?: number
  usage?: PiUsage | null
  provider?: string | null
  model?: string | null
  timestamp?: number
}

/**
 * 后端历史 → ChatTurn[]（一轮 = 1 human + 后续所有非 human 消息）。
 *
 * HISTORY-REFS-001：发送时附加的时间尾缀与 `__refs__` JSON 标记必须在这里剥掉，
 * 否则用户气泡会原样显示序列化内容、引用 chip 丢失。
 * 用量按轮汇总：同轮多条 ai 消息的 input/output/cache 相加，provider/model 取最后一条。
 */
export function backendMessagesToTurns(sid: string, messages: BackendMessage[], startIndex = 0): ChatTurn[] {
  const turns: ChatTurn[] = []
  let i = 0
  while (i < messages.length) {
    const msg = messages[i]
    if (msg.role === 'human') {
      const { cleanText, refs } = parseReferences(msg.content || '')
      const humanBlocks = Array.isArray(msg.blocks) ? msg.blocks.filter((b) => b.type === 'image') : []
      const humanImages = humanBlocks
        .filter((b) => b.data)
        .map((b) => `data:${b.mimeType ?? 'image/png'};base64,${b.data}`)
      const humanImageRefs = humanBlocks
        .filter((b): b is typeof b & { image_ref: { message: number; block: number } } => !!b.image_ref)
        .map((b) => ({
          sessionId: sid,
          message: b.image_ref.message,
          block: b.image_ref.block,
          mimeType: b.mimeType ?? 'image/png',
          bytes: b.bytes,
        }))
      const hasHumanImages = humanImages.length > 0 || humanImageRefs.length > 0
      const rawUserMessage = stripInjectedContext(
        stripAtFileMarkers(
          refs.length > 0 ? cleanText : (msg.content || '').replace(TIME_SUFFIX_RE, ''),
        ),
      )
      const userMessage = rawUserMessage || (hasHumanImages ? '（图片）' : '')
      const turn: ChatTurn = {
        id: `history-${sid}-${startIndex + i}`,
        userMessage,
        refs,
        events: [],
        memoryEvents: [],
        finalAnswer: null,
        ...(humanImages.length > 0 ? { images: humanImages } : {}),
        ...(humanImageRefs.length > 0 ? { imageRefs: humanImageRefs } : {}),
      }
      i++
      const aiContents: string[] = []
      const aiUsages: BackendMessage[] = []
      const toolsByCallId = new Map<string, ToolCall>()
      const startedAt = typeof msg.timestamp === 'number' ? msg.timestamp : null
      let lastAiTimestamp: number | null = null
      while (i < messages.length && messages[i].role !== 'human') {
        const m = messages[i]
        const blocks = Array.isArray(m.blocks) ? m.blocks : []
        if (m.role === 'ai' || m.role === 'assistant') {
          let sawTextBlock = false
          for (const block of blocks) {
            if (block.type === 'text') {
              sawTextBlock = true
              if (block.text) aiContents.push(block.text)
            } else if (block.type === 'thinking') {
              turn.events.push({
                kind: 'thinking',
                tokens: block.thinking || '',
                done: true,
                becameAnswer: false,
              })
            } else if (block.type === 'toolCall' && block.id && block.name) {
              const tool: ToolCall = {
                kind: 'tool',
                callId: block.id,
                name: block.name,
                input: JSON.stringify(block.arguments ?? {}, null, 2),
                output: null,
                elapsed: null,
                status: 'running',
              }
              toolsByCallId.set(block.id, tool)
              turn.events.push(tool)
            }
          }
          if (!sawTextBlock && m.content) aiContents.push(m.content)
          if (m.usage) {
            aiUsages.push(m)
            if (typeof m.timestamp === 'number') lastAiTimestamp = m.timestamp
          }
        } else if (m.role === 'tool' || m.role === 'toolResult') {
          const callId = m.tool_call_id
          const tool = callId ? toolsByCallId.get(callId) : undefined
          const images = blocks
            .filter((b) => b.type === 'image' && b.data)
            .map((b) => ({ data: b.data!, mimeType: b.mimeType ?? 'image/png' }))
          const imageRefs = blocks
            .filter((b): b is BackendMessageBlock & { image_ref: { message: number; block: number } } => !!b.image_ref)
            .map((b) => ({
              sessionId: sid,
              message: b.image_ref.message,
              block: b.image_ref.block,
              mimeType: b.mimeType ?? 'image/png',
              bytes: b.bytes,
            }))
          const output = m.content || (images.length > 0 || imageRefs.length > 0 ? '[图片]' : '')
          const receipt = parseToolReceipt(m.tool_data, m.run_id)
          if (tool) {
            if (m.tool_data) tool.toolData = m.tool_data
            if (receipt) tool.receipt = receipt
            tool.output = output
            tool.elapsed = typeof m.duration_ms === 'number' ? m.duration_ms : null
            tool.status = m.is_error ? 'error' : 'done'
            if (images.length > 0) tool.images = images
            if (imageRefs.length > 0) tool.imageRefs = imageRefs
          } else if (m.tool_name) {
            const orphan: ToolCall = {
              kind: 'tool',
              ...(callId ? { callId } : {}),
              name: m.tool_name,
              input: '{}',
              output,
              elapsed: typeof m.duration_ms === 'number' ? m.duration_ms : null,
              status: m.is_error ? 'error' : 'done',
              ...(m.tool_data ? { toolData: m.tool_data } : {}),
              ...(receipt ? { receipt } : {}),
              ...(images.length > 0 ? { images } : {}),
              ...(imageRefs.length > 0 ? { imageRefs } : {}),
            }
            turn.events.push(orphan)
          }
        } else if (m.role === 'custom') {
          // 扩展自定义消息：历史里至少保留可见文字，不再整条吞掉。
          const text = blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('') || m.content
          if (text) {
            turn.events.push({
              kind: 'system',
              detail: 'custom_message',
              content: text,
              timestamp: typeof m.timestamp === 'number' ? m.timestamp : Date.now(),
            })
          }
        }
        i++
      }
      if (aiUsages.length > 0) {
        const n = (v: unknown): number | null =>
          typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
        const sum = (key: keyof PiUsage): number | null => {
          let total: number | null = null
          for (const m of aiUsages) {
            const v = n(m.usage?.[key])
            if (v !== null) total = (total ?? 0) + v
          }
          return total
        }
        const last = aiUsages[aiUsages.length - 1]
        const cacheObserved = n(last.usage?.cacheRead) !== null || n(last.usage?.cacheWrite) !== null
        turn.usage = {
          provider: last.provider ?? null,
          model: last.model ?? null,
          inputTokens: sum('input'),
          outputTokens: sum('output'),
          cacheReadTokens: sum('cacheRead'),
          cacheWriteTokens: sum('cacheWrite'),
          durationMs: startedAt !== null && lastAiTimestamp !== null
            ? Math.max(0, lastAiTimestamp - startedAt)
            : null,
          cacheStatus: cacheObserved ? 'observed' : null,
          priceStatus: null,
          requests: aiUsages.length,
          warmCalls: 0,
        }
      }
      turn.finalAnswer = aiContents.length > 0 ? aiContents[aiContents.length - 1] : null
      // 兜底：整轮没有文字回复（取消/工具失败后图直接结束）时给占位，
      // 避免用户感知为「整轮对话被吞掉」。
      if (!turn.finalAnswer) {
        turn.finalAnswer = '（这一轮处理未生成文字回复，请查看工具执行结果或重新提问。）'
      }
      turns.push(turn)
    } else {
      // 非 human 消息但没有前置 human（异常情况），跳过
      i++
    }
  }
  return turns
}

/** 旧格式 turn 迁移：补齐 refs 与 memoryEvents，并剥掉时间尾缀。 */
export function migrateLegacyTurn(turn: Record<string, unknown>): ChatTurn {
  if (Array.isArray(turn.refs)) {
    return { memoryEvents: [], ...turn } as unknown as ChatTurn
  }
  const prevMsg = (turn.userMessage ?? '') as string
  const { cleanText, refs } = parseReferences(prevMsg || '')
  const text = refs.length > 0 ? cleanText : prevMsg.replace(TIME_SUFFIX_RE, '')
  return { ...turn, userMessage: text, refs, memoryEvents: [] } as unknown as ChatTurn
}

// ── 事件扫描（THINK-SPLIT-001 / approval 归属）────────────────

/**
 * 连接中断时这一轮该显示什么。
 *
 * 流式答案在到达 `done` 之前只存在于 thinking block 的 `tokens` 里
 * （`turn.finalAnswer` 要等 done 才赋值）。原来的中断处理只看 `finalAnswer`，
 * 于是"已经读到的半句话"直接消失，只剩一句「连接中断，回复未完成」——
 * 用户会以为输出丢了。这里把已流出的答案并回来，并把块标成 done（历史态别再转圈）。
 */
export function interruptedFinalAnswer(turn: ChatTurn): string {
  const parts: string[] = []
  for (const event of turn.events ?? []) {
    const block = event as ThinkingBlock
    if (block.kind !== 'thinking' || !block.becameAnswer) continue
    block.done = true
    if (typeof block.tokens === 'string' && block.tokens.trim()) parts.push(block.tokens)
  }
  const partial = parts.join('').replace(/\s+$/, '')
  const note = '（连接中断，回复未完成）'
  return partial ? `${partial}\n\n${note}` : note
}

export function findLastThinking(events: TurnEvent[]): ThinkingBlock | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].kind === 'thinking') {
      return events[i] as ThinkingBlock
    }
  }
  return undefined
}

/**
 * 找最后一个**纯思考**块（becameAnswer=false）。
 * pi 的 `thinking_end` 在全部 `text_delta` 之后才到，此时最后一块已是流式答案块；
 * 若用 findLastThinking 会把答案块标成 done，真正的思考块永远停在做不完的转圈。
 */
export function findLastPureThinking(events: TurnEvent[]): ThinkingBlock | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e.kind === 'thinking' && !(e as ThinkingBlock).becameAnswer) {
      return e as ThinkingBlock
    }
  }
  return undefined
}

export function findRunningTool(events: TurnEvent[], toolName: string): ToolCall | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e.kind === 'tool' && e.name === toolName && e.status === 'running') {
      return e as ToolCall
    }
  }
  return undefined
}

/**
 * 按引擎的 toolCallId 找那次调用。
 * 只按工具名匹配会让「同一轮连续两次 bash」的第二张审批卡覆盖第一张，
 * 第一张从此没有入口（引擎在等它、界面却只剩后来那张）。
 */
export function findToolCallByCallId(events: TurnEvent[], callId: string | undefined): ToolCall | undefined {
  if (!callId) return undefined
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e.kind === 'tool' && e.callId === callId) return e as ToolCall
  }
  return undefined
}

/** 工具事件的更新缓冲键（同一轮同名工具并行时按 callId 分开，避免输出串台）。 */
export function toolBufferKey(sid: string, turnId: string, toolName: string, callId: string | undefined): string {
  return `${sid}\0${turnId}\0${callId ?? toolName}`
}

/** 通过后端 turn_id 查找 turn（先 currentTurn，再 turns）。 */
export function findTurnByBackendId(ch: SessionChannel, turnId: string): ChatTurn | undefined {
  if (ch.currentTurn?.turnId === turnId) return ch.currentTurn
  return ch.turns.find(t => t.turnId === turnId)
}

/** 在 memoryEvents 中查找指定工具名的 running 事件。 */
export function findRunningMemoryTool(events: MemoryToolEvent[], toolName: string): MemoryToolEvent | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e.name === toolName && e.status === 'running') return e
  }
  return undefined
}

/**
 * T1：把用户 shell 的实时输出块追加到最后一个 `shell_running` 系统事件。
 *
 * 返回是否找到占位轮次；找不到时调用方静默忽略（可能是另一个窗口/扩展
 * 触发的 shell，当前页面没有它的占位）。上限只防 DOM 失控，最终结果会由
 * `runShellCommand` 整体替换。
 */
export function appendShellDelta(turns: ChatTurn[], delta: string, maxChars = 200_000): boolean {
  if (!delta) return false
  for (let i = turns.length - 1; i >= 0; i--) {
    const events = turns[i].events
    for (let j = events.length - 1; j >= 0; j--) {
      const ev = events[j]
      if (ev.kind === 'system' && ev.detail === 'shell_running') {
        const room = maxChars - ev.content.length
        if (room > 0) ev.content += delta.slice(0, room)
        return true
      }
    }
  }
  return false
}
