import { ensureTokenLoaded, getToken } from '@/api'
import { getApiBase, getWsBase } from '@/utils/env'
import { classifyVoiceTurn } from '@/lib/voice-intent-class'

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
    // 纯函数保留 BUSY 流状态标记（兼容既有纯函数契约）；真正结算 Promise 与清空 activeTurn 由 handleFrame 对一切 error 统一执行，
    // 修复此前 handleFrame 只对非 BUSY reject 导致 BUSY 帧 Promise 永久悬挂、重试代码成为死代码的根因。
    if (code !== 'BUSY') state.active = false
    return { error: { code, message } }
  }
  return null
}

export interface VoiceAgentClientOptions {
  onDelta: (fullText: string, delta: string) => void
  onDone: (fullText: string) => void
  onError: (message: string) => void
  onToolProgress?: (running: boolean, name: string) => void
  idleTimeoutMs?: number
  fetchImpl?: typeof fetch
  wsFactory?: (url: string, protocols: string[]) => WebSocket
  baseHttp?: string
  baseWs?: string
  getTokenFn?: () => Promise<string>
}

interface ActiveTurn {
  id: string
  state: AgentStreamState
  resolve: (text: string) => void
  reject: (err: Error & { code?: string; streamedAny?: boolean }) => void
  idleTimer?: ReturnType<typeof setTimeout>
}

const BUSY_RETRY_DELAYS_MS = [250, 600]
const TURN_PROGRESS = new Set(['token', 'answer', 'thinking_start', 'thinking_delta', 'thinking_end', 'tool_start', 'tool_update', 'tool_end', 'tool_error'])

/** 独立 desktop-voice 会话的轻量 WS 客户端：复用一条连接与固定工具前缀缓存，打断/停止可即时取消。 */
export class VoiceAgentClient {
  private opts: VoiceAgentClientOptions
  private sessionId = ''
  private ws: WebSocket | null = null
  private opening: Promise<WebSocket> | null = null
  private activeTurn: ActiveTurn | null = null
  private seq = 0
  private generation = 0
  private closed = false

  constructor(opts: VoiceAgentClientOptions) {
    this.opts = opts
  }

  getSessionId(): string {
    return this.sessionId
  }

