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

export interface ProcessHealth {
  name: ProcessName
  pid?: number
  status: 'starting' | 'ready' | 'stopped' | 'failed' | 'restarting'
  startedAt?: number
  restartCount: number
  lastExitCode?: number
  lastError?: string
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
  restart: (name: string) => Promise<unknown>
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
      const name = String((payload as { name?: unknown } | null | undefined)?.name ?? '')
      return bridge.restart(name)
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
    const record = (body && typeof body === 'object' ? body : {}) as { detail?: unknown; error?: { message?: unknown } }
    const message = typeof record.error?.message === 'string' ? record.error.message
      : typeof record.detail === 'string' ? record.detail
      : `HTTP ${response.status}`
    throw new RuntimeTransportError(`HTTP_${response.status}`, message, body)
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

/** 远程传输：与回环 HTTP 共用请求编解码，但必须显式指定远端 HTTP(S) 基址，默认不启用。 */
export class RemoteRuntimeTransport extends LoopbackHttpTransport {
  override readonly kind = 'remote' as const

  constructor(options: HttpTransportOptions & { baseUrl: string }) {
    if (!/^https?:\/\//i.test(options.baseUrl || '')) {
      throw new RuntimeTransportError('REMOTE_BASE_URL_INVALID', '远程传输必须显式提供 http(s):// baseUrl')
    }
    super({ ...options, baseUrl: options.baseUrl.replace(/\/$/, '') })
  }
}

interface WebSocketLike {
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

export async function restartRuntimeProcess(transport: RuntimeTransport, name: ProcessName): Promise<ProcessHealth | undefined> {
  const result = await transport.send(PROCESS_TRANSPORT_METHODS.restart, { name })
  const record = result as { process?: ProcessHealth; processes?: ProcessHealth[] } | null
  if (record?.process) return record.process
  if (Array.isArray(record?.processes)) return record.processes.find((item) => item.name === name)
  return undefined
}
