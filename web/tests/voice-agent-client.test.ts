import { describe, expect, test } from 'bun:test'
import { VoiceAgentClient } from '../src/lib/voiceAgentClient'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

class FakeWs {
  readyState = 0
  sent: string[] = []
  listeners: Record<string, Array<(ev: unknown) => void>> = {}
  onSend?: (raw: string) => void

  addEventListener(type: string, fn: (ev: unknown) => void) {
    ;(this.listeners[type] ||= []).push(fn)
  }
  emit(type: string, ev: unknown = {}) {
    for (const fn of this.listeners[type] || []) fn(ev)
  }
  frame(obj: unknown) {
    this.emit('message', { data: JSON.stringify(obj) })
  }
  send(raw: string) {
    this.sent.push(String(raw))
    this.onSend?.(String(raw))
  }
  close() {
    if (this.readyState === 3) return
    this.readyState = 3
    this.emit('close', { code: 1000 })
  }
  chatCount(): number {
    return this.sent.filter((s) => (JSON.parse(s) as { type?: string }).type === 'chat').length
  }
}

function makeHarness(onSendFactory: (ws: FakeWs, getCount: () => number) => (raw: string) => void, idleTimeoutMs?: number) {
  const sockets: FakeWs[] = []
  const fetches: Array<{ url: string; method: string }> = []
  const errors: string[] = []
  const deltas: string[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method || 'GET'
    fetches.push({ url, method })
    if (method === 'POST' && url.endsWith('/sessions')) {
      return new Response(JSON.stringify({ session_id: 'voice-sess-1' }), { status: 200 })
    }
    return new Response(JSON.stringify({ status: 'deleted' }), { status: 200 })
  }) as unknown as typeof fetch
  const client = new VoiceAgentClient({
    idleTimeoutMs,
    fetchImpl,
    baseHttp: 'http://127.0.0.1:19001',
    baseWs: 'ws://127.0.0.1:19001',
    getTokenFn: async () => 'tok',
    onDelta: (_full, d) => { deltas.push(d) },
    onDone: () => {},
    onError: (m) => { errors.push(m) },
    wsFactory: () => {
      const w = new FakeWs()
      sockets.push(w)
      if (onSendFactory) w.onSend = onSendFactory(w, () => w.chatCount())
      queueMicrotask(() => { w.readyState = 1; w.emit('open', {}) })
      return w as unknown as WebSocket
    },
  })
  return { client, sockets, fetches, errors, deltas }
}

