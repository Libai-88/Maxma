/**
 * RuntimeTransport — 本地 IPC、回环 HTTP、WebSocket 与未来远程连接的统一传输抽象（R16）。
 *
 * 上层（运行诊断抽屉、未来的面板/Worker 调用）只调用 `connect / send / close`，
 * 不直接假设目标是本地子进程。R16 默认只启用本地传输（local-ipc / loopback-http），
 * `remote` 仅在显式传入远端 baseUrl 时构造。
 */

import { getApiBase } from '@/utils/env'

export type RuntimeTransportKind = 'local-ipc' | 'loopback-http' | 'websocket' | 'remote'
export type ProcessName = 'backend' | 'sidecar' | 'browser' | 'worker'

export interface SessionWorkerHealthItem {
  sessionId: string
  pid: number
  status: string
  startedAt?: number
  lastActiveAt?: number
  restartCount: number
  rssBytes?: number
}

export interface ProcessHealth {
  name: ProcessName
  pid?: number
  status: 'starting' | 'ready' | 'stopped' | 'failed' | 'restarting'
  startedAt?: number
  restartCount: number
  lastExitCode?: number
  lastError?: string
  mode?: string
  detail?: string
  workers?: SessionWorkerHealthItem[]
}

export interface RuntimeTransport {
  kind: RuntimeTransportKind
  connect(): Promise<void>
  send(method: string, payload: unknown): Promise<unknown>
  close(): Promise<void>
}

export const PROCESS_TRANSPORT_METHODS = {
  getHealth: 'supervisor.getHealth',
  restart: 'supervisor.restart',
} as const

/** R17 统一运行时入口的传输方法名（loopback-http / remote 共用）。 */
export const RUNTIME_TRANSPORT_METHODS = {
  prompt: 'runtime.prompt',
  steer: 'runtime.steer',
  cancel: 'runtime.cancel',
  sessionState: 'runtime.sessionState',
  deckCommand: 'runtime.deckCommand',
  canvasCommand: 'runtime.canvasCommand',
} as const

export const PROCESS_NAMES: readonly ProcessName[] = ['backend', 'sidecar', 'browser', 'worker']

export class RuntimeTransportError extends Error {
  readonly code: string
  readonly details?: unknown
  constructor(code: string, message: string, details?: unknown) {
    super(message)
    this.name = 'RuntimeTransportError'
    this.code = code
    this.details = details
  }
}

interface SupervisorBridgeLike {
  getHealth: () => Promise<unknown>
  restart: (name: string, sessionId?: string) => Promise<unknown>
}

function readSupervisorBridge(): SupervisorBridgeLike | undefined {
  if (typeof window === 'undefined') return undefined
  return window.maxmaDesktop?.supervisor as SupervisorBridgeLike | undefined
}

/** 本地 IPC 传输：包装桌面 preload `maxmaDesktop.supervisor`（或测试注入的同形状桥）。 */
export class LocalIpcTransport implements RuntimeTransport {
  readonly kind = 'local-ipc' as const
  private readonly bridge?: SupervisorBridgeLike
  private connected = false

  constructor(bridge?: SupervisorBridgeLike) {
    this.bridge = bridge
  }

  private resolveBridge(): SupervisorBridgeLike {
    const bridge = this.bridge ?? readSupervisorBridge()
    if (!bridge || typeof bridge.getHealth !== 'function' || typeof bridge.restart !== 'function') {
      throw new RuntimeTransportError('LOCAL_IPC_UNAVAILABLE', '桌面本地 IPC Supervisor 桥不可用')
    }
    return bridge
  }

  async connect(): Promise<void> {
    this.resolveBridge()
    this.connected = true
  }

  async send(method: string, payload: unknown): Promise<unknown> {
    if (!this.connected) await this.connect()
    const bridge = this.resolveBridge()
    if (method === PROCESS_TRANSPORT_METHODS.getHealth) return bridge.getHealth()
    if (method === PROCESS_TRANSPORT_METHODS.restart) {
      const record = (payload as { name?: unknown; sessionId?: unknown } | null | undefined)
      const name = String(record?.name ?? '')
      const sessionId = typeof record?.sessionId === 'string' && record.sessionId ? record.sessionId : undefined
      return bridge.restart(name, sessionId)
    }
    throw new RuntimeTransportError('METHOD_NOT_SUPPORTED', `本地 IPC 传输不支持方法 ${method}`)
  }