  /**
   * 预热：开麦成功后立刻在后台把 desktop-voice 会话与 WS 握手建好，
   * 让用户说第一句话时不再承担「建会话 POST + WS 握手 + sidecar 会话初始化」这段固定延迟。
   * 静默失败：真正的首句发送会经 ensureReady() 再试一次，预热失败不影响任何行为。
   */
  warmup(): void {
    if (this.closed) return
    void this.ensureReady().catch(() => { /* 预热失败静默；sendTurn 时会重试 */ })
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
        signal: AbortSignal.timeout(6_000),
        headers: { 'Content-Type': 'application/json', 'X-Maxma-Token': token },
        body: JSON.stringify({ runtime_mode: 'desktop-voice' }),
      })
      if (!res.ok) throw new Error(`创建语音专用会话失败 HTTP ${res.status}`)
      const data = (await res.json()) as { session_id?: string }
      if (!data.session_id) throw new Error('创建语音专用会话未返回 session_id')
      if (this.closed) {
        this.releaseSession(data.session_id)
        throw new Error('语音会话客户端已关闭')
      }
      this.sessionId = data.session_id

      const ws = (this.opts.wsFactory || ((u: string, pr: string[]) => new WebSocket(u, pr)))(`${baseWs}/ws/chat/${this.sessionId}`, [token])
      this.ws = ws
      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('语音专用会话 WS 连接超时')), 5_000)
          ws.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
          ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('语音专用会话 WS 握手失败')) }, { once: true })
          ws.addEventListener('close', () => { clearTimeout(timer); reject(new Error('语音专用会话握手时断开')) }, { once: true })
        })
      } catch (error) {
        if (this.ws === ws) {
          this.ws = null
          this.sessionId = ''
          try { ws.close() } catch { /* 已断开 */ }
          this.releaseSession(data.session_id)
        }
        throw error
      }
      ws.addEventListener('message', (ev: MessageEvent) => {
        if (this.ws !== ws) return
        let msg: unknown
        try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)) } catch { return }
        this.handleFrame(msg)
      })
      ws.addEventListener('close', () => {
        if (this.ws !== ws) return
        this.ws = null
        this.sessionId = ''
        // 意外断线必须结算挂起中的回合 Promise，不能让语音状态卡死在 thinking/speaking。
        this.rejectActiveOnDisconnect()
      })
      return ws
    })().finally(() => { this.opening = null })
    return this.opening
  }

  private resetIdleDeadline(turn: ActiveTurn): void {
    clearTimeout(turn.idleTimer)
    turn.idleTimer = setTimeout(() => {
      if (this.activeTurn !== turn) return
      this.activeTurn = null
      turn.state.active = false
      try { this.ws?.send(JSON.stringify({ type: 'cancel', payload: {} })) } catch { /* 已断开 */ }
      turn.reject(Object.assign(new Error('本轮语音指令长时间没有进展，请先确认操作状态再重试'), {
        code: 'turn_stalled', submitted: true, streamedAny: turn.state.emittedAny,
      }))
    }, this.opts.idleTimeoutMs ?? 40_000)
  }

  private rejectActiveOnDisconnect(): void {
    if (this.closed) return
    const turn = this.activeTurn
    if (!turn) return
    this.activeTurn = null
    clearTimeout(turn.idleTimer)
    turn.state.active = false
    turn.reject(Object.assign(new Error('语音连接已断开，上一条指令的执行结果未知'), {
      code: 'ws_closed', submitted: true, streamedAny: turn.state.emittedAny,
    }))
  }

  private handleFrame(msg: unknown): void {
    const turn = this.activeTurn
    if (!turn || this.closed) return
    const frame = msg as { type?: string; payload?: { turn_id?: unknown; tool_name?: unknown } } | null
    const id = frame?.payload?.turn_id
    if (typeof id === 'string' && id !== turn.id) return
    const type = frame?.type || ''
    if (TURN_PROGRESS.has(type)) this.resetIdleDeadline(turn)
    if (type === 'tool_start' || type === 'tool_end' || type === 'tool_error') {
      this.opts.onToolProgress?.(type === 'tool_start', String(frame?.payload?.tool_name || ''))
    }
    const parsed = parseVoiceAgentFrame(turn.state, msg)
    if (!parsed) return
    if (parsed.delta) this.opts.onDelta(parsed.fullText || turn.state.buf, parsed.delta)
    if (parsed.error) {
      this.activeTurn = null
      clearTimeout(turn.idleTimer)
      const err = Object.assign(new Error(parsed.error.message), {
        code: parsed.error.code, submitted: parsed.error.code !== 'BUSY', streamedAny: turn.state.emittedAny,
      })
      turn.reject(err)
      if (parsed.error.code !== 'BUSY') this.opts.onError(parsed.error.message)
      return
    }
    if (parsed.finished) {
      this.activeTurn = null
      clearTimeout(turn.idleTimer)
      this.opts.onDone(parsed.fullText ?? turn.state.buf)
      turn.resolve(parsed.fullText ?? turn.state.buf)
    }
  }

  private assertCurrent(generation: number): void {
    if (this.closed || generation !== this.generation) {
      throw Object.assign(new Error('语音轮次已取消'), { code: 'cancelled', cancelled: true })
    }
  }

  private async sendOnce(generation: number, text: string, providerId?: string, modelName?: string): Promise<string> {
    this.assertCurrent(generation)
    const ws = await this.ensureReady()
    this.assertCurrent(generation)
    const seq = ++this.seq
    const id = `vt-${Date.now().toString(36)}-${seq}`
    return new Promise<string>((resolve, reject) => {
      const turn: ActiveTurn = { id, state: { active: true, buf: '', emittedAny: false }, resolve, reject }
      this.activeTurn = turn
      this.resetIdleDeadline(turn)
      try {
        ws.send(JSON.stringify({
          type: 'chat',
          payload: {
            message: text,
            turn_id: id,
            client_msg_id: id,
            ...(providerId ? { provider_id: providerId } : {}),
            ...(modelName ? { model_name: modelName } : {}),
            // VOICE-LANE：思考档位按这一句的形态给，不再恒定 off。
            // 恒定 off 的代价是模型在控件表里选不中目标（跨应用、要校验的任务基本做不了），
            // 省下来的首字延迟还不够它多试错两轮的。判定见 lib/voice-intent-class.ts：
            // 确定性短指令仍走 off（开麦就说，零思考），复合/校验/跨应用给 medium，
            // 其余默认 minimal。后端读 payload.thinking → pi setThinkingLevel，不支持思考的模型由 sidecar 归一化。
            thinking: classifyVoiceTurn(text).thinking,
            auto_approve: true,
          },
        }))
      } catch (e) {
        this.activeTurn = null
        clearTimeout(turn.idleTimer)
        reject(e instanceof Error ? e : new Error(String(e)))
      }
    })
  }

  /** 发送一轮语音指令；遇 BUSY（上一轮取消尚未收尾）按退避间隔有界重试，绝不无限等待或串入主聊天。 */
  async sendTurn(text: string, providerId?: string, modelName?: string): Promise<string> {
    if (this.activeTurn) this.cancel()
    const generation = ++this.generation
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.sendOnce(generation, text, providerId, modelName)
      } catch (err) {
        this.assertCurrent(generation)
        const e = err as Error & { code?: string; streamedAny?: boolean }
        const delay = BUSY_RETRY_DELAYS_MS[attempt]
        if (e.code !== 'BUSY' || delay === undefined || e.streamedAny || this.closed) throw err
        await new Promise((r) => setTimeout(r, delay))
        if (this.closed) throw err
      }
    }
  }

  cancel(): void {
    ++this.generation
    const turn = this.activeTurn
    this.activeTurn = null
    if (turn) {
      clearTimeout(turn.idleTimer)
      turn.state.active = false
      turn.reject(Object.assign(new Error('语音轮次已取消'), { code: 'cancelled', cancelled: true, streamedAny: turn.state.emittedAny }))
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try { this.ws.send(JSON.stringify({ type: 'cancel', payload: {} })) } catch { /* socket 已关闭 */ }
    }
  }

  close(): void {
    if (this.closed) return
    this.cancel()
    this.closed = true
    const sid = this.sessionId
    this.sessionId = ''
    try { this.ws?.close() } catch { /* socket 已关闭 */ }
    this.ws = null
    if (sid) this.releaseSession(sid)
  }

  private releaseSession(sid: string): void {
    const f = this.opts.fetchImpl || fetch
    const baseHttp = this.opts.baseHttp || getApiBase()
    void this.authToken()
      .then((token) => f(`${baseHttp}/sessions/${sid}`, {
        method: 'DELETE',
        headers: { 'X-Maxma-Token': token },
        signal: AbortSignal.timeout(5_000),
      }))
      .catch(() => { /* 后端会话稍后由会话淘汰兜底回收 */ })
  }
}
