/**
 * web/tests/composerSession.test.ts — 输入框事件桥的会话归属判定。
 *
 * 事故形状：会话 store 的空闲值是 `''`，画布桥把「没有会话」发成 `undefined`。
 * 旧判定 `(a ?? null) !== (b ?? null)` 把两者当成不同会话，于是画布「发到对话」
 * 的事件在空会话状态下被静默丢弃——没有报错，只能靠 60 秒超时发现。
 */

import { describe, expect, test } from 'bun:test'

import { composerSessionKey, matchesComposerSession } from '../src/lib/composerSession'

describe('composerSessionKey', () => {
  test('四种「没有具体会话」写法归一成空串', () => {
    for (const value of ['', undefined, null, 'global']) {
      expect(composerSessionKey(value)).toBe('')
    }
  })

  test('真实会话 id 原样保留', () => {
    expect(composerSessionKey('3e0177629223')).toBe('3e0177629223')
  })

  test('非字符串一律当没有会话', () => {
    for (const value of [0, 1, {}, [], true]) {
      expect(composerSessionKey(value)).toBe('')
    }
  })
})

describe('matchesComposerSession', () => {
  test("空会话：空串与 undefined 必须互认（本次修掉的那条）", () => {
    expect(matchesComposerSession(undefined, '')).toBe(true)
    expect(matchesComposerSession('', undefined)).toBe(true)
    expect(matchesComposerSession('global', null)).toBe(true)
    expect(matchesComposerSession(null, '')).toBe(true)
  })

  test('同一会话放行', () => {
    expect(matchesComposerSession('abc123', 'abc123')).toBe(true)
  })

  test('不同会话仍然拦掉（后台 tab 的画布不能把图塞进前台输入框）', () => {
    expect(matchesComposerSession('abc123', 'def456')).toBe(false)
    expect(matchesComposerSession('abc123', '')).toBe(false)
    expect(matchesComposerSession(undefined, 'def456')).toBe(false)
  })
})