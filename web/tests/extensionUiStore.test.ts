/**
 * tests/extensionUiStore.test.ts — 扩展 fire-and-forget UI 状态（EXT-UI-002）。
 */

import { beforeEach, describe, expect, test } from 'bun:test'

import { useExtensionUiStore } from '../src/stores/extensionUi'

describe('extensionUi store', () => {
  beforeEach(() => {
    useExtensionUiStore.setState({ queue: [], uiBySession: {} })
  })

  test('setStatus 按会话隔离；空文本删除该状态', () => {
    const ui = useExtensionUiStore.getState()
    ui.setStatus('s1', 'build', '正在构建')
    ui.setStatus('s2', 'build', '另一个会话')

    expect(useExtensionUiStore.getState().uiBySession.s1?.statuses).toEqual({ build: '正在构建' })
    expect(useExtensionUiStore.getState().uiBySession.s2?.statuses).toEqual({ build: '另一个会话' })

    ui.setStatus('s1', 'build', undefined)
    expect(useExtensionUiStore.getState().uiBySession.s1?.statuses).toEqual({})
  })

  test('setWidget 保留位置；空行数组删除挂件', () => {
    const ui = useExtensionUiStore.getState()
    ui.setWidget('s1', 'todo', ['一', '二'], 'belowEditor')
    expect(useExtensionUiStore.getState().uiBySession.s1?.widgets.todo).toEqual({
      lines: ['一', '二'],
      placement: 'belowEditor',
    })

    ui.setWidget('s1', 'todo', undefined, 'aboveEditor')
    expect(useExtensionUiStore.getState().uiBySession.s1?.widgets).toEqual({})
  })

  test('编辑器预填只能消费一次，空字符串也算有效预填', () => {
    const ui = useExtensionUiStore.getState()
    ui.setEditorText('s1', '第一段')
    expect(useExtensionUiStore.getState().consumeEditorText('s1')).toBe('第一段')
    expect(useExtensionUiStore.getState().consumeEditorText('s1')).toBeNull()

    ui.setEditorText('s1', '')
    expect(useExtensionUiStore.getState().consumeEditorText('s1')).toBe('')
  })

  test('clearSession 只回收指定会话', () => {
    const ui = useExtensionUiStore.getState()
    ui.setStatus('s1', 'k', 'v')
    ui.setStatus('s2', 'k', 'v')
    ui.clearSession('s1')
    expect(useExtensionUiStore.getState().uiBySession.s1).toBeUndefined()
    expect(useExtensionUiStore.getState().uiBySession.s2?.statuses).toEqual({ k: 'v' })
  })
})
