import { expect, test } from 'bun:test'
import {
  RemoteRuntimeTransport,
  RuntimeTransportError,
  RUNTIME_TRANSPORT_METHODS,
  type RuntimeRemoteEvent,
  type WebSocketLike,
} from '../src/lib/runtimeTransport'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

class MockSocket implements WebSocketLike {
  readyState = 0
  onopen: ((event?: unknown) => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: ((event?: unknown) => void) | null = null
  onclose: ((event?: unknown) => void) | null = null
  sent: string[] = []
  closed = false
  url: string
  protocols: string[] | undefined
  constructor(url: string, protocols?: string[]) {
    this.url = url
    this.protocols = protocols
  }
  send(data: string): void { this.sent.push(data) }
  close(): void {
    if (this.closed) return
    this.closed = true
    this.readyState = 3
    this.onclose?.({})
  }
  open(): void {
    this.readyState = 1
    this.onopen?.({})
  }
  emit(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) })
  }
}

test('RemoteRuntimeTransport 六方法 HTTP 映射且透传服务端 error.code（401/403/业务码）', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const transport = new RemoteRuntimeTransport({
    baseUrl: 'http://maxma.example:8443/api',
    token: 'maxma_rt_' + 'a'.repeat(64),
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      if (url.includes('state')) return new Response(JSON.stringify({ ok: true, state: 'idle' }), { status: 200 })
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      if (body.kind === 'steer') {
        return new Response(JSON.stringify({ ok: false, error: { code: 'SCOPE_FORBIDDEN', message: '缺少权限范围：runtime:write' } }), { status: 403 })
      }
      return new Response(JSON.stringify({ ok: true, kind: body.kind }), { status: 200 })
    },
  })

  await transport.send(RUNTIME_TRANSPORT_METHODS.prompt, { sessionId: 'r 1', message: 'hi' })
  void transport.send(RUNTIME_TRANSPORT_METHODS.steer, { sessionId: 'r 1', message: 'steer' }).catch(() => undefined)
  await transport.send(RUNTIME_TRANSPORT_METHODS.cancel, { sessionId: 'r 1' })
  await transport.send(RUNTIME_TRANSPORT_METHODS.sessionState, { sessionId: 'r 1' })
  await transport.send(RUNTIME_TRANSPORT_METHODS.deckCommand, { sessionId: 'r 1', action: 'read' })
  await transport.send(RUNTIME_TRANSPORT_METHODS.canvasCommand, { sessionId: 'r 1', action: 'apply' })

  expect(calls[0]?.url).toBe('http://maxma.example:8443/api/runtime/r%201/commands')
  expect((calls[0]?.init?.headers as Record<string, string>)['X-Maxma-Token']).toContain('maxma_rt_')
  expect(calls[3]?.url).toBe('http://maxma.example:8443/api/runtime/r%201/state')

  const steerErr = (await transport.send(RUNTIME_TRANSPORT_METHODS.steer, { sessionId: 'r 1', message: 'x' }).catch((e: unknown) => e)) as RuntimeTransportError
  expect(steerErr.code).toBe('SCOPE_FORBIDDEN')

  const unauthorized = new RemoteRuntimeTransport({
    baseUrl: 'http://maxma.example/api',
    token: 'bad',
    fetchImpl: async () => new Response(JSON.stringify({ detail: 'invalid', error: { code: 'REMOTE_TOKEN_INVALID', message: 'token invalid' } }), { status: 401 }),
  })
  const err401 = (await unauthorized.send(RUNTIME_TRANSPORT_METHODS.sessionState, { sessionId: 's' }).catch((e: unknown) => e)) as RuntimeTransportError
  expect(err401.code).toBe('REMOTE_TOKEN_INVALID')
  await transport.close()
  await unauthorized.close()
})

