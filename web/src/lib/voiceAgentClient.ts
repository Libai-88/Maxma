import { ensureTokenLoaded, getToken } from '@/api'
import { getApiBase, getWsBase } from '@/utils/env'

/** 纯状态机：处理服务端下行 WS 帧，只产出可朗读的正文 token/answer（绝不朗读 thinking）。 */
export interface AgentStreamState {
  active: boolean
  buf: string
  emittedAny: boolean
}

export interface ParsedAgentFrame {
  delta?: string
  fullText?: string
  finished?: boolean
  error?: { code: string; message: string }
}

export function parseVoiceAgentFrame(state: AgentStreamState, msg: unknown): ParsedAgentFrame | null {
  if (!state.active || !msg || typeof msg !== 'object') return null
  const m = msg as { type?: string; payload?: Record<string, unknown> }
  const p = m.payload && typeof m.payload === 'object' ? m.payload : {}
  if (m.type === 'token') {
    const delta = typeof p.token === 'string' ? p.token : ''
    if (!delta) return null
    state.buf += delta
    state.emittedAny = true
    return { delta, fullText: state.buf }
  }
  if (m.type === 'answer') {
    const content = typeof p.content === 'string' ? p.content : ''
    if (content && content !== state.buf) {
      const delta = content.startsWith(state.buf) ? content.slice(state.buf.length) : ''
      state.buf = content
      state.emittedAny = true
      return delta ? { delta, fullText: state.buf } : { fullText: state.buf }
    }
    return null
  }
  if (m.type === 'done') {
    state.active = false
    return { finished: true, fullText: state.buf }
  }
  if (m.type === 'error') {
    const code = String(p.code || 'AGENT_ERROR')
    const message = String(p.message || '语音模型调用失败')
    if (code === 'BUSY') return { error: { code, message } } // BUSY 不立刻关闭流，由调用方重试处理
    state.active = false
    return { error: { code, message } }
  }
  return null
}

export interface VoiceAgentClientOptions {
  onDelta: (fullText: string, delta: string) => void
  onDone: (fullText: string) => void
  onError: (message: string) => void
  fetchImpl?: typeof fetch
  wsFactory?: (url: string, protocols: string[]) => WebSocket
  baseHttp?: string
  baseWs?: string
  getTokenFn?: () => Promise<string>
}

interface ActiveTurn {
  seq: number
  state: AgentStreamState
  resolve: (text: string) => void
  reject: (err: Error & { code?: string; streamedAny?: boolean }) => void
}

/** 独立 desktop-voice 会话的轻量 WS 客户端：复用一条连接与固定工具前缀缓存，打断/停止可即时取消。 */
export class VoiceAgentClient {
  private opts: VoiceAgentClientOptions
  private sessionId = ''
  private ws: WebSocket | null = null
  private opening: Promise<WebSocket> | null = null
  private activeTurn: ActiveTurn | null = null
  private seq = 0
  private closed = false

  constructor(opts: VoiceAgentClientOptions) {
    this.opts = opts
  }

  getSessionId(): string {
    return this.sessionId
  }

  private async authToken(): Promise<string> {
    if (this.opts.getTokenFn) return this.opts.getTokenFn()
    await ensureTokenLoaded()
    return getToken()
  }