  async close(): Promise<void> {
    this.connected = false
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export interface HttpTransportOptions {
  baseUrl?: string
  token?: string
  getToken?: () => string | undefined | Promise<string | undefined>
  fetchImpl?: FetchLike
  useServerErrorCode?: boolean
}

async function defaultTokenProvider(): Promise<string | undefined> {
  try {
    const mod = await import('@/api')
    await mod.ensureTokenLoaded()
    return mod.getToken() || undefined
  } catch {
    return undefined
  }
}

async function sendHttp(
  options: HttpTransportOptions,
  method: string,
  payload: unknown,
): Promise<unknown> {
  const baseUrl = (options.baseUrl ?? getApiBase()).replace(/\/$/, '')
  const fetchImpl = options.fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init))
  let path = ''
  let init: RequestInit = { method: 'GET' }
  if (method === PROCESS_TRANSPORT_METHODS.getHealth) {
    path = '/process-health'
  } else if (method === PROCESS_TRANSPORT_METHODS.restart) {
    path = '/process-health/restart'
    init = { method: 'POST', body: JSON.stringify(payload ?? {}) }
  } else if ((Object.values(RUNTIME_TRANSPORT_METHODS) as string[]).includes(method)) {
    const body = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
    if (!sessionId) throw new RuntimeTransportError('SESSION_REQUIRED', '运行时传输调用需要 sessionId')
    const enc = encodeURIComponent(sessionId)
    if (method === RUNTIME_TRANSPORT_METHODS.sessionState) {
      path = `/runtime/${enc}/state`
    } else {
      const kind = method === RUNTIME_TRANSPORT_METHODS.prompt ? 'prompt'
        : method === RUNTIME_TRANSPORT_METHODS.steer ? 'steer'
          : method === RUNTIME_TRANSPORT_METHODS.cancel ? 'cancel'
            : method === RUNTIME_TRANSPORT_METHODS.deckCommand ? 'deck_command' : 'canvas_command'
      const rest = { ...body }
      delete rest.sessionId
      path = `/runtime/${enc}/commands`
      init = { method: 'POST', body: JSON.stringify({ ...rest, kind }) }
    }
  } else {
    throw new RuntimeTransportError('METHOD_NOT_SUPPORTED', `HTTP 传输不支持方法 ${method}`)
  }
  const getToken = options.getToken ?? (options.fetchImpl ? undefined : defaultTokenProvider)
  const token = options.token ?? (getToken ? await getToken() : undefined)
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (init.body !== undefined) headers['Content-Type'] = 'application/json'
  if (token) headers['X-Maxma-Token'] = token
  const response = await fetchImpl(`${baseUrl}${path}`, { ...init, headers })
  const text = await response.text()
  let body: unknown = null
  try { body = text ? JSON.parse(text) : null } catch { body = text }
  if (!response.ok) {
    const record = (body && typeof body === 'object' ? body : {}) as { detail?: unknown; error?: { code?: unknown; message?: unknown } }
    const message = typeof record.error?.message === 'string' ? record.error.message
      : typeof record.detail === 'string' ? record.detail
      : `HTTP ${response.status}`
    const code = options.useServerErrorCode && typeof record.error?.code === 'string' && record.error.code
      ? record.error.code : `HTTP_${response.status}`
    throw new RuntimeTransportError(code, message, body)
  }
  return body
}

/** 回环 HTTP 传输（纯 Web 回退：读取 `/api/process-health`）。 */
export class LoopbackHttpTransport implements RuntimeTransport {
  readonly kind: RuntimeTransportKind = 'loopback-http'
  protected readonly options: HttpTransportOptions
  protected connected = false

  constructor(options: HttpTransportOptions = {}) {
    this.options = options
  }

