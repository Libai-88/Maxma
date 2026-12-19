import { describe, expect, test } from 'bun:test'

import { MAX_SESSION_TABS, dropTabIds, parseTabIds, pushTabId, reorderTabIds, replaceTabId } from '../src/stores/sessionTabs.ts'

describe('并行会话 tab', () => {
  test('最近打开的会话排第一，重复打开不新增', () => {
    expect(pushTabId(['a', 'b'], 'c')).toEqual(['c', 'a', 'b'])
    expect(pushTabId(['a', 'b'], 'b')).toEqual(['b', 'a'])
    expect(pushTabId(['a', 'b'], '')).toEqual(['a', 'b'])
  })

  test('最多保留三个 live tab，超出淘汰最旧', () => {
    expect(pushTabId(['a', 'b', 'c'], 'd')).toEqual(['d', 'a', 'b'])
    expect(pushTabId(['a', 'b', 'c'], 'd')).toHaveLength(MAX_SESSION_TABS)
  })

  test('持久化只接受非空字符串，损坏数据回退为空', () => {
    expect(parseTabIds(JSON.stringify(['a', '', 1, 'b']))) .toEqual(['a', 'b'])
    expect(parseTabIds('{broken')).toEqual([])
    expect(parseTabIds(null)).toEqual([])
  })

  test('会话被删后对应标签一起收掉，顺序与其他标签不变', () => {
    expect(dropTabIds(['a', 'b', 'c'], ['b'])).toEqual(['a', 'c'])
    expect(dropTabIds(['a', 'b'], ['a', 'b'])).toEqual([])
    // 删的 id 不在标签里时原样返回：不要因为一次无关删除把标签栏洗一遍。
    expect(dropTabIds(['a', 'b'], ['zzz'])).toEqual(['a', 'b'])
    expect(dropTabIds([], ['a'])).toEqual([])
  })

  test('拖拽或键盘排序把来源标签移到目标标签的位置', () => {
    expect(reorderTabIds(['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'c', 'a'])
    expect(reorderTabIds(['a', 'b', 'c'], 'b', 'c')).toEqual(['a', 'c', 'b'])
    expect(reorderTabIds(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b'])
    expect(reorderTabIds(['a', 'b', 'c'], 'b', 'a')).toEqual(['b', 'a', 'c'])
    expect(reorderTabIds(['a', 'b'], 'a', 'a')).toEqual(['a', 'b'])
    expect(reorderTabIds(['a', 'b'], 'x', 'a')).toEqual(['a', 'b'])
  })

  test('原地替换旧标签不挤占其他标签，旧标签缺席时按打开处理', () => {
    expect(replaceTabId(['a', 'b', 'c'], 'a', 'n')).toEqual(['n', 'b', 'c'])
    expect(replaceTabId(['a', 'b', 'c'], 'b', 'n')).toEqual(['a', 'n', 'c'])
    expect(replaceTabId(['a', 'b'], 'x', 'n')).toEqual(['n', 'a', 'b'])
    expect(replaceTabId(['a', 'n', 'c'], 'a', 'n')).toEqual(['n', 'c'])
    expect(replaceTabId(['a', 'b'], 'a', 'a')).toEqual(['a', 'b'])
    expect(replaceTabId(['a', 'b'], 'a', '')).toEqual(['a', 'b'])
  })
})