describe('VoiceAgentClient 稳定性与资源生命周期', () => {
  test('无进展回合明确超时并取消，已提交指令不重发，后续新请求可执行', async () => {
    const h = makeHarness((ws, count) => (raw) => {
      if (JSON.parse(raw).type === 'chat' && count() === 2) {
        ws.frame({ type: 'token', payload: { token: '收到' } })
        ws.frame({ type: 'done', payload: {} })
      }
    }, 60)
    try {
      await expect(h.client.sendTurn('打开工作区')).rejects.toMatchObject({ code: 'turn_stalled', submitted: true })
      expect(h.sockets[0]!.chatCount()).toBe(1)
      expect(h.sockets[0]!.sent.filter(raw => JSON.parse(raw).type === 'cancel')).toHaveLength(1)
      expect(await h.client.sendTurn('回到本次会话')).toBe('收到')
    } finally { h.client.close() }
  })

  test('执行已提交后收到无正文错误时保留提交事实，避免重复执行', async () => {
    const h = makeHarness((ws) => (raw) => {
      if (JSON.parse(raw).type === 'chat') ws.frame({ type: 'error', payload: { code: 'UPSTREAM_ERROR', message: '网络错误' } })
    })
    try {
      await expect(h.client.sendTurn('切换窗口')).rejects.toMatchObject({ code: 'UPSTREAM_ERROR', submitted: true, streamedAny: false })
      expect(h.sockets[0]!.chatCount()).toBe(1)
    } finally { h.client.close() }
  })

  test('语音通道按句子形态给思考档位（短指令 off、复合任务 medium），模型选择照常透传', async () => {
    const h = makeHarness((ws) => () => {
      setTimeout(() => {
        ws.frame({ type: 'token', payload: { token: '好' } })
        ws.frame({ type: 'done', payload: {} })
      }, 5)
    })
    const sentThinking = async (text: string) => {
      await h.client.sendTurn(text, 'deepseek', 'deepseek-chat')
      const chat = h.sockets[0]!.sent
        .map((raw) => JSON.parse(raw) as { type?: string; payload?: Record<string, unknown> })
        .filter((f) => f.type === 'chat')
        .pop()
      return chat?.payload
    }
    // 确定性短指令：开麦就说，思考没有增量信息，仍然关档。
    const fast = await sentThinking('打开记事本')
    expect(fast?.thinking).toBe('off')
    expect(fast?.provider_id).toBe('deepseek')
    expect(fast?.model_name).toBe('deepseek-chat')
    // 跨应用 + 核对：关思考时模型选不中控件，这里必须给思考余量（VOICE-LANE）。
    const plan = await sentThinking('把群里的申请填进表格再核对一遍')
    expect(plan?.thinking).toBe('medium')
    h.client.close()
  })

  test('warmup() 开麦即提前建会握手：首句复用同一条连接，不再付出建会延迟', async () => {
    const h = makeHarness((ws) => () => {
      setTimeout(() => {
        ws.frame({ type: 'token', payload: { token: '好' } })
        ws.frame({ type: 'done', payload: {} })
      }, 5)
    })
    h.client.warmup()
    await sleep(20)
    expect(h.fetches.filter((f) => f.method === 'POST' && f.url.endsWith('/sessions')).length).toBe(1)
    expect(h.sockets.length).toBe(1)
    const res = await h.client.sendTurn('打开记事本')
    expect(res).toBe('好')
    expect(h.sockets.length).toBe(1)
    expect(h.sockets[0]!.chatCount()).toBe(1)
    h.client.close()
  })

  test('warmup() 失败静默不抛，不污染后续 sendTurn（首句会自己重试建会）', async () => {
    let calls = 0
    const sockets: FakeWs[] = []
    const client = new VoiceAgentClient({
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls++
        if (init?.method === 'POST' && String(input).endsWith('/sessions')) {
          if (calls === 1) return new Response('boom', { status: 503 })
          return new Response(JSON.stringify({ session_id: 'voice-sess-2' }), { status: 200 })
        }
        return new Response(JSON.stringify({ status: 'deleted' }), { status: 200 })
      }) as unknown as typeof fetch,
      baseHttp: 'http://127.0.0.1:19001',
      baseWs: 'ws://127.0.0.1:19001',
      getTokenFn: async () => 'tok',
      onDelta: () => {},
      onDone: () => {},
      onError: () => {},
      wsFactory: () => {
        const w = new FakeWs()
        sockets.push(w)
        w.onSend = () => {
          setTimeout(() => {
            w.frame({ type: 'token', payload: { token: '好' } })
            w.frame({ type: 'done', payload: {} })
          }, 5)
        }
        queueMicrotask(() => { w.readyState = 1; w.emit('open', {}) })
        return w as unknown as WebSocket
      },
    })
    client.warmup()
    await sleep(20)
    expect(sockets.length).toBe(0)
    const res = await client.sendTurn('打开记事本')
    expect(res).toBe('好')
    expect(calls).toBe(2)
    client.close()
  })

  test('BUSY 帧立即拒绝挂起 Promise 并按退避重试成功（原实现永久死等）', async () => {
    const h = makeHarness((ws) => {
      let replied = false
      return () => {
        if (!replied) {
          replied = true
          setTimeout(() => ws.frame({ type: 'error', payload: { code: 'BUSY', message: '上一条仍在处理' } }), 5)
        } else {
          setTimeout(() => {
            ws.frame({ type: 'token', payload: { token: '好' } })
            ws.frame({ type: 'done', payload: {} })
          }, 5)
        }
      }
    })
    const t0 = Date.now()
    const res = await h.client.sendTurn('打开记事本')
    const ms = Date.now() - t0
    expect(res).toBe('好')
    expect(h.sockets[0]!.chatCount()).toBe(2)
    expect(ms).toBeGreaterThanOrEqual(200)
    expect(ms).toBeLessThan(2000)
    expect(h.errors).toEqual([])
    h.client.close()
  })

  test('持续 BUSY 有界重试 3 次后明确 reject BUSY（不死循环、不悬挂）', async () => {
    const h = makeHarness((ws) => () => {
      setTimeout(() => ws.frame({ type: 'error', payload: { code: 'BUSY', message: 'busy' } }), 5)
    })
    await expect(h.client.sendTurn('再试一次')).rejects.toMatchObject({ code: 'BUSY' })
    expect(h.sockets[0]!.chatCount()).toBe(3)
    expect(h.errors).toEqual([])
    h.client.close()
  })

  test('close() 立即结算未完成 Promise 并调用 DELETE 释放后端专用会话', async () => {
    const h = makeHarness(() => () => { /* 服务端不回包 */ })
    const pending = h.client.sendTurn('一条会挂起的指令')
    await sleep(20)
    h.client.close()
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' })
    await sleep(40)
    expect(h.fetches.some((f) => f.method === 'DELETE' && f.url.endsWith('/sessions/voice-sess-1'))).toBe(true)
  })

  test('意外 WS 断线时结算在途 Promise，避免界面卡死在 thinking', async () => {
    const h = makeHarness(() => () => { /* 无回包 */ })
    const pending = h.client.sendTurn('断线中的指令')
    await sleep(20)
    h.sockets[0]!.close()
    await expect(pending).rejects.toMatchObject({ code: 'ws_closed', submitted: true })
    h.client.close()
  })

  test('在建立连接期间取消，旧指令不会随后发出', async () => {
    const h = makeHarness(() => () => {})
    const pending = h.client.sendTurn('旧指令')
    h.client.cancel()
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' })
    expect(h.sockets[0]?.chatCount()).toBe(0)
    h.client.close()
  })

  test('在 BUSY 退避期间取消，旧轮次不会再次发送', async () => {
    const h = makeHarness((ws) => () => {
      queueMicrotask(() => ws.frame({ type: 'error', payload: { code: 'BUSY' } }))
    })
    const pending = h.client.sendTurn('旧指令')
    await sleep(25)
    h.client.cancel()
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' })
    expect(h.sockets[0]?.chatCount()).toBe(1)
    h.client.close()
  })
})