  async connect(): Promise<void> {
    this.connected = true
  }

  async send(method: string, payload: unknown): Promise<unknown> {
    if (!this.connected) await this.connect()
    return sendHttp(this.options, method, payload)
  }

  async close(): Promise<void> {
    this.connected = false
  }
}

export interface RuntimeRemoteEvent {
  type: string
  payload?: unknown
  seq: number
  eventEpoch?: string
  raw: Record<string, unknown>
}

export interface RemoteTransportOptions extends HttpTransportOptions {
  baseUrl: string
  webSocketFactory?: (url: string, protocols?: string[]) => WebSocketLike
  reconnectDelayMs?: number
  autoReconnect?: boolean
}

interface RemoteSessionStream {
  listeners: Set<(event: RuntimeRemoteEvent) => void>
  socket: WebSocketLike | null
  cursorSeq: number
  epoch?: string
  seenIds: Set<string>
  buffering: boolean
  liveBuffer: RuntimeRemoteEvent[]
  reconnectTimer: ReturnType<typeof setTimeout> | null
  attempt: number
  generation: number
  closed: boolean
}

/**
 * 远程传输：与回环 HTTP 共用六方法请求编解码（透传服务端 error.code），
 * 并通过 `/ws/chat/:id` 子协议鉴权订阅事件；断线重连后用 `/runtime/:id/events?after=&epoch=` 回放补齐缺口。
 */
export class RemoteRuntimeTransport extends LoopbackHttpTransport {
  override readonly kind = 'remote' as const
  private readonly remoteOptions: RemoteTransportOptions
  private readonly streams = new Map<string, RemoteSessionStream>()
  private closed = false

  constructor(options: RemoteTransportOptions) {
    if (!/^https?:\/\//i.test(options.baseUrl || '')) {
      throw new RuntimeTransportError('REMOTE_BASE_URL_INVALID', '远程传输必须显式提供 http(s):// baseUrl')
    }
    const baseUrl = options.baseUrl.replace(/\/$/, '')
    super({ ...options, baseUrl, useServerErrorCode: true })
    this.remoteOptions = { ...options, baseUrl, useServerErrorCode: true }
  }

  override async connect(): Promise<void> {
    this.closed = false
    await super.connect()
  }

  /** 订阅会话运行时事件（首次订阅自动建立 WS 并回放历史游标之后的缺口）。 */
  onEvent(sessionId: string, listener: (event: RuntimeRemoteEvent) => void): () => void {
    this.closed = false
    let stream = this.streams.get(sessionId)
    if (!stream) {
      stream = {
        listeners: new Set(), socket: null, cursorSeq: 0, seenIds: new Set(),
        buffering: true, liveBuffer: [], reconnectTimer: null, attempt: 0, generation: 0, closed: false,
      }
      this.streams.set(sessionId, stream)
      void this.openStreamSocket(sessionId, stream)
    }
    stream.listeners.add(listener)
    return () => {
      stream.listeners.delete(listener)
      if (stream.listeners.size === 0) this.teardownStream(sessionId, stream)
    }
  }

  private async resolveRemoteToken(): Promise<string | undefined> {
    const opts = this.remoteOptions
    const provider = opts.getToken ?? (opts.fetchImpl ? undefined : defaultTokenProvider)
    return opts.token ?? (provider ? await provider() : undefined)
  }

  private wsUrlFor(sessionId: string): string {
    const base = new URL(this.remoteOptions.baseUrl)
    base.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:'
    const prefix = base.pathname.replace(/\/$/, '')
    const apiPrefix = prefix.endsWith('/api') ? prefix.slice(0, -4) : prefix
    return `${base.origin}${apiPrefix}/ws/chat/${encodeURIComponent(sessionId)}`
  }

