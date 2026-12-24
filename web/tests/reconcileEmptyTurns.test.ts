import { afterEach, expect, test } from 'bun:test'
import { api } from '../src/api'
import { reconcileTurnsWithBackend } from '../src/hooks/chat/turnStore'
import { useChatStore } from '../src/stores/chat'
import type { SessionChannel } from '../src/stores/chat'

const originalGetMessages = api.getMessages
afterEach(() => { api.getMessages = originalGetMessages })

function makeChannel(turns: unknown[] = [], overrides: Record<string, unknown> = {}): SessionChannel {
  return {
    turns,
    isStreaming: false,
    isAwaitingUser: false,
    currentTurn: null,
    historyHasMore: false,
    historyBefore: null,
    ...overrides,
  } as unknown as SessionChannel
}

test('本地空轮次缓存时 reconcileTurnsWithBackend 从后端拉取消息并触发 store 通知', async () => {
  const sid = 'reconcile-empty-local-r17'
  let calls = 0
  api.getMessages = (async () => {
    calls++
    return {
      session_id: sid,
      messages: [
        { role: 'human', content: '请回复四个字：入口畅通' },
        { role: 'ai', content: '入口畅通' },
      ],
      total: 2,
      start_index: 0,
      has_more: false,
      source: 'sidecar',
    }
  }) as unknown as typeof api.getMessages

  const ch = makeChannel([])
  let notified = 0
  const unsub = useChatStore.subscribe(() => { notified++ })
  try {
    await reconcileTurnsWithBackend(sid, ch)
    await new Promise((r) => setTimeout(r, 20))
  } finally {
    unsub()
  }
  expect(calls).toBe(1)
  expect(ch.turns.length).toBe(1)
  expect(ch.turns[0]?.userMessage).toContain('入口畅通')
  expect(ch.turns[0]?.finalAnswer).toContain('入口畅通')
  expect(notified).toBeGreaterThan(0)
})

test('流式进行中仍受空闲守卫保护，不因空本地缓存覆盖当前轮次', async () => {
  let calls = 0
  api.getMessages = (async () => { calls++; return { session_id: 's', messages: [], total: 0, source: 'sidecar' } }) as unknown as typeof api.getMessages
  const ch = makeChannel([], { isStreaming: true })
  await reconcileTurnsWithBackend('s', ch)
  expect(calls).toBe(0)
  expect(ch.turns).toHaveLength(0)
})

test('loadHistoryFromBackend 填充空轮次，且请求在途时已有实时轮次则不重复追加', async () => {
  const { createChatHistory } = await import('../src/hooks/chat/chatHistory')
  const sid = 'load-history-guard-r17'
  const ch = makeChannel([])
  const rt = { sidRef: { current: sid }, activeChannel: { value: ch }, touch: () => {} } as unknown as Parameters<typeof createChatHistory>[0]
  api.getMessages = (async () => ({
    session_id: sid,
    messages: [{ role: 'human', content: '问一句' }, { role: 'ai', content: '答一句' }],
    total: 2, start_index: 0, has_more: false, source: 'sidecar',
  })) as unknown as typeof api.getMessages
  await createChatHistory(rt).loadHistoryFromBackend(sid, ch)
  expect(ch.turns.length).toBe(1)

  const ch2 = makeChannel([])
  let release: (() => void) | null = null
  api.getMessages = (async () => {
    await new Promise<void>((r) => { release = r })
    return { session_id: sid, messages: [{ role: 'human', content: '旧历史' }, { role: 'ai', content: '旧回复' }], total: 2, source: 'sidecar' }
  }) as unknown as typeof api.getMessages
  const p = createChatHistory({ sidRef: { current: sid }, activeChannel: { value: ch2 }, touch: () => {} } as unknown as Parameters<typeof createChatHistory>[0]).loadHistoryFromBackend(sid, ch2)
  ch2.turns.push({ id: 'live-1', userMessage: '实时轮', finalAnswer: '' } as never)
  release!()
  await p
  expect(ch2.turns).toHaveLength(1)
  expect(ch2.turns[0]?.id).toBe('live-1')
})
