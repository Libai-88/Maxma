/**
 * web/tests/canvasAtMostOnce.test.ts — 画布命令在多窗口下"最多执行一次"。
 *
 * 真机（2026-12-10，两个窗口同一会话）：一条 canvas_apply 广播到两个窗口，
 * 两边的 Web Lock 都拿到 granted（两次投递之间隔了一次 apply 的耗时，锁早已释放），
 * 于是同一个 add_text 被执行两次，画布上出现两个同名元素。
 *
 * Web Locks 只能保证"同时只有一个在跑"，保证不了"这条命令只跑一次"——
 * 判据必须是共享的"已处理 request_id"标记。
 */

import { describe, expect, test } from 'bun:test'

import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/components/workbench/design/designCanvasAgentBridge.ts', import.meta.url), 'utf8')

describe('canvas_command 多窗口去重', () => {
  test('不再用 ifAvailable 抢锁（抢锁挡不住先后投递）', () => {
    expect(src).not.toContain('{ ifAvailable: true }')
  })

  test('用同源共享的 handled 标记做判据', () => {
    expect(src).toContain("HANDLED_KEY_PREFIX = 'maxma.canvas.handled.'")
    expect(src).toContain('handledByWindow(requestId)')
    expect(src).toContain('rememberHandled(requestId)')
  })

  test('先登记再执行：中途失败也不让第二个窗口重放（画布操作不幂等）', () => {
    const body = src.slice(src.indexOf('async function runInOneWindow'))
    const rememberAt = body.indexOf('rememberHandled(requestId)')
    const runAt = body.indexOf('await task()')
    expect(rememberAt).toBeGreaterThan(-1)
    expect(runAt).toBeGreaterThan(rememberAt)
  })

  test('标记会自动过期，不会无限增长', () => {
    expect(src).toContain('HANDLED_TTL_MS')
    expect(src).toContain('removeItem(key)')
  })
})
