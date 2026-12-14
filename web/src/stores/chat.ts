import { create } from 'zustand'
import type {
  ChatTurn, ContextUsage, CompactionReason, CompactionAction,
  TaskReviewState, PermissionMode,
} from '@/types'
import type { ModelInfo, ChatContextUsage } from '@/types/chat'
import { api } from '@/api'
import { isLocalProvider } from '@/utils/provider'
import { providerDisplayLabel } from '@/lib/modelOptions'
import { safeGetItem, safeKeys, safeRemoveItem } from '@/lib/storage'

export type { ChatContextUsage, ModelInfo } from '@/types/chat'


export const TURNS_KEY_PREFIX = 'maxma_turns_'

export const DEFAULT_CONTEXT_USAGE: ChatContextUsage = {
  estimatedTokens: 0,
  maxTokens: 128000,
  percentage: 0,
  messageCount: 0,
  modelName: '',
}

// ── COMPAT-STORAGE-001：localStorage 安全访问包装 ───────────────
// Safari「阻止所有 Cookie」/Firefox 严格隐私模式/被禁用的 WebView2 中，
// 访问 localStorage 属性本身即抛 SecurityError，写入时抛 QuotaExceededError。
// 所有读写统一走下列包装，存储不可用时静默降级为「无持久化」。

function finiteNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined
  const number = Number(value)
  return Number.isFinite(number) ? number : undefined
}

function firstFinite(...values: unknown[]): number | undefined {
  for (const value of values) {
    const number = finiteNumber(value)
    if (number !== undefined) return number
  }
  return undefined
}

/** Convert both current WS payload formats into the UI's stable camelCase shape. */
export function normalizeContextUsage(payload: unknown, previous: ChatContextUsage = DEFAULT_CONTEXT_USAGE): ChatContextUsage {
  const data = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {}

  const estimatedTokens = Math.max(0, firstFinite(
    data.estimated_tokens, data.estimatedTokens, data.current_tokens,
  ) ?? previous.estimatedTokens)

  // 稳定 maxTokens：同一模型下窗口上限不应来回跳动；只在首次设置、模型切换或值变大时更新。
  const rawMaxTokens = firstFinite(data.max_tokens, data.maxTokens)
  const incomingModelName = typeof data.model_name === 'string' && data.model_name
    ? data.model_name
    : typeof data.modelName === 'string' && data.modelName
      ? data.modelName
      : ''
  const modelChanged = !!incomingModelName && incomingModelName !== previous.modelName
  let maxTokens = previous.maxTokens || DEFAULT_CONTEXT_USAGE.maxTokens
  if (rawMaxTokens !== undefined && (modelChanged || rawMaxTokens > maxTokens || !previous.maxTokens)) {
    maxTokens = Math.max(1, rawMaxTokens)
  }

  const messageCount = Math.max(0, firstFinite(
    data.message_count, data.messageCount,
  ) ?? previous.messageCount)
  const modelName = incomingModelName || previous.modelName

  const rawPercentage = firstFinite(
    data.percentage, data.usage_percent, data.usagePercentage,
  )
  const percentage = rawPercentage === undefined
    ? (estimatedTokens / maxTokens) * 100
    : rawPercentage < 1
      ? rawPercentage * 100
      : rawPercentage

  return {
    estimatedTokens,
    maxTokens,
    percentage: Math.min(100, Math.max(0, percentage)),
    messageCount,
    modelName,
    inputTokens: firstFinite(data.input_tokens, data.inputTokens) ?? previous.inputTokens,
    outputTokens: firstFinite(data.output_tokens, data.outputTokens) ?? previous.outputTokens,
    cacheReadTokens: firstFinite(data.cache_read_tokens, data.cacheReadTokens) ?? previous.cacheReadTokens,
    cacheWriteTokens: firstFinite(data.cache_write_tokens, data.cacheWriteTokens) ?? previous.cacheWriteTokens,
    cacheHitRate: firstFinite(data.cache_hit_rate, data.cacheHitRate) ?? previous.cacheHitRate ?? null,
    outputSpeed: firstFinite(data.output_speed, data.outputSpeed) ?? previous.outputSpeed,
    latencyMs: firstFinite(data.latency_ms, data.latencyMs) ?? previous.latencyMs,
  }
}

