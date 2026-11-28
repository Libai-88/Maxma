import { describe, expect, test } from 'bun:test'

import { isEmptySession } from '../src/lib/newSession.ts'

describe('「新会话」的空会话复用', () => {
  test('没聊过且没在生成 → 复用当前这块', () => {
    expect(isEmptySession({ message_count: 0 })).toBe(true)
    expect(isEmptySession({})).toBe(true)
  })

  test('已经聊过 → 正常开新会话', () => {
    expect(isEmptySession({ message_count: 3 })).toBe(false)
  })

  test('正在生成 → 不打断，照常开新会话', () => {
    expect(isEmptySession({ message_count: 0 }, true)).toBe(false)
  })

  test('会话不存在 → 不能复用', () => {
    expect(isEmptySession(null)).toBe(false)
    expect(isEmptySession(undefined)).toBe(false)
  })
})