test('RemoteRuntimeTransport WS 子协议传 token、断线重连经 after/epoch 回放补齐缺口且不乱序不重复、close 清理', async () => {
  const sockets: MockSocket[] = []
  const replayCalls: string[] = []
  let epoch = 'epoch-1'
  const history: Array<Record<string, unknown>> = [
    { type: 'runtime.started', seq: 1, eventEpoch: epoch, payload: { n: 1 } },
  ]
  const replayQueue: Array<{ events: Array<Record<string, unknown>>; reset?: boolean }> = []

  const transport = new RemoteRuntimeTransport({
    baseUrl: 'http://maxma.example/api',
    token: 'maxma_rt_' + 'b'.repeat(64),
    reconnectDelayMs: 10,
    webSocketFactory: (url, protocols) => {
      const s = new MockSocket(url, protocols)
      sockets.push(s)
      return s
    },
    fetchImpl: async (url) => {
      replayCalls.push(url)
      const queued = replayQueue.shift()
      const after = Number(new URL(url).searchParams.get('after') ?? 0)
      const events = queued ? queued.events : history.filter((e) => Number(e.seq) > after)
      return new Response(JSON.stringify({
        ok: true, events, reset: Boolean(queued?.reset),
        snapshot: { eventEpoch: epoch, eventSeq: history.length },
      }), { status: 200 })
    },
  })

  const received: number[] = []
  const unsubscribe = transport.onEvent('sess/1', (event: RuntimeRemoteEvent) => received.push(event.seq))

  for (let i = 0; i < 50 && sockets.length === 0; i++) await sleep(2)
  expect(sockets.length).toBe(1)
  const s1 = sockets[0]!
  expect(s1.protocols).toEqual(['maxma_rt_' + 'b'.repeat(64)])
  expect(s1.url).toBe('ws://maxma.example/ws/chat/sess%2F1')
  s1.open()
  // 回放尚未返回前到达的实时帧先缓冲，与回放合并排序去重
  s1.emit({ type: 'runtime.delta', payload: { n: 2 }, runtime: { eventEpoch: epoch, seq: 2 } })
  s1.emit({ type: 'runtime.delta', payload: { n: 3 }, runtime: { eventEpoch: epoch, seq: 3 } })
  history.push(
    { type: 'runtime.delta', seq: 2, eventEpoch: epoch },
    { type: 'runtime.delta', seq: 3, eventEpoch: epoch },
  )
  for (let i = 0; i < 50 && received.length < 3; i++) await sleep(2)
  expect(received).toEqual([1, 2, 3])
  expect(replayCalls[0]).toContain('after=0')

  // 断线期间服务端产生 seq 4,5（HTTP 回放源中可见），重连后按 after=3 补齐
  history.push(
    { type: 'runtime.delta', seq: 4, eventEpoch: epoch },
    { type: 'runtime.delta', seq: 5, eventEpoch: epoch },
  )
  s1.close()
  for (let i = 0; i < 100 && sockets.length < 2; i++) await sleep(5)
  expect(sockets.length).toBe(2)
  const s2 = sockets[1]!
  s2.open()
  s2.emit({ type: 'runtime.delta', runtime: { eventEpoch: epoch, seq: 5 } }) // 与回放重叠的帧必须去重
  for (let i = 0; i < 100 && received.length < 5; i++) await sleep(5)
  expect(received).toEqual([1, 2, 3, 4, 5])
  expect(replayCalls.some((u) => u.includes('after=3') && u.includes('epoch=epoch-1'))).toBe(true)

  // epoch 变更（后端重启）：reset 回放后按新 epoch 正常投递
  epoch = 'epoch-2'
  replayQueue.push({
    reset: true,
    events: [
      { type: 'runtime.started', seq: 1, eventEpoch: 'epoch-2' },
      { type: 'runtime.delta', seq: 2, eventEpoch: 'epoch-2' },
    ],
  })
  s2.close()
  for (let i = 0; i < 100 && sockets.length < 3; i++) await sleep(5)
  const s3 = sockets[2]!
  s3.open()
  for (let i = 0; i < 100 && received.length < 7; i++) await sleep(5)
  expect(received).toEqual([1, 2, 3, 4, 5, 1, 2])

  // 最后一个取消订阅或 close() 后：socket 关闭且不再重连
  unsubscribe()
  await transport.close()
  await sleep(40)
  expect(sockets.length).toBe(3)
  expect(s3.closed).toBe(true)
})