export interface SessionChannel {
  ws: WebSocket | null
  connected: boolean
  isStreaming: boolean
  /** 用户 shell（`!` / `/shell`）执行中：与模型流式分开，停止走 abortShell。 */
  shellRunning: { command: string; turnId: string } | null
  isAwaitingUser: boolean
  turns: ChatTurn[]
  currentTurn: ChatTurn | null
  error: string | null
  errorCategory: 'user_error' | 'tool_error' | 'system_error' | 'rate_limit' | 'cancelled' | null
  errorTraceId: string | null
  errorDiagnostic: Record<string, unknown> | null
  contextUsage: ContextUsage | null
  taskTrackerData: Record<string, unknown> | null
  /** QUEUE-001：pi 的 steering / followUp 队列快照（运行中继续发消息时排队）。 */
  queue: { steering: string[]; followUp: string[] }
  /** 流式任务连续性：用于导航离开后的状态反馈与未读提示。 */
  isChatViewActive: boolean
  streamPhase: 'idle' | 'streaming' | 'awaiting_user' | 'completed' | 'error'
  unreadEvents: number
  streamStartedAt: number | null
  lastActivityAt: number | null
  lastCompletedAt: number | null
  reconnectTimer: ReturnType<typeof setTimeout> | null
  reconnectAttempts: number
  /** 断开起始时间戳（ms）；用于「已等 N 秒」，连接时清空。 */
  _disconnectedAt: number | null
  /** 别的窗口正在这个会话里生成（收到流式事件但本地没有 currentTurn）。 */
  foreignTurnActive: boolean
  initialized: boolean
  _awaitingToolName: string | null
  privateMode: boolean
  autoApprove: boolean
  /**
   * PERM-ANNOUNCE-001：内核广播 `record.permissionMode` 的**当前真值**
   * （`permission_mode_updated` 事件），null = 这个通道还没收到过事件、只能信 GET。
   * 「自动执行」开关与权限选择器都从这里收敛，两边不再各存一份档位。
   */
  permissionMode: PermissionMode | null
  _pingTimer: ReturnType<typeof setInterval> | null  // 心跳 ping 定时器
  _lastPongAt: number  // 上次收到 pong 的时间戳（ms），用于检测静默断开
  /** context_compressing 在 currentTurn 为 null 时缓存，待下一轮创建后回放 */
  pendingCompaction?: { reason: CompactionReason; action: CompactionAction }
  /** 最近一次 done 事件的 turn_id（TURN-OWNERSHIP-001：用于丢弃已终结轮次的迟到事件） */
  _lastDoneTurnId: string | null
  /** 轮次看门狗定时器（TURN-WATCHDOG-001）：后端任务挂起时强制复位流式状态 */
  _turnWatchdog: ReturnType<typeof setTimeout> | null
  /** 停止看门狗（CANCEL-CONVERGE-001）：点了停止却没等到 done{cancelled} 时兜底收敛 */
  _cancelWatchdog?: ReturnType<typeof setTimeout> | null
  /** 流式对账器（STREAM-RECONCILE-001）：定时比对服务端 is_streaming，丢了终态事件也能收尾 */
  _streamProbe?: ReturnType<typeof setInterval> | null
  /** 发送时私密模式（PRIVATE-SWITCH-001）：done 落盘判定用发送时值 */
  _privateAtSend: boolean | null
  /** GAP-B1-001：目标模式状态（goal_updated 事件 / goal_action 回执更新） */
  goalState: GoalChannelState | null
  taskBrief: TaskBriefState | null
  taskReview: TaskReviewState | null
  /**
   * NEXT-PROMPT-001：输入框上方的下一轮建议。
   * 与 taskReview 同源（都来自"这一轮答完了"），但生命周期更长：taskReview 会被
   * 用户"接受/修订"清掉，建议只管展示，换轮或换会话才清。
   */
  nextPrompts: NextPromptsState | null
  /** CHAT-UX-012：最近一次失败轮次在 turns 中的索引，供重试定位。 */
  failedTurnIndex?: number | null
  /** HISTORY-CURSOR-001：当前消息窗口之前是否还有更早的后端历史。 */
  historyHasMore: boolean
  /** 下一页“更早历史”的 before 游标（绝对消息下标，不包含）。 */
  historyBefore: number | null
  /** 正在向前翻页（防止重复点击/并发请求）。 */
  historyLoading: boolean
}