  private async openStreamSocket(sessionId: string, stream: RemoteSessionStream): Promise<void> {
    if (this.closed || stream.closed) return
    if (stream.reconnectTimer) { clearTimeout(stream.reconnectTimer); stream.reconnectTimer = null }
    const gen = ++stream.generation
    const token = await this.resolveRemoteToken()
    if (this.closed || stream.closed || gen !== stream.generation) return
    const factory = this.remoteOptions.webSocketFactory ?? ((url: string, protocols?: string[]) => new WebSocket(url, protocols) as unknown as WebSocketLike)
    const socket = factory(this.wsUrlFor(sessionId), token ? [token] : [])
    stream.socket = socket
    stream.buffering = true

    socket.onopen = () => {
      if (stream.closed || this.closed || gen !== stream.generation) return
      stream.attempt = 0
      void this.resyncStream(sessionId, stream, gen)
    }
    socket.onmessage = (event) => {
      if (stream.closed || this.closed || gen !== stream.generation) return
      const item = parseRemoteEvent(event?.data ?? (event as { data?: unknown })?.data)
      if (!item) return
      if (stream.buffering) {
        stream.liveBuffer.push(item)
        return
      }
      this.deliverRemoteEvents(stream, [item])
    }
    const onDead = () => {
      if (stream.closed || this.closed || gen !== stream.generation) return
      if (stream.socket === socket) stream.socket = null
      this.scheduleStreamReconnect(sessionId, stream)
    }
    socket.onerror = onDead
    socket.onclose = onDead
  }

  private scheduleStreamReconnect(sessionId: string, stream: RemoteSessionStream): void {
    if (stream.closed || this.closed) return
    stream.buffering = true
    stream.liveBuffer = []
    if (this.remoteOptions.autoReconnect === false || stream.reconnectTimer) return
    const base = this.remoteOptions.reconnectDelayMs ?? 500
    const delay = base * Math.min(2 ** stream.attempt, 8)
    stream.attempt += 1
    stream.reconnectTimer = setTimeout(() => {
      stream.reconnectTimer = null
      void this.openStreamSocket(sessionId, stream)
    }, delay)
  }

  private async resyncStream(sessionId: string, stream: RemoteSessionStream, gen: number): Promise<void> {
    const opts = this.remoteOptions
    const fetchImpl = opts.fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init))
    const token = await this.resolveRemoteToken()
    if (stream.closed || this.closed || gen !== stream.generation) return
    const params = new URLSearchParams({ after: String(stream.cursorSeq) })
    if (stream.epoch) params.set('epoch', stream.epoch)
    let replayed: RuntimeRemoteEvent[] = []
    try {
      const headers: Record<string, string> = { Accept: 'application/json' }
      if (token) headers['X-Maxma-Token'] = token
      const res = await fetchImpl(`${opts.baseUrl}/runtime/${encodeURIComponent(sessionId)}/events?${params.toString()}`, { headers })
      if (res.ok) {
        const body = await res.json() as {
          events?: Array<Record<string, unknown>>
          snapshot?: { eventEpoch?: unknown; eventSeq?: unknown }
          reset?: boolean
        }
        const snapEpoch = typeof body.snapshot?.eventEpoch === 'string' ? body.snapshot.eventEpoch : undefined
        if (body.reset && snapEpoch) {
          stream.epoch = snapEpoch
          stream.cursorSeq = 0
          stream.seenIds.clear()
          stream.liveBuffer = []
        }
        replayed = (body.events ?? []).map(parseReplayEvent).filter((e): e is RuntimeRemoteEvent => e !== null)
      }
    } catch { /* 网络异常留待下次重连回放 */ }
    if (stream.closed || this.closed || gen !== stream.generation) return
    const buffered = stream.liveBuffer
    stream.liveBuffer = []
    stream.buffering = false
    this.deliverRemoteEvents(stream, [...replayed, ...buffered])
  }

  private deliverRemoteEvents(stream: RemoteSessionStream, items: RuntimeRemoteEvent[]): void {
    const sorted = [...items].sort((a, b) => a.seq - b.seq)
    for (const item of sorted) {
      const id = `${item.eventEpoch ?? stream.epoch ?? ''}:${item.seq}`
      if (stream.seenIds.has(id)) continue
      if (stream.epoch && item.eventEpoch && item.eventEpoch !== stream.epoch) continue
      if (!stream.epoch && item.eventEpoch) stream.epoch = item.eventEpoch
      stream.seenIds.add(id)
      if (item.seq > stream.cursorSeq) stream.cursorSeq = item.seq
      if (stream.seenIds.size > 4000) {
        const oldest = stream.seenIds.values().next().value
        if (oldest !== undefined) stream.seenIds.delete(oldest)
      }
      for (const listener of stream.listeners) {
        try { listener(item) } catch { /* 订阅方异常不阻断流 */ }
      }
    }
  }

  private teardownStream(sessionId: string, stream: RemoteSessionStream): void {
    stream.closed = true
    stream.generation += 1
    if (stream.reconnectTimer) { clearTimeout(stream.reconnectTimer); stream.reconnectTimer = null }
    const socket = stream.socket
    stream.socket = null
    if (socket) {
      socket.onopen = null
      socket.onmessage = null
      socket.onerror = null
      socket.onclose = null
      try { socket.close(1000, 'unsubscribe') } catch { /* ignore */ }
    }
    if (this.streams.get(sessionId) === stream) this.streams.delete(sessionId)
  }

  override async close(): Promise<void> {
    this.closed = true
    for (const [sessionId, stream] of this.streams) this.teardownStream(sessionId, stream)
    this.streams.clear()
    await super.close()
  }
}

