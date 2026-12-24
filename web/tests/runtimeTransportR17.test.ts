import { expect, test } from 'bun:test'
import {
  LoopbackHttpTransport,
  RemoteRuntimeTransport,
  RUNTIME_TRANSPORT_METHODS,
  RuntimeTransportError,
} from '../src/lib/runtimeTransport'

test('统一运行时方法经 LoopbackHttpTransport 映射到 /runtime/:id/commands 与 /state', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const transport = new LoopbackHttpTransport({
    baseUrl: 'http://127.0.0.1:8123/api',
    token: 'tok-r17',
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      const body = init?.body ? JSON.parse(String(init.body)) : {}
      return new Response(JSON.stringify({ ok: true, sessionId: body.sessionId ?? 's-1', kind: body.kind, received: body }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    },
  })

  const prompt = await transport.send(RUNTIME_TRANSPORT_METHODS.prompt, {
    sessionId: 's/1', message: '统一入口', options: { thinking_level: 'high' }, sessionIdOverride: 'bad',
  }) as Record<string, unknown>
  expect(prompt.kind).toBe('prompt')
  expect(calls[0]?.url).toBe('http://127.0.0.1:8123/api/runtime/s%2F1/commands')
  expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ message: '统一入口', options: { thinking_level: 'high' }, sessionIdOverride: 'bad', kind: 'prompt' })
  expect((calls[0]?.init?.headers as Record<string, string>)['X-Maxma-Token']).toBe('tok-r17')

  await transport.send(RUNTIME_TRANSPORT_METHODS.steer, { sessionId: 's-1', message: '转向', mode: 'follow_up' })
  expect(JSON.parse(String(calls[1]?.init?.body))).toMatchObject({ kind: 'steer', mode: 'follow_up' })

  await transport.send(RUNTIME_TRANSPORT_METHODS.cancel, { sessionId: 's-1' })
  expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({ kind: 'cancel' })

  const state = await transport.send(RUNTIME_TRANSPORT_METHODS.sessionState, { sessionId: 's-1' })
  expect(calls[3]?.url).toBe('http://127.0.0.1:8123/api/runtime/s-1/state')
  expect(calls[3]?.init?.method).toBe('GET')
  expect(state).toMatchObject({ ok: true })

  await transport.send(RUNTIME_TRANSPORT_METHODS.deckCommand, { sessionId: 's-1', action: 'read', args: {} })
  expect(JSON.parse(String(calls[4]?.init?.body))).toEqual({ kind: 'deck_command', action: 'read', args: {} })

  await transport.send(RUNTIME_TRANSPORT_METHODS.canvasCommand, { sessionId: 's-1', action: 'apply', args: { operations: [] } })
  expect(JSON.parse(String(calls[5]?.init?.body))).toEqual({ kind: 'canvas_command', action: 'apply', args: { operations: [] } })
})

test('RemoteRuntimeTransport 复用统一运行时方法并在非 2xx 时抛带完整回执的 RuntimeTransportError', async () => {
  const remote = new RemoteRuntimeTransport({
    baseUrl: 'https://maxma.example.test/api',
    token: 'remote-tok',
    fetchImpl: async () => new Response(JSON.stringify({
      ok: false, sessionId: 'r-1', kind: 'steer',
      error: { code: 'NOT_RUNNING', message: '当前没有正在运行的回合可转向', retryable: true },
    }), { status: 409, headers: { 'content-type': 'application/json' } }),
  })
  const err = (await remote.send(RUNTIME_TRANSPORT_METHODS.steer, { sessionId: 'r-1', message: 'hi' }).catch((e) => e)) as RuntimeTransportError;
  expect(err).toBeInstanceOf(RuntimeTransportError)
  expect(err.details).toMatchObject({ ok: false, error: { code: 'NOT_RUNNING' } })

  await expect(remote.send(RUNTIME_TRANSPORT_METHODS.prompt, {})).rejects.toMatchObject({ code: 'SESSION_REQUIRED' })
})
