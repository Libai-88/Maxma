/**
 * web/tests/composerDraft.test.ts — 草稿按会话隔离、刷新不丢。
 *
 * 真机复现（2026-12-10）：会话 A 写半句没发，切到新建的会话 B，
 * **草稿跟着过去了**——接着按发送就发进了另一个对话；刷新则整段消失。
 */

import { describe, expect, test } from 'bun:test'

import {
  DRAFT_STORAGE_PREFIX,
  MAX_DRAFT_CHARS,
  clearDraft,
  draftStorageKey,
  readDraft,
  writeDraft,
} from '../src/lib/composerDraft'

function memoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() { return map.size },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => { map.delete(k) },
    setItem: (k: string, v: string) => { map.set(k, v) },
  } as Storage
}

describe('composerDraft', () => {
  test('键名带 sessionId，两个会话互不影响', () => {
    const s = memoryStorage()
    writeDraft('a', '会话 A 的草稿', s)
    writeDraft('b', '会话 B 的草稿', s)
    expect(readDraft('a', s)).toBe('会话 A 的草稿')
    expect(readDraft('b', s)).toBe('会话 B 的草稿')
    expect(draftStorageKey('a')).toBe(`${DRAFT_STORAGE_PREFIX}a`)
  })

  test('空文本等于删除（不在 localStorage 里留空串）', () => {
    const s = memoryStorage()
    writeDraft('a', 'x', s)
    writeDraft('a', '', s)
    expect(readDraft('a', s)).toBe('')
    expect(s.getItem(draftStorageKey('a'))).toBeNull()
  })

  test('超长草稿截断到上限，不撑爆配额', () => {
    const s = memoryStorage()
    writeDraft('a', 'x'.repeat(MAX_DRAFT_CHARS + 500), s)
    expect(readDraft('a', s).length).toBe(MAX_DRAFT_CHARS)
  })

  test('没有 sessionId 时不写不读（首屏 __pending__ 阶段）', () => {
    const s = memoryStorage()
    writeDraft(undefined, '草稿', s)
    expect(readDraft(undefined, s)).toBe('')
    expect(s.length).toBe(0)
  })

  test('clearDraft 只清指定会话', () => {
    const s = memoryStorage()
    writeDraft('a', '1', s)
    writeDraft('b', '2', s)
    clearDraft('a', s)
    expect(readDraft('a', s)).toBe('')
    expect(readDraft('b', s)).toBe('2')
  })

  test('存储抛错（隐私模式/配额满）时读写都不抛', () => {
    const broken = {
      getItem: () => { throw new Error('denied') },
      setItem: () => { throw new Error('quota') },
      removeItem: () => { throw new Error('denied') },
    } as unknown as Storage
    expect(() => writeDraft('a', 'x', broken)).not.toThrow()
    expect(readDraft('a', broken)).toBe('')
  })
})
