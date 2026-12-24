import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test'
import { resetToken } from '@/api'
import { createSessionsApi } from '@/api/sessions'
import { connectSession, ensureConnected } from '@/hooks/chat/sessionConnection'
import { disconnectSession, getChatStore, getOrCreateChannel } from '@/hooks/chat/turnStore'
import { loadActiveDeckId, saveActiveDeckId } from '@/lib/deckStorage'
import { useSessionRuntimeStore } from '@/stores/sessionRuntime'

const storage = new Map<string, string>()
const globals = new Map<string, PropertyDescriptor | undefined>()
const canvasKey = (sid: string) => `maxmahere.design-canvas.v1:${sid}`
const deckId = 'sample-deck'

class TestSocket {
  static OPEN = 1
  static CONNECTING = 0
  readyState = TestSocket.OPEN
  close() {}
}

beforeEach(() => {
  const browser = Object.assign(new EventTarget(), { location: { protocol: 'http:', host: 'localhost' } })
  const local = {
    get length() { return storage.size },
    key: (index: number) => [...storage.keys()][index] ?? null,
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  }
  for (const [key, value] of Object.entries({
    window: browser,
    localStorage: local,
    WebSocket: TestSocket,
    fetch: async (url: string) => url === '/api/auth/token' ? Response.json({ token: 'test-token' }) : new Response(null, { status: 200 }),
  })) {
    globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
})

afterEach(() => {
  for (const [key, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else Reflect.deleteProperty(globalThis, key)
  }
  globals.clear()
  storage.clear()
  resetToken()
})

function seed(sid: string) {
  saveActiveDeckId(sid, deckId)
  storage.set(canvasKey(sid), '{}')
}

function expectCaches(sid: string, retained: boolean) {
  expect(loadActiveDeckId(sid)).toBe(retained ? deckId : null)
  expect(storage.has(canvasKey(sid))).toBe(retained)
}

test('REST cleanup removes both caches for single, batch and temp success only', async () => {
  const ids = { single: 'rest-single', batch: 'rest-batch', temp: 'rest-temp', untouched: 'rest-untouched' }
  for (const sid of Object.values(ids)) seed(sid)
  const api = createSessionsApi(async <T>(url: string) => {
    if (url === '/sessions/batch-delete') return { deleted: [ids.batch], count: 1 } as T
    if (url === '/sessions/clear-temp') return { deleted: [ids.temp], count: 1 } as T
    if (url === `/sessions/${ids.single}`) return { status: 'deleted' } as T
    throw new Error('not found')
  })
  await expect(api.deleteSession(ids.untouched)).rejects.toThrow('not found')
  await api.deleteSession(ids.single)
  await api.batchDeleteSessions([ids.batch, ids.untouched])
  await api.clearTempSessions()
  expectCaches(ids.single, false)
  expectCaches(ids.batch, false)
  expectCaches(ids.temp, false)
  expectCaches(ids.untouched, true)
})

test.each([false, true])('session socket scopes deletion and skips chat dispatch (receiveOnly=%s)', async (receiveOnly) => {
  const sid = crypto.randomUUID().replace(/-/g, '')
  const other = crypto.randomUUID().replace(/-/g, '')
  seed(sid)
  seed(other)
  const sink = mock(() => {})
  const channel = getOrCreateChannel(sid)
  channel.initialized = true
  try {
    await connectSession(sid, sink, receiveOnly)
    const ws = channel.ws!
    const onMessage = ws.onmessage!.bind(ws)
    const onClose = ws.onclose!.bind(ws)
    const message = (type: string, payload: unknown) => onMessage(new MessageEvent('message', {
      data: JSON.stringify({ type, payload }),
    }))
    message('session_deleted', { session_id: other })
    expectCaches(sid, true)
    expectCaches(other, true)

    channel.reconnectTimer = setTimeout(() => { throw new Error('stale reconnect timer') }, 20)
    message('session_deleted', { session_id: sid })
    expect(channel.reconnectTimer).toBeNull()
    onClose(new CloseEvent('close', { code: 1006 }))
    expect(channel.reconnectTimer).toBeNull()
    message('hello', { runtime_protocol_version: 1 })
    message('runtime_state', {})
    ensureConnected(sid, sink, receiveOnly)
    await connectSession(sid, sink, receiveOnly)
    expect(getChatStore().channels.has(sid)).toBe(false)
    expect(useSessionRuntimeStore.getState().isDeleted(sid)).toBe(true)
    expectCaches(sid, false)
    expectCaches(other, true)
    expect(sink).not.toHaveBeenCalled()
  } finally {
    disconnectSession(sid)
  }
})

test.each([404, 503])('terminal deletion stops pending replay retries (HTTP %d)', async (status) => {
  const sid = crypto.randomUUID().replace(/-/g, '')
  const store = useSessionRuntimeStore.getState()
  const channel = getOrCreateChannel(sid)
  channel.initialized = true
  const warn = spyOn(console, 'warn')
  const originalFetch = globalThis.fetch
  let respond!: (response: Response) => void
  let started!: () => void
  const startedReplay = new Promise<void>(resolve => { started = resolve })
  const response = new Promise<Response>(resolve => { respond = resolve })
  let requests = 0
  globalThis.fetch = ((url: RequestInfo | URL, options?: RequestInit) => {
    if (!String(url).startsWith(`/api/runtime/${sid}/events?`)) return originalFetch(url, options)
    requests++
    started()
    return response
  }) as typeof fetch
  try {
    await connectSession(sid, mock(() => {}), true)
    const recovery = store.recover(sid)
    const joined = store.recover(sid)
    store.hint(sid, { seq: 1 })
    await startedReplay
    channel.ws!.onmessage!(new MessageEvent('message', {
      data: JSON.stringify({ type: 'session_deleted', payload: { session_id: sid } }),
    }))
    const detail = status === 404 ? `会话不存在：${sid}` : 'runtime unavailable'
    const settled = Promise.allSettled([recovery, joined])
    respond(Response.json({ detail }, { status }))
    expect((await settled).map((result) => result.status)).toEqual(status === 404
      ? ['fulfilled', 'fulfilled'] : ['rejected', 'rejected'])
    store.refresh(sid)
    await store.recover(sid)
    await Bun.sleep(5)
    expect(requests).toBe(1)
    if (status === 404) expect(warn).not.toHaveBeenCalled()
    else expect(warn).toHaveBeenCalledWith(`[api] /runtime/${sid}/events?after=0 detail:`, detail)
    const state = useSessionRuntimeStore.getState()
    expect(state.recoveryErrors.has(sid)).toBe(false)
    expect(state.recovering.has(sid)).toBe(false)
    expect(state.snapshots.has(sid)).toBe(false)
  } finally {
    warn.mockRestore()
    disconnectSession(sid)
  }
})

test.each([404, 503])('unexpected runtime HTTP %d still rejects and logs', async (status) => {
  const sid = crypto.randomUUID().replace(/-/g, '')
  const store = useSessionRuntimeStore.getState()
  const warn = spyOn(console, 'warn')
  const originalFetch = globalThis.fetch
  globalThis.fetch = ((url: RequestInfo | URL, options?: RequestInit) => String(url).startsWith('/api/runtime/')
    ? Promise.resolve(Response.json({ detail: 'runtime recovery failed' }, { status }))
    : originalFetch(url, options)) as typeof fetch
  try {
    await expect(store.recover(sid)).rejects.toMatchObject({ status })
    expect(warn).toHaveBeenCalledWith(`[api] /runtime/${sid}/events?after=0 detail:`, 'runtime recovery failed')
    expect(useSessionRuntimeStore.getState().recoveryErrors.has(sid)).toBe(true)
  } finally {
    warn.mockRestore()
    store.clear(sid)
  }
})