function parseReplayEvent(raw: Record<string, unknown>): RuntimeRemoteEvent | null {
  const seq = Number(raw.seq)
  if (!Number.isFinite(seq)) return null
  const eventEpoch = typeof raw.eventEpoch === 'string' ? raw.eventEpoch : undefined
  return {
    type: String(raw.type ?? 'unknown'),
    ...(raw.payload !== undefined ? { payload: raw.payload } : {}),
    seq,
    ...(eventEpoch ? { eventEpoch } : {}),
    raw,
  }
}

function parseRemoteEvent(data: unknown): RuntimeRemoteEvent | null {
  try {
    const parsed = JSON.parse(typeof data === 'string' ? data : String(data)) as Record<string, unknown> | null
    if (!parsed || typeof parsed !== 'object') return null
    const rt = (parsed.runtime && typeof parsed.runtime === 'object' ? parsed.runtime : null) as { seq?: unknown; eventEpoch?: unknown } | null
    const seq = Number(rt?.seq ?? parsed.seq)
    if (!Number.isFinite(seq)) return null
    const eventEpoch = typeof rt?.eventEpoch === 'string' ? rt.eventEpoch
      : typeof parsed.eventEpoch === 'string' ? parsed.eventEpoch : undefined
    return {
      type: String(parsed.type ?? 'unknown'),
      ...(parsed.payload !== undefined ? { payload: parsed.payload } : {}),
      seq,
      ...(eventEpoch ? { eventEpoch } : {}),
      raw: parsed,
    }
  } catch {
    return null
  }
}

export interface WebSocketLike {
  readyState: number
  onopen: ((event?: unknown) => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: ((event?: unknown) => void) | null
  onclose: ((event?: unknown) => void) | null
  send(data: string): void
  close(code?: number, reason?: string): void
}

type WebSocketFactory = (url: string) => WebSocketLike

export interface WebSocketTransportOptions {
  url: string
  webSocketFactory?: WebSocketFactory
  timeoutMs?: number
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/** WebSocket 传输：requestId 关联 Promise，超时或断连拒绝所有挂起请求。 */
export class WebSocketRuntimeTransport implements RuntimeTransport {
  readonly kind = 'websocket' as const
  private readonly url: string
  private readonly timeoutMs: number
  private readonly factory: WebSocketFactory
  private socket: WebSocketLike | null = null
  private connectPromise: Promise<void> | null = null
  private pending = new Map<string, PendingRequest>()
  private seq = 0

  constructor(options: WebSocketTransportOptions) {
    this.url = options.url
    this.timeoutMs = options.timeoutMs ?? 10_000
    this.factory = options.webSocketFactory ?? ((url) => new WebSocket(url) as unknown as WebSocketLike)
  }

