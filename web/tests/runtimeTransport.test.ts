import { describe, expect, test } from 'bun:test'
import {
  LocalIpcTransport,
  LoopbackHttpTransport,
  RemoteRuntimeTransport,
  WebSocketRuntimeTransport,
  fetchProcessHealth,
  restartRuntimeProcess,
  type ProcessHealth,
  type RuntimeTransport,
} from '../src/lib/runtimeTransport'

const sampleHealth: ProcessHealth[] = [
  { name: 'backend', pid: 111, status: 'ready', restartCount: 0 },
  { name: 'sidecar', pid: 111, status: 'ready', restartCount: 0 },
  { name: 'browser', pid: 222, status: 'stopped', restartCount: 1 },
  { name: 'worker', pid: 111, status: 'ready', restartCount: 0 },
]

interface MockWsSocket {
  readyState: number
  onopen: (() => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
  onerror: (() => void) | null
  onclose: (() => void) | null
  send: (data: string) => void
  close: () => void
}

function createMockWs(opts: { dropResponses?: boolean } = {}) {
  const sockets: MockWsSocket[] = []
  const factory = (_url: string): MockWsSocket => {
    const socket: MockWsSocket = {
      readyState: 0,
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      send(data: string) {
        if (opts.dropResponses) return
        const req = JSON.parse(data) as { id: string; method: string; payload: { name?: string } }
        const reply = req.method === 'supervisor.getHealth'
          ? { id: req.id, result: { processes: sampleHealth } }
          : { id: req.id, result: { ok: true, processes: sampleHealth.map((h) => h.name === req.payload.name ? { ...h, status: 'restarting' } : h) } }
        queueMicrotask(() => socket.onmessage?.({ data: JSON.stringify(reply) }))
      },
      close() {
        socket.readyState = 3
        socket.onclose?.()
      },
    }
    sockets.push(socket)
    queueMicrotask(() => { socket.readyState = 1; socket.onopen?.() })
    return socket
  }
  return { factory, sockets }
}

function makeFetchMock(calls: Array<{ url: string; init?: RequestInit }>, basePath = '/api') {
  return async (url: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url, init })
    if (url.endsWith(`${basePath}/process-health`)) {
      return new Response(JSON.stringify({ ok: true, processes: sampleHealth }), { status: 200 })
    }
    if (url.endsWith(`${basePath}/process-health/restart`)) {
      return new Response(JSON.stringify({ ok: true, processes: sampleHealth }), { status: 200 })
    }
    return new Response(JSON.stringify({ detail: 'not found' }), { status: 404 })
  }
}

describe('R16 RuntimeTransport 四类实现统一契约', () => {
  test('local-ipc 传输使用同一接口读取和重启进程', async () => {
    const calls: string[] = []
    const transport: RuntimeTransport = new LocalIpcTransport({
      getHealth: async () => { calls.push('get'); return { processes: sampleHealth } },
      restart: async (name) => { calls.push(`restart:${name}`); return { ok: true, processes: sampleHealth } },
    })
    await transport.connect()
    expect(transport.kind).toBe('local-ipc')
    expect(await fetchProcessHealth(transport)).toHaveLength(4)
    await restartRuntimeProcess(transport, 'browser')
    expect(calls).toEqual(['get', 'restart:browser'])
    await transport.close()
  })

  test('loopback-http 与 remote 通过同一接口编解码，remote 强制显式 http(s) 地址与 token', async () => {
    const httpCalls: Array<{ url: string; init?: RequestInit }> = []
    const local = new LoopbackHttpTransport({ baseUrl: '/api', token: 'tok-local', fetchImpl: makeFetchMock(httpCalls) })
    await local.connect()
    expect(local.kind).toBe('loopback-http')
    expect((await fetchProcessHealth(local))[0]!.name).toBe('backend')
    await restartRuntimeProcess(local, 'worker')
    expect(httpCalls).toHaveLength(2)
    expect((httpCalls[0]!.init?.headers as Record<string, string>)['X-Maxma-Token']).toBe('tok-local')
    await local.close()

    const remoteCalls: Array<{ url: string; init?: RequestInit }> = []
    const remote = new RemoteRuntimeTransport({
      baseUrl: 'https://remote.maxma.internal/api',
      token: 'tok-remote',
      fetchImpl: makeFetchMock(remoteCalls, '/api'),
    })
    await remote.connect()
    expect(remote.kind).toBe('remote')
    await fetchProcessHealth(remote)
    expect(remoteCalls[0]!.url).toBe('https://remote.maxma.internal/api/process-health')
    expect((remoteCalls[0]!.init?.headers as Record<string, string>)['X-Maxma-Token']).toBe('tok-remote')
    await remote.close()

    expect(() => new RemoteRuntimeTransport({ baseUrl: 'ftp://bad' })).toThrow(/http/)
  })

  test('loopback-http 透传服务端 4xx 中文错误文案', async () => {
    const t = new LoopbackHttpTransport({
      baseUrl: '/api', getToken: () => undefined,
      fetchImpl: async () => new Response(JSON.stringify({ detail: 'HTTP 回退端点仅提供状态读取' }), { status: 409 }),
    })
    await expect(fetchProcessHealth(t)).rejects.toThrow('HTTP 回退端点仅提供状态读取')
  })

  test('websocket 传输 requestId 关联、超时与 close 挂起清理', async () => {
    const mock = createMockWs()
    const ws = new WebSocketRuntimeTransport({ url: 'ws://127.0.0.1:9999/ws/runtime', webSocketFactory: mock.factory, timeoutMs: 500 })
    await ws.connect()
    expect(ws.kind).toBe('websocket')
    expect(await fetchProcessHealth(ws)).toHaveLength(4)
    await restartRuntimeProcess(ws, 'browser')
    await ws.close()

    const dropping = createMockWs({ dropResponses: true })
    const wsTimeout = new WebSocketRuntimeTransport({ url: 'ws://x/ws', webSocketFactory: dropping.factory, timeoutMs: 20 })
    await wsTimeout.connect()
    await expect(fetchProcessHealth(wsTimeout)).rejects.toThrow(/超时/)
    const pending = fetchProcessHealth(wsTimeout)
    await wsTimeout.close()
    await expect(pending).rejects.toThrow(/关闭|断开/)
  })
})
