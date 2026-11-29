import { describe, expect, test } from 'bun:test'
import { EMPTY_SESSION_HINT, planNewSession, type NewSessionDeps } from '../src/lib/sessionIntent'

function deps(overrides: Partial<NewSessionDeps> = {}) {
  const calls = { create: 0, notify: [] as string[], focus: 0 }
  const base: NewSessionDeps = {
    current: { message_count: 3 },
    streaming: false,
    create: async () => { calls.create += 1 },
    notify: (message) => { calls.notify.push(message) },
    focus: () => { calls.focus += 1 },
  }
  return { calls, deps: { ...base, ...overrides } }
}

describe('planNewSession', () => {
  test('当前会话空着就不再新建，只给一句解释并聚焦输入框', async () => {
    const { calls, deps: d } = deps({ current: { message_count: 0 } })
    expect(await planNewSession(d)).toBe('reused')
    expect(calls.create).toBe(0)
    expect(calls.focus).toBe(1)
    expect(calls.notify).toEqual([EMPTY_SESSION_HINT])
  })

  test('正在生成时不复用（那条空白正在被写）', async () => {
    const { calls, deps: d } = deps({ current: { message_count: 0 }, streaming: true })
    expect(await planNewSession(d)).toBe('created')
    expect(calls.create).toBe(1)
    expect(calls.notify).toEqual([])
    expect(calls.focus).toBe(0)
  })

  test('已经聊过的会话照常新建，且不打扰用户', async () => {
    const { calls, deps: d } = deps()
    expect(await planNewSession(d)).toBe('created')
    expect(calls.create).toBe(1)
    expect(calls.notify).toEqual([])
  })

  test('没有选中会话时按新建处理（不能拿 undefined 当空白复用）', async () => {
    const { calls, deps: d } = deps({ current: undefined })
    expect(await planNewSession(d)).toBe('created')
    expect(calls.create).toBe(1)
  })

  test('message_count 缺省视为 0：空会话仍然复用', async () => {
    const { calls, deps: d } = deps({ current: {} })
    expect(await planNewSession(d)).toBe('reused')
    expect(calls.create).toBe(0)
  })
})
