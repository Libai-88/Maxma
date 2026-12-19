import { describe, expect, test } from 'bun:test'

import {
  DEFAULT_WORKSPACE_KEY,
  buildWorkspaceOptions,
  currentWorkspaceKey,
  normalizeWorkspacePath,
  sameWorkspacePath,
  workspaceLabelForKey,
  workspaceName,
} from '../src/lib/workspacePicker'
import type { WorkspaceRoot } from '../src/types/workspace'

const root = (overrides: Partial<WorkspaceRoot> = {}): WorkspaceRoot => ({
  id: 'wr_1',
  label: '项目甲',
  path: 'D:\\Projects\\alpha',
  realpath: 'D:\\Projects\\alpha',
  created_at: 1,
  last_used_at: 10,
  available: true,
  ...overrides,
})

describe('workspacePicker helpers', () => {
  test('路径比较兼容分隔符、尾部斜杠与 Windows 大小写', () => {
    expect(normalizeWorkspacePath('D:\\Projects\\Alpha\\')).toBe('d:/projects/alpha')
    expect(sameWorkspacePath('D:\\Projects\\Alpha\\', 'd:/projects/alpha')).toBe(true)
    expect(sameWorkspacePath('/Users/me/Alpha', '/Users/me/alpha')).toBe(false)
    expect(sameWorkspacePath('', '')).toBe(false)
  })

  test('名称取末级目录，默认目录使用明确文案', () => {
    expect(workspaceName('D:\\Projects\\alpha')).toBe('alpha')
    expect(workspaceName('/Users/me/alpha/')).toBe('alpha')
    expect(workspaceName('')).toBe('应用目录（默认）')
  })

  test('选项把默认目录置顶，按最近使用排序，并补充当前会话目录', () => {
    const options = buildWorkspaceOptions(
      '',
      [
        root({ id: 'old', label: '旧项目', path: 'D:\\Projects\\old', realpath: 'D:\\Projects\\old', last_used_at: 2 }),
        root(),
      ],
      'E:\\Current\\session',
      'C:\\Maxma\\data',
    )
    expect(options[0]?.key).toBe(DEFAULT_WORKSPACE_KEY)
    expect(options.map((option) => option.label)).toEqual([
      '应用目录（默认）',
      '项目甲',
      '旧项目',
      'session',
    ])
  })

  test('默认目录与当前会话目录不会被重复列为最近项', () => {
    const options = buildWorkspaceOptions(
      '',
      [
        root({ label: '应用目录', path: 'C:\\Maxma\\data', realpath: 'C:\\Maxma\\data' }),
        root(),
      ],
      'D:\\Projects\\alpha',
      'C:\\Maxma\\data',
    )
    expect(options.map((option) => option.key)).toEqual([
      DEFAULT_WORKSPACE_KEY,
      'D:\\Projects\\alpha',
    ])
  })

  test('当前选中键优先识别默认目录、最近工作区与真实会话 cwd', () => {
    const roots = [root()]
    expect(currentWorkspaceKey('', 'C:\\Maxma\\data', 'C:\\Maxma\\data', roots)).toBe(DEFAULT_WORKSPACE_KEY)
    expect(currentWorkspaceKey('D:\\Projects\\alpha', 'd:/projects/alpha', 'C:\\Maxma\\data', roots))
      .toBe('D:\\Projects\\alpha')
    expect(currentWorkspaceKey('D:\\Projects\\beta', 'D:\\Projects\\beta', 'C:\\Maxma\\data', roots))
      .toBe('D:\\Projects\\beta')
    expect(currentWorkspaceKey('', 'E:\\Other\\repo', 'C:\\Maxma\\data', roots))
      .toBe('E:\\Other\\repo')
  })

  test('标签解析保留完整路径供菜单与 tooltip 使用', () => {
    const options = buildWorkspaceOptions('', [root()], '', 'C:\\Maxma\\data')
    expect(workspaceLabelForKey('D:\\Projects\\alpha', options)).toEqual({
      label: '项目甲',
      fullPath: 'D:\\Projects\\alpha',
      isDefault: false,
    })
    expect(workspaceLabelForKey(DEFAULT_WORKSPACE_KEY, options)).toEqual({
      label: '应用目录（默认）',
      fullPath: '',
      isDefault: true,
    })
  })
})