  private async ensureReady(): Promise<WebSocket> {
    if (this.closed) throw new Error('语音会话客户端已关闭')
    if (this.sessionId && this.ws && this.ws.readyState === WebSocket.OPEN) return this.ws
    if (this.opening) return this.opening
    this.opening = (async () => {
      const token = await this.authToken()
      const baseHttp = this.opts.baseHttp || getApiBase()
      const baseWs = this.opts.baseWs || getWsBase()
      const f = this.opts.fetchImpl || fetch
      const res = await f(`${baseHttp}/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Maxma-Token': token },
        body: JSON.stringify({ runtime_mode: 'desktop-voice' }),
      })
      if (!res.ok) throw new Error(`创建语音专用会话失败 HTTP ${res.status}`)
      const data = (await res.json()) as { session_id?: string }
      if (!data.session_id) throw new Error('创建语音专用会话未返回 session_id')
      this.sessionId = data.session_id

      const ws = (this.opts.wsFactory || ((u: string, pr: string[]) => new WebSocket(u, pr)))(`${baseWs}/ws/chat/${this.sessionId}`, [token])
      this.ws = ws
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('语音专用会话 WS 连接超时')), 15_000)
        ws.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
        ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('语音专用会话 WS 握手失败')) }, { once: true })
      })
      ws.addEventListener('message', (ev: MessageEvent) => {
        let msg: unknown
        try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)) } catch { return }
        this.handleFrame(msg)
      })
      ws.addEventListener('close', () => {
        if (this.ws === ws) { this.ws = null; this.sessionId = '' }
      })
      return ws
    })().finally(() => { this.opening = null })
    return this.opening
  }

  private handleFrame(msg: unknown): void {
    const turn = this.activeTurn
    if (!turn || this.closed) return
    const parsed = parseVoiceAgentFrame(turn.state, msg)
    if (!parsed) return
    if (parsed.delta) this.opts.onDelta(parsed.fullText || turn.state.buf, parsed.delta)
    if (parsed.error) {
      if (turn.state.active === false || parsed.error.code !== 'BUSY') {
        this.activeTurn = null
        const err = Object.assign(new Error(parsed.error.message), { code: parsed.error.code, streamedAny: turn.state.emittedAny }) as Error & { code?: string; streamedAny?: boolean }
        turn.reject(err)
        if (parsed.error.code !== 'BUSY') this.opts.onError(parsed.error.message)
      }
      return
    }
    if (parsed.finished) {
      this.activeTurn = null
      this.opts.onDone(parsed.fullText ?? turn.state.buf)
      turn.resolve(parsed.fullText ?? turn.state.buf)
    }
  }

  private async sendOnce(text: string, providerId?: string, modelName?: string): Promise<string> {
    const ws = await this.ensureReady()
    if (this.closed) throw new Error('语音会话客户端已关闭')
    const seq = ++this.seq
    const id = `vt-${Date.now().toString(36)}-${seq}`
    return new Promise<string>((resolve, reject) => {
      this.activeTurn = { seq, state: { active: true, buf: '', emittedAny: false }, resolve, reject }
      try {
        ws.send(JSON.stringify({
          type: 'chat',
          payload: {
            message: text,
            turn_id: id,
            client_msg_id: id,
            ...(providerId ? { provider_id: providerId } : {}),
            ...(modelName ? { model_name: modelName } : {}),
            auto_approve: true,
          },
        }))
      } catch (e) {
        this.activeTurn = null
        reject(e instanceof Error ? e : new Error(String(e)))
      }
    })
  }

  /** 发送一轮语音指令；遇 BUSY（上一轮取消尚未收尾）自动短暂等待重试一次。 */
  async sendTurn(text: string, providerId?: string, modelName?: string): Promise<string> {
    if (this.activeTurn) this.cancel()
    try {
      return await this.sendOnce(text, providerId, modelName)
    } catch (err) {
      const e = err as Error & { code?: string; streamedAny?: boolean }
      if (e.code === 'BUSY' && !e.streamedAny && !this.closed) {
        await new Promise((r) => setTimeout(r, 220))
        if (this.closed) throw err
        return this.sendOnce(text, providerId, modelName)
      }
      throw err
    }
  }

  cancel(): void {
    const turn = this.activeTurn
    this.activeTurn = null
    if (turn) {
      turn.state.active = false
      turn.reject(Object.assign(new Error('语音轮次已取消'), { code: 'cancelled', cancelled: true, streamedAny: turn.state.emittedAny }))
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try { this.ws.send(JSON.stringify({ type: 'cancel', payload: {} })) } catch { /* socket 已关闭 */ }
    }
  }

  close(): void {
    this.closed = true
    this.activeTurn = null
    try { this.ws?.close() } catch { /* socket 已关闭 */ }
    this.ws = null
  }
}