  connect(): Promise<void> {
    if (this.socket && this.socket.readyState === 1) return Promise.resolve()
    if (this.connectPromise) return this.connectPromise
    this.connectPromise = new Promise<void>((resolve, reject) => {
      let settled = false
      const socket = this.factory(this.url)
      this.socket = socket
      socket.onopen = () => {
        settled = true
        this.connectPromise = null
        resolve()
      }
      socket.onerror = () => {
        if (settled) return
        settled = true
        this.connectPromise = null
        reject(new RuntimeTransportError('WS_CONNECT_FAILED', `WebSocket 连接失败：${this.url}`))
      }
      socket.onclose = () => {
        this.socket = null
        if (!settled) {
          settled = true
          this.connectPromise = null
          reject(new RuntimeTransportError('WS_CLOSED_BEFORE_OPEN', 'WebSocket 在连接建立前关闭'))
        }
        this.rejectPending('WS_CLOSED', 'WebSocket 连接已断开')
      }
      socket.onmessage = (event) => this.handleMessage(event.data)
    })
    return this.connectPromise
  }

  private handleMessage(data: unknown): void {
    let message: { id?: unknown; result?: unknown; error?: unknown }
    try {
      message = JSON.parse(typeof data === 'string' ? data : String(data))
    } catch {
      return
    }
    if (!message || typeof message.id !== 'string') return
    const pending = this.pending.get(message.id)
    if (!pending) return
    this.pending.delete(message.id)
    clearTimeout(pending.timer)
    if (message.error) {
      const errMsg = typeof message.error === 'string' ? message.error
        : String((message.error as { message?: unknown }).message ?? '远端调用失败')
      pending.reject(new RuntimeTransportError('REMOTE_RPC_ERROR', errMsg, message.error))
    } else {
      pending.resolve(message.result)
    }
  }

  private rejectPending(code: string, message: string): void {
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(new RuntimeTransportError(code, message))
    }
    this.pending.clear()
  }

  async send(method: string, payload: unknown): Promise<unknown> {
    if (!this.socket || this.socket.readyState !== 1) await this.connect()
    const socket = this.socket
    if (!socket || socket.readyState !== 1) throw new RuntimeTransportError('WS_NOT_CONNECTED', 'WebSocket 未连接')
    const id = `rt_${Date.now()}_${++this.seq}`
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new RuntimeTransportError('WS_REQUEST_TIMEOUT', `请求超时：${method}`))
      }, this.timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      socket.send(JSON.stringify({ id, method, payload: payload ?? {} }))
    })
  }

  async close(): Promise<void> {
    this.rejectPending('TRANSPORT_CLOSED', '传输已关闭')
    const socket = this.socket
    this.socket = null
    this.connectPromise = null
    if (socket) {
      socket.onclose = null
      socket.close(1000, 'client close')
    }
  }
}

/** 按当前环境选择默认本地进程传输：优先桌面 Supervisor IPC，回退回环 HTTP。 */
export function createDefaultProcessTransport(): RuntimeTransport {
  if (readSupervisorBridge()) return new LocalIpcTransport()
  return new LoopbackHttpTransport()
}

export async function fetchProcessHealth(transport: RuntimeTransport): Promise<ProcessHealth[]> {
  const result = await transport.send(PROCESS_TRANSPORT_METHODS.getHealth, {})
  const list = Array.isArray(result) ? result : (result as { processes?: unknown } | null)?.processes
  return Array.isArray(list) ? (list as ProcessHealth[]) : []
}

export async function restartRuntimeProcess(transport: RuntimeTransport, name: ProcessName, sessionId?: string): Promise<ProcessHealth | undefined> {
  const result = await transport.send(PROCESS_TRANSPORT_METHODS.restart, { name, ...(sessionId ? { sessionId } : {}) })
  const record = result as { process?: ProcessHealth; processes?: ProcessHealth[] } | null
  if (record?.process) return record.process
  if (Array.isArray(record?.processes)) return record.processes.find((item) => item.name === name)
  return undefined
}
