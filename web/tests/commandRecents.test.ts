import { describe, expect, test } from 'bun:test'

import { RECENTS_GROUP, RECENTS_LIMIT, parseRecents, pushRecent, withRecents } from '@/lib/commandRecents'

describe('命令面板最近使用', () => {
  test('刚用过的排最前，重复的提到前面，最多留三条', () => {
    expect(pushRecent([], 'a')).toEqual(['a'])
    expect(pushRecent(['a', 'b'], 'c')).toEqual(['c', 'a', 'b'])
    expect(pushRecent(['a', 'b', 'c'], 'b')).toEqual(['b', 'a', 'c'])
    expect(pushRecent(['a', 'b', 'c'], 'd')).toEqual(['d', 'a', 'b'])
    expect(pushRecent(['a', 'b', 'c'], 'd')).toHaveLength(RECENTS_LIMIT)
  })

  test('空 id 不记账，不把空白项塞进列表', () => {
    const ids = ['a', 'b']
    expect(pushRecent(ids, '')).toBe(ids)
  })

  test('坏数据回退成空列表，不让面板开天窗', () => {
    expect(parseRecents(null)).toEqual([])
    expect(parseRecents('not json')).toEqual([])
    expect(parseRecents('{"a":1}')).toEqual([])
    expect(parseRecents('["a", 1, null, "a", "b"]')).toEqual(['a', 'b'])
    expect(parseRecents('["a","b","c","d"]')).toHaveLength(RECENTS_LIMIT)
  })

  test('最近用过的命令置顶到「最近使用」组，其余保持原顺序', () => {
    const commands = [
      { id: 'chat', group: '工作' },
      { id: 'metrics', group: '工具' },
      { id: 'settings', group: '系统' },
    ]
    const ordered = withRecents(commands, ['settings'])
    expect(ordered.map((command) => command.id)).toEqual(['settings', 'chat', 'metrics'])
    expect(ordered[0].group).toBe(RECENTS_GROUP)
    expect(ordered[1].group).toBe('工作')
  })

  test('已有命令没有最近记录时原样返回；旧 id 不会变成死项', () => {
    const commands = [{ id: 'chat', group: '工作' }]
    expect(withRecents(commands, [])).toBe(commands)
    expect(withRecents(commands, ['gone'])).toBe(commands)
    expect(withRecents(commands, ['gone', 'chat'])[0].id).toBe('chat')
  })
})
