/**
 * web/tests/genuiAction.test.ts — 生成式 UI 动作白名单的回归测试。
 *
 * 为什么值得测：`handleGenUiAction` 是「模型生成的内容」与「应用真实能力」
 * 之间唯一的一道门。它判错的后果不是样式问题，而是模型写一段界面就能让
 * 用户点一下就执行写入。
 *
 * 三个方向各锁一条：
 *   1. 有 confirmWrite 且用户确认 → 真的发出；
 *   2. 用户取消 → 一条消息都不发；
 *   3. 宿主没提供 confirmWrite → **拒绝**（fail-closed），不是跳过确认直接发；
 * 外加 summary 过短（「执行操作」这种只能盲点的确认框）必须拒绝。
 *
 * 只测纯逻辑，不拉 React / DOM。`confirmWrite` 与 `sendToChat` 都是注入点，
 * 测试里用桩记录调用。
 */
import { describe, expect, test } from 'bun:test'
import { handleGenUiAction, type GenUiActionDeps } from '../src/genui/actionHandler.ts'

// 拒绝分支会调 showError → showToast → window.dispatchEvent。这里只测纯逻辑，
// 不拉 DOM，所以给一个最小 window 桩（bun test 没有 DOM 环境）。
;(globalThis as unknown as { window: unknown }).window = {
  dispatchEvent: () => true,
  addEventListener: () => {},
  removeEventListener: () => {},
}

function makeDeps(confirmResult: boolean | null, sendOk = true) {
  const calls = {
    sent: [] as string[],
    confirmed: [] as Array<{ summary: string; danger: boolean }>,
  }
  const deps: GenUiActionDeps = {
    sendToChat: (message: string) => {
      void sendOk
      calls.sent.push(message)
    },
  }
  // `null` = 宿主完全不提供确认门（spike 页 / 未来的其它宿主）
  if (confirmResult !== null) {
    deps.confirmWrite = async (options) => {
      calls.confirmed.push(options)
      return confirmResult
    }
  }
  return { deps, calls }
}

const writeEvent = (summary: string, message = '把 a.ts 里的 1 改成 2，改完读回确认', danger = false) => ({
  type: 'RequestWrite',
  params: { summary, message, danger },
})

describe('RequestWrite 确认门', () => {
  test('确认后把指令作为用户消息发出', async () => {
    const { deps, calls } = makeDeps(true)
    const handled = await handleGenUiAction(writeEvent('把 a.ts 里的 1 改成 2'), deps)
    expect(handled).toBe(true)
    expect(calls.confirmed).toEqual([{ summary: '把 a.ts 里的 1 改成 2', danger: false }])
    expect(calls.sent).toEqual(['把 a.ts 里的 1 改成 2，改完读回确认'])
  })

  test('用户取消 → 一条消息都不发', async () => {
    const { deps, calls } = makeDeps(false)
    const handled = await handleGenUiAction(writeEvent('把 a.ts 里的 1 改成 2'), deps)
    expect(handled).toBe(true)
    expect(calls.confirmed).toHaveLength(1)
    expect(calls.sent).toHaveLength(0)
  })

  test('宿主没有确认门 → 拒绝执行（fail-closed），连确认都不弹', async () => {
    const { deps, calls } = makeDeps(null)
    const handled = await handleGenUiAction(writeEvent('把 a.ts 里的 1 改成 2'), deps)
    expect(handled).toBe(true)
    expect(calls.sent).toHaveLength(0)
  })

  test('summary 过短 → 拒绝，避免只能盲点的确认框', async () => {
    const { deps, calls } = makeDeps(true)
    const handled = await handleGenUiAction(writeEvent('执行操作'), deps)
    expect(handled).toBe(true)
    expect(calls.confirmed).toHaveLength(0)
    expect(calls.sent).toHaveLength(0)
  })

  test('缺 message → 拒绝', async () => {
    const { deps, calls } = makeDeps(true)
    const handled = await handleGenUiAction({ type: 'RequestWrite', params: { summary: '把 a.ts 改成 2' } }, deps)
    expect(handled).toBe(true)
    expect(calls.sent).toHaveLength(0)
  })

  test('danger 透传给确认门（用于标红不可逆操作）', async () => {
    const { deps, calls } = makeDeps(true)
    await handleGenUiAction(writeEvent('删除 build 下的 3 个临时文件', '删掉 build 下所有 .tmp 文件', true), deps)
    expect(calls.confirmed[0]!.danger).toBe(true)
  })
})

describe('其它动作仍然只做白名单内的事', () => {
  test('SendToChat 直接发，不经确认门', async () => {
    const { deps, calls } = makeDeps(true)
    await handleGenUiAction({ type: 'SendToChat', params: { message: '看看今天的活动' } }, deps)
    expect(calls.sent).toEqual(['看看今天的活动'])
    expect(calls.confirmed).toHaveLength(0)
  })

  test('open_url 不跳转、不发消息', async () => {
    const { deps, calls } = makeDeps(true)
    const handled = await handleGenUiAction({ type: 'open_url', params: { url: 'https://example.com' } }, deps)
    expect(handled).toBe(true)
    expect(calls.sent).toHaveLength(0)
  })

  test('未知动作不消费（返回 false，调用方可记日志）', async () => {
    const { deps, calls } = makeDeps(true)
    const handled = await handleGenUiAction({ type: 'SomeUnknownAction' }, deps)
    expect(handled).toBe(false)
    expect(calls.sent).toHaveLength(0)
  })
})
