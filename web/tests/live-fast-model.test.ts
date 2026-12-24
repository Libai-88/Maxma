import { describe, expect, test } from 'bun:test'

import { parseLiveFastModel, resolveLiveSendArgs, resolveLiveSendSelection } from '../src/lib/liveFastModel'
import { parseVoiceAgentFrame, type AgentStreamState } from '../src/lib/voiceAgentClient'

describe('语音专用快模型槽位（maxma_live_fast_model）', () => {
  const current = { providerId: 'ui-provider', modelName: 'ui-model' }

  test('配置了快模型时生成 chat.send 参数传快模型 provider/model（对应 WS provider_id/model_name）', () => {
    const fastRaw = JSON.stringify({ providerId: 'fast-prov', modelName: 'fast-llm' })
    const args = resolveLiveSendArgs('帮我整理桌面窗口', fastRaw, current)
    const sent: unknown[][] = []
    const fakeChatSend = (...a: unknown[]) => { sent.push(a); return true }
    fakeChatSend(...args)
    expect(sent[0]).toEqual(['帮我整理桌面窗口', undefined, 'fast-prov', 'fast-llm'])
    const wsPayload = { provider_id: sent[0][2], model_name: sent[0][3] }
    expect(wsPayload).toEqual({ provider_id: 'fast-prov', model_name: 'fast-llm' })
  })

  test('未配置、空串或损坏 JSON 时回退当前界面选中模型，行为与原来一致', () => {
    for (const bad of [null, '', '{bad-json', '{"providerId":"only"}', '{"providerId":"  ","modelName":"m"}']) {
      const sel = resolveLiveSendSelection(bad, current)
      expect(sel).toEqual(current)
      expect(parseLiveFastModel(bad)).toBeNull()
    }
    const args = resolveLiveSendArgs('你好', null, current)
    expect(args[2]).toBe('ui-provider')
    expect(args[3]).toBe('ui-model')
  })
})

describe('语音专用会话 WS 帧解析与打断忽略', () => {
  test('只吐正文 token，不朗读 thinking/tool 事件；answer 补齐前缀差', () => {
    const st: AgentStreamState = { active: true, buf: '', emittedAny: false }
    expect(parseVoiceAgentFrame(st, { type: 'thinking', payload: { text: '内部推理不应朗读' } })).toBeNull()
    expect(parseVoiceAgentFrame(st, { type: 'tool_execution_start', payload: {} })).toBeNull()
    const f1 = parseVoiceAgentFrame(st, { type: 'token', payload: { token: '已为你' } })
    expect(f1?.delta).toBe('已为你')
    const f2 = parseVoiceAgentFrame(st, { type: 'answer', payload: { content: '已为你打开记事本。' } })
    expect(f2?.delta).toBe('打开记事本。')
    const done = parseVoiceAgentFrame(st, { type: 'done', payload: {} })
    expect(done?.finished).toBe(true)
    expect(done?.fullText).toBe('已为你打开记事本。')
  })

  test('cancel（state.active=false）后迟到的 token 全部忽略；BUSY 错误保留 code', () => {
    const st: AgentStreamState = { active: false, buf: '旧句', emittedAny: true }
    expect(parseVoiceAgentFrame(st, { type: 'token', payload: { token: '迟到字' } })).toBeNull()
    expect(st.buf).toBe('旧句')
    const st2: AgentStreamState = { active: true, buf: '', emittedAny: false }
    const busy = parseVoiceAgentFrame(st2, { type: 'error', payload: { code: 'BUSY', message: '忙' } })
    expect(busy?.error?.code).toBe('BUSY')
    expect(st2.active).toBe(true)
  })
})

describe('VoiceAgentClient.cancel 立即结算 Promise（不悬挂、不回放迟到 token）', () => {
  test('mock WS 下 cancel 后 sendTurn 以 cancelled 拒绝且迟到帧被忽略', async () => {
    const { VoiceAgentClient } = await import('../src/lib/voiceAgentClient')
    class FakeWs {
      readyState = 1
      sent: string[] = []
      listeners = new Map<string, Array<(ev: unknown) => void>>()
      addEventListener(type: string, fn: (ev: unknown) => void) { this.listeners.set(type, [...(this.listeners.get(type) || []), fn]) }
      removeEventListener() {}
      send(s: string) { this.sent.push(s) }
      close() { this.readyState = 3 }
      emit(type: string, ev: unknown = {}) { for (const fn of this.listeners.get(type) || []) fn(ev) }
    }
    let fake: FakeWs | null = null
    const deltas: string[] = []
    const client = new VoiceAgentClient({
      fetchImpl: (async () => new Response(JSON.stringify({ session_id: 'a'.repeat(32) }), { status: 200 })) as unknown as typeof fetch,
      wsFactory: () => { fake = new FakeWs(); queueMicrotask(() => fake!.emit('open')); return fake as unknown as WebSocket },
      baseHttp: 'http://mock.local/api', baseWs: 'ws://mock.local',
      getTokenFn: async () => 'tok1234567890',
      onDelta: (_f, d) => deltas.push(d), onDone: () => {}, onError: () => {},
    })
    const p = client.sendTurn('测试取消', 'fp', 'fm')
    await new Promise((r) => setTimeout(r, 30))
    fake!.emit('message', { data: JSON.stringify({ type: 'token', payload: { token: '前半句' } }) })
    client.cancel()
    await expect(Promise.race([
      p.then(() => 'resolved', (e) => ({ code: (e as { code?: string }).code })),
      new Promise((r) => setTimeout(() => r('TIMEOUT_HANG'), 500)),
    ])).resolves.toEqual({ code: 'cancelled' })
    const count = deltas.length
    fake!.emit('message', { data: JSON.stringify({ type: 'token', payload: { token: '迟到后半句' } }) })
    expect(deltas.length).toBe(count)
    client.close()
  })
})