/**
 * NEXT-PROMPT-001：一轮答完后给"用户会接什么话"的三条建议。
 *
 * `loading` 单独存在是为了让 chips 先出骨架：请求要 1—2 秒，什么都不显示的话
 * 输入框上方会在答完的瞬间空一块、过一会儿又冒出来，比一直不出现更晃眼。
 */
export interface NextPromptsState {
  turnId: string
  items: string[]
  loading: boolean
}

export interface TaskBriefState {
  turnId: string
  status: 'thinking' | 'clarify' | 'ready' | 'fallback'
  summary?: string
  questions?: string[]
  missing?: string[]
  assumptions?: string[]
  confidence?: number
  riskLevel?: 'low' | 'medium' | 'high'
  executionPrompt?: string
  error?: string
}

/** GAP-B1-001：目标模式状态（与 OMP GoalModeState/Goal 字段对齐的子集） */
export interface GoalChannelState {
  goal: {
    id: string
    objective: string
    status: 'active' | 'paused' | 'budget-limited' | 'complete' | 'dropped'
    tokensUsed?: number
    tokenBudget?: number
  } | null
  state?: { enabled?: boolean; mode?: string } | null
}

function createChannel(): SessionChannel {
  return {
    ws: null, connected: false, isStreaming: false, isAwaitingUser: false,
    shellRunning: null,
    turns: [], currentTurn: null, error: null, errorCategory: null,
    errorTraceId: null, errorDiagnostic: null, contextUsage: null, taskTrackerData: null,
    queue: { steering: [], followUp: [] },
    isChatViewActive: false, streamPhase: 'idle', unreadEvents: 0,
    streamStartedAt: null, lastActivityAt: null, lastCompletedAt: null,
    reconnectTimer: null, reconnectAttempts: 0, _disconnectedAt: null, foreignTurnActive: false, initialized: false,
    _awaitingToolName: null,
    privateMode: false, autoApprove: false, permissionMode: null, _pingTimer: null, _lastPongAt: 0,
    _lastDoneTurnId: null,
    _turnWatchdog: null,
    _privateAtSend: null,
    goalState: null,
    taskBrief: null,
    taskReview: null,
    nextPrompts: null,
    failedTurnIndex: null,
    historyHasMore: false,
    historyBefore: null,
    historyLoading: false,
  }
}

/** allSessionStatuses 单条状态（由 channels 派生）。 */
export interface SessionStatus {
  connected: boolean
  isStreaming: boolean
  isAwaitingUser: boolean
  streamPhase: SessionChannel['streamPhase']
  unreadEvents: number
  streamStartedAt: number | null
  lastActivityAt: number | null
  /** 断开起始时间（ms）；null = 没断过（新建会话首次连上前也是 null）。 */
  disconnectedAt: number | null
  /** 有未完成的轮次（断线中断/模型报错）时需要让用户看见，哪怕它在后台 tab。 */
  failedTurnIndex: number | null
  /** 这个会话正被另一个窗口生成着。 */
  foreignTurnActive: boolean
}

function statusEqual(a: SessionStatus, b: SessionStatus | undefined): boolean {
  return Boolean(b)
    && a.connected === b!.connected
    && a.isStreaming === b!.isStreaming
    && a.isAwaitingUser === b!.isAwaitingUser
    && a.streamPhase === b!.streamPhase
    && a.unreadEvents === b!.unreadEvents
    && a.streamStartedAt === b!.streamStartedAt
    && a.lastActivityAt === b!.lastActivityAt
    && a.disconnectedAt === b!.disconnectedAt
    && a.failedTurnIndex === b!.failedTurnIndex
    && a.foreignTurnActive === b!.foreignTurnActive
}

function computeStatuses(
  channels: Map<string, SessionChannel>,
  previous?: Record<string, SessionStatus>,
): Record<string, SessionStatus> {
  const map: Record<string, SessionStatus> = {}
  for (const [sid, ch] of channels) {
    map[sid] = {
      connected: ch.connected,
      isStreaming: ch.isStreaming,
      isAwaitingUser: ch.isAwaitingUser,
      streamPhase: ch.streamPhase,
      unreadEvents: ch.unreadEvents,
      streamStartedAt: ch.streamStartedAt,
      lastActivityAt: ch.lastActivityAt,
      disconnectedAt: ch._disconnectedAt ?? null,
      failedTurnIndex: ch.failedTurnIndex ?? null,
      foreignTurnActive: ch.foreignTurnActive ?? false,
    }
  }
  // token 频率的 bump 不该让所有标签栏订阅者跟着换引用：字段没变就复用旧对象。
  if (previous) {
    const keys = Object.keys(map)
    const prevKeys = Object.keys(previous)
    if (keys.length === prevKeys.length && keys.every((sid) => statusEqual(map[sid], previous[sid]))) return previous
  }
  return map
}

