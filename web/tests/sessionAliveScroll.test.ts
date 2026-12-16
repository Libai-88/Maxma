/**
 * 会话视口缓存：切走再切回要落回原处。
 *
 * 这层只管"记数字"，不碰消息内容。UI 侧的接法（ChatWindow 的 onScroll /
 * 落位 effect）依赖这里的两条语义：touch 不覆盖已记的位置、没登记过的会话
 * 返回 null（界面据此贴底）。
 */

import { describe, expect, test } from 'bun:test'

import { MAX_ALIVE_SESSIONS, SessionAliveCache } from '../src/hooks/sessionAliveCache.ts'

describe('会话视口缓存', () => {
  test('没登记过的会话没有位置可还', () => {
    const cache = new SessionAliveCache()
    expect(cache.restoreScroll('nope')).toBeNull()
    expect(cache.has('nope')).toBe(false)
  })

  test('滚动位置能存能还', () => {
    const cache = new SessionAliveCache()
    cache.touch('a')
    const anchor = { id: 'history-a-7', offset: -42, fromEnd: 3 }
    cache.rememberScroll('a', 640, anchor)
    expect(cache.restoreScroll('a')).toBe(640)
    expect(cache.restoreViewport('a')).toEqual({ scrollTop: 640, anchor })
  })

  test('切换时重复 touch 不会把已记的位置冲成 0', () => {
    const cache = new SessionAliveCache()
    cache.touch('a')
    cache.rememberScroll('a', 640)
    // useChat 切回会话时会 touch(id, { scrollTop: 0 })；已存在就应保留原值，
    // 否则每次切回来都从顶部开始，前面记的全白记。
    cache.touch('a', { scrollTop: 0 })
    expect(cache.restoreScroll('a')).toBe(640)
  })

  test('清除锚点后只保留像素位置', () => {
    const cache = new SessionAliveCache()
    cache.touch('a')
    cache.rememberScroll('a', 640, { id: 'm7', offset: -12, fromEnd: 2 })
    cache.rememberScroll('a', 700, null)
    expect(cache.restoreViewport('a')).toEqual({ scrollTop: 700 })
  })

  test('负数被夹到 0', () => {
    const cache = new SessionAliveCache()
    cache.touch('a')
    cache.rememberScroll('a', -30)
    expect(cache.restoreScroll('a')).toBe(0)
  })

  test('超过上限时驱逐最久未用且允许驱逐的那个', () => {
    const cache = new SessionAliveCache(2)
    cache.touch('a')
    cache.touch('b')
    const evicted = cache.touch('c')
    expect(evicted).toBe('a')
    expect(cache.ids()).toEqual(['b', 'c'])
  })

  test('受保护的会话不驱逐', () => {
    const cache = new SessionAliveCache(2)
    cache.touch('a')
    cache.touch('b')
    const evicted = cache.touch('c', { scrollTop: 0 }, (id) => id !== 'a')
    expect(evicted).toBe('b')
  })

  test('remove 只删一个，clear 清空', () => {
    const cache = new SessionAliveCache()
    cache.touch('a')
    cache.touch('b')
    cache.remove('a')
    expect(cache.has('a')).toBe(false)
    expect(cache.has('b')).toBe(true)
    cache.clear()
    expect(cache.ids()).toEqual([])
  })

  test('默认上限是 5，非法上限直接抛', () => {
    expect(MAX_ALIVE_SESSIONS).toBe(5)
    expect(() => new SessionAliveCache(0)).toThrow()
    expect(() => new SessionAliveCache(1.5)).toThrow()
  })
})