// ── settings 持久化（R1-SETTINGS-PERSIST-001） ──────────────────
const SETTINGS_STORAGE_KEY = 'maxma_chat_settings'
interface PersistedChatSettings {
  model?: string
  temperature?: number
  maxTokens?: number
  thinking?: boolean
  thinkingLevel?: string
  taskBriefEnabled?: boolean
}
function loadPersistedChatSettings(): PersistedChatSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}
const _persisted = loadPersistedChatSettings()

const _initialModel = typeof _persisted.model === 'string' && _persisted.model ? _persisted.model : 'gpt-4o'
const _initialTemperature = typeof _persisted.temperature === 'number' && Number.isFinite(_persisted.temperature) ? _persisted.temperature : 0.7
const _initialMaxTokens = typeof _persisted.maxTokens === 'number' && Number.isFinite(_persisted.maxTokens) ? _persisted.maxTokens : 4096
// THINKING-LEVELS-001：思考强度从 bool 升级为多级字符串，兼容旧持久化格式（bool → high/off）。
const _initialThinkingLevel = typeof _persisted.thinkingLevel === 'string' && _persisted.thinkingLevel
  ? _persisted.thinkingLevel
  : typeof _persisted.thinking === 'boolean'
    ? (_persisted.thinking ? 'high' : 'off')
    : 'off'

function persistChatSettings(s: {
  currentModel: string; temperature: number; maxTokens: number;
  thinkingLevel: string; taskBriefEnabled: boolean
}) {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({
      model: s.currentModel,
      temperature: s.temperature,
      maxTokens: s.maxTokens,
      thinkingLevel: s.thinkingLevel,
      thinking: s.thinkingLevel !== 'off',
      taskBriefEnabled: s.taskBriefEnabled,
    }))
  } catch {
    // 配额超限时静默失败——设置丢失可接受，不阻塞主流程
  }
}

// ── zustand store ───────────────────────────────────────────────
export interface ChatState {
  /** channel 对象保持可变（直接 push/改字段），靠 version 触发 React 重渲染。 */
  channels: Map<string, SessionChannel>
  version: number
  allSessionStatuses: Record<string, SessionStatus>
  currentModel: string
  availableModels: ModelInfo[]
  temperature: number
  maxTokens: number
  thinkingEnabled: boolean
  thinkingLevel: string
  taskBriefEnabled: boolean
  contextUsage: ChatContextUsage

  ensureChannel(sid: string): SessionChannel
  getChannel(sid: string): SessionChannel
  getOrCreateChannel(sid: string): SessionChannel
  removeChannel(sid: string): void
  disconnectChannel(sid: string): void
  bump(): void
  setAllSessionStatuses(statuses: Record<string, SessionStatus>): void
  markSessionView(sid: string, active: boolean): void
  removeTurnsFromStorage(sid: string): void
  loadTurnsFromStorage(sid: string): ChatTurn[] | null
  cleanupOrphanedCaches(validIds: Set<string>): void
  setModel(modelId: string): void
  setTemperature(val: number): void
  setMaxTokens(val: number): void
  toggleThinking(enabled: boolean): void
  setThinkingLevel(level: string): void
  setTaskBriefEnabled(enabled: boolean): void
  updateContextUsage(usage: Partial<ChatContextUsage>): void
  fetchAvailableModels(options?: { force?: boolean }): Promise<void>
}

let _modelsFetching: Promise<void> | null = null
const builtinModelNames: Record<string, string> = {
  'mimo-v2.6-flash-free': 'MiMo V2.6 Flash',
  'space-bunny-free': 'Space Bunny',
}

export const useChatStore = create<ChatState>()((set, get) => ({
  channels: new Map<string, SessionChannel>(),
  version: 0,
  allSessionStatuses: {},
  currentModel: _initialModel,
  availableModels: [],
  temperature: _initialTemperature,
  maxTokens: _initialMaxTokens,
  thinkingEnabled: _initialThinkingLevel !== 'off',
  thinkingLevel: _initialThinkingLevel,
  taskBriefEnabled: _persisted.taskBriefEnabled === true,
  contextUsage: { ...DEFAULT_CONTEXT_USAGE },

  /**
   * 取得通道；不存在则原地创建（不触发 set，供 render 期安全调用）。
   * channel 对象稳定可变，所有事件处理直接改它，再由 bump() 通知 React。
   */
  getChannel(sid: string): SessionChannel {
    const s = get()
    let ch = s.channels.get(sid)
    if (!ch) {
      ch = createChannel()
      s.channels.set(sid, ch)
    }
    return ch
  },

  getOrCreateChannel(sid: string): SessionChannel {
    return get().getChannel(sid)
  },

  /** 确保通道存在并 bump（事件处理/连接状态变更后调用）。 */
  ensureChannel(sid: string): SessionChannel {
    const ch = get().getChannel(sid)
    set(s => ({ version: s.version + 1, allSessionStatuses: computeStatuses(s.channels, s.allSessionStatuses) }))
    return ch
  },

  removeChannel(sid: string): void {
    const s = get()
    s.channels.delete(sid)
    set(st => ({ version: st.version + 1, allSessionStatuses: computeStatuses(st.channels, st.allSessionStatuses) }))
  },

  /**
   * 完整断开一个会话通道（DELETE-SESSION-001）。
   * 删除会话时必须先断开 WS 并终止进行中的 agent 任务。
   */
  disconnectChannel(sid: string): void {
    const ch = get().channels.get(sid)
    if (!ch) return
    if (ch.reconnectTimer) { clearTimeout(ch.reconnectTimer); ch.reconnectTimer = null }
    if (ch._pingTimer) { clearInterval(ch._pingTimer); ch._pingTimer = null }
    if (ch.ws) {
      ch.ws.onclose = null
      ch.ws.close()
      ch.ws = null
    }
    ch.connected = false
    ch.initialized = false
    get().channels.delete(sid)
    set(st => ({ version: st.version + 1, allSessionStatuses: computeStatuses(st.channels, st.allSessionStatuses) }))
  },

  /** 每次事件处理/状态变更后调用：递增 version 触发订阅组件重渲染，并刷新派生状态。 */
  bump(): void {
    set(s => ({ version: s.version + 1, allSessionStatuses: computeStatuses(s.channels, s.allSessionStatuses) }))
  },

  setAllSessionStatuses(statuses: Record<string, SessionStatus>): void {
    set(s => ({ allSessionStatuses: statuses, version: s.version + 1 }))
  },

  /** 标记当前会话是否正在对话页可见；离开时保留任务，回来时清除未读提示。 */
  markSessionView(sid: string, active: boolean): void {
    const ch = get().channels.get(sid)
    if (!ch) return
    ch.isChatViewActive = active
    if (active) ch.unreadEvents = 0
    set(s => ({ version: s.version + 1, allSessionStatuses: computeStatuses(s.channels, s.allSessionStatuses) }))
  },

  removeTurnsFromStorage(sid: string): void {
    safeRemoveItem(TURNS_KEY_PREFIX + sid)
  },

  loadTurnsFromStorage(sid: string): ChatTurn[] | null {
    try {
      const raw = safeGetItem(TURNS_KEY_PREFIX + sid)
      return raw ? JSON.parse(raw) : null
    } catch { return null }
  },

  cleanupOrphanedCaches(validIds: Set<string>): void {
    // 先收集要删除的 key，再统一删除。直接在遍历中 removeItem 会导致
    // localStorage 索引位移，连续的孤儿缓存会被跳过（每隔一个漏删一个）。
    const keysToRemove: string[] = []
    for (const key of safeKeys()) {
      if (key && key.startsWith(TURNS_KEY_PREFIX)) {
        const sid = key.slice(TURNS_KEY_PREFIX.length)
        if (sid && !validIds.has(sid)) keysToRemove.push(key)
      }
    }
    for (const key of keysToRemove) {
      safeRemoveItem(key)
    }
  },

  setModel(modelId: string): void {
    set(s => {
      const next = { ...s, currentModel: modelId }
      persistChatSettings(next)
      return { currentModel: modelId, version: s.version + 1 }
    })
  },

  setTemperature(val: number): void {
    const temperature = Math.max(0, Math.min(2, val))
    set(s => {
      persistChatSettings({ ...s, temperature })
      return { temperature, version: s.version + 1 }
    })
  },

  // MAXTOKENS-CLAMP-001：输出上限上限 65536
  setMaxTokens(val: number): void {
    const maxTokens = Math.max(256, Math.min(65536, val))
    set(s => {
      persistChatSettings({ ...s, maxTokens })
      return { maxTokens, version: s.version + 1 }
    })
  },

  toggleThinking(enabled: boolean): void {
    const thinkingLevel = enabled ? 'high' : 'off'
    set(s => {
      persistChatSettings({ ...s, thinkingLevel })
      return { thinkingLevel, thinkingEnabled: thinkingLevel !== 'off', version: s.version + 1 }
    })
  },

  setThinkingLevel(level: string): void {
    set(s => {
      persistChatSettings({ ...s, thinkingLevel: level })
      return { thinkingLevel: level, thinkingEnabled: level !== 'off', version: s.version + 1 }
    })
  },

  setTaskBriefEnabled(enabled: boolean): void {
    set(s => {
      persistChatSettings({ ...s, taskBriefEnabled: enabled })
      return { taskBriefEnabled: enabled, version: s.version + 1 }
    })
  },

  updateContextUsage(usage: Partial<ChatContextUsage>): void {
    set(s => ({
      contextUsage: normalizeContextUsage(usage, s.contextUsage),
      version: s.version + 1,
    }))
  },

  async fetchAvailableModels(options?: { force?: boolean }): Promise<void> {
    // PERF-MODELS-DEDUP-001：多组件并发调用时复用同一在途请求。
    if (_modelsFetching && !options?.force) return _modelsFetching
    if (_modelsFetching && options?.force) await _modelsFetching.catch(() => {})
    _modelsFetching = (async () => {
      try {
        const data = await api.listProviders()
        const models: ModelInfo[] = []
        const providers = Array.isArray(data) ? data : (data as unknown as Record<string, unknown>).providers
        if (Array.isArray(providers)) {
          for (const p of providers) {
            const hasApiKey = p.api_key_configured === true || Boolean(p.api_key && p.api_key.trim())
            if (!p.enabled || (!isLocalProvider(p.provider_type, p.base_url) && !hasApiKey)) continue
            if (Array.isArray(p.models)) {
              const visionModels = Array.isArray(p.vision_models) && p.vision_models.length > 0
                ? new Set(p.vision_models)
                : null
              for (const m of p.models) {
                const modelInfo: ModelInfo = {
                  id: `${p.id}/${m}`,
                  provider: p.id,
                  providerLabel: providerDisplayLabel({ id: p.id, label: p.label, builtin: p.builtin }),
                  name: m,
                  contextWindow: p.context_window || 128000,
                  ...(visionModels ? (visionModels.has(m) ? { supportsVision: true } : {}) : (p.supports_vision === true ? { supportsVision: true } : {})),
                }
                if (p.builtin && builtinModelNames[m]) modelInfo.displayName = builtinModelNames[m]
                models.push(modelInfo)
              }
            }
          }
        }
        try {
          const pluginModels = await api.listPluginModels('codearts-auth')
          for (const p of Array.isArray(pluginModels?.providers) ? pluginModels.providers : []) {
            for (const m of Array.isArray(p.models) ? p.models : []) {
              // name 必须放模型 id（发往 chat-ws 的 model_name，插件按 id 解析）
              const displayName = m.name && m.name !== m.id ? m.name : undefined
              models.push({
                id: `${p.id}/${m.id}`,
                provider: p.id,
                providerLabel: p.name || p.id,
                name: m.id,
                ...(displayName ? { displayName } : {}),
                contextWindow: 128000,
                ...(m.supportsVision === true ? { supportsVision: true } : {}),
                source: 'plugin',
              })
            }
          }
        } catch {
          /* 插件不可用时不影响 Maxma 自身模型列表 */
        }
        set(s => ({ availableModels: models, version: s.version + 1 }))
      } catch { /* Use defaults */ }
      finally { _modelsFetching = null }
    })()
    return _modelsFetching
  },
}))

/** 模块级辅助：取当前 zustand store 快照。 */
export function getChatStore() { return useChatStore.getState() }

/** 触发一次 React 重渲染（等价于 useChatStore.getState().bump()）。 */
export function bump() { useChatStore.getState().bump() }



