import { describe, expect, test } from 'bun:test'
import {
  EXTENSION_UPDATE_DEFAULTS,
  SETTING_DEFINITIONS,
  SETTINGS_SECTIONS,
  SUBAGENT_DEFAULTS,
  TTS_DEFAULTS,
  formatIdleDuration,
  retryDelaySchedule,
  searchSettingsSections,
  summarizeSection,
} from '@/lib/settingsCatalog'

describe('settings catalog', () => {
  test('keeps the 13 settings sections grouped and unique', () => {
    expect(SETTINGS_SECTIONS).toHaveLength(13)
    expect(new Set(SETTINGS_SECTIONS.map((section) => section.key)).size).toBe(13)
    expect([...new Set(SETTINGS_SECTIONS.map((section) => section.group))]).toEqual(['对话', '工作', '系统'])
  })

  test('uses the installed engine and backend defaults', () => {
    const defaults = Object.fromEntries(SETTING_DEFINITIONS.map((item) => [item.key, item.defaultValue]))
    expect(defaults['compaction.reserveTokens']).toBe(16384)
    expect(defaults['compaction.keepRecentTokens']).toBe(20000)
    expect(defaults.cacheWarming).toBe('idle')
    expect(defaults['retry.maxRetries']).toBe(3)
    expect(defaults['retry.baseDelayMs']).toBe(2000)
    expect(defaults['thinkingBudgets.minimal']).toBe(1024)
    expect(defaults['thinkingBudgets.low']).toBe(2048)
    expect(defaults['thinkingBudgets.medium']).toBe(8192)
    expect(defaults['thinkingBudgets.high']).toBe(16384)
    expect(defaults['recap.enabled']).toBe(true)
    expect(defaults['recap.idleSeconds']).toBe(240)
    expect(SUBAGENT_DEFAULTS).toEqual({ enabled: false, max_concurrent: 3, timeout_seconds: 120 })
    expect(EXTENSION_UPDATE_DEFAULTS.auto_update).toBe(false)
    expect(TTS_DEFAULTS.auto_read).toBe(false)
  })

  test('searches labels, consequences and aliases without returning unrelated sections', () => {
    expect(searchSettingsSections('缓存').map((section) => section.key)).toContain('model')
    expect(searchSettingsSections('工作目录').map((section) => section.key)).toContain('workspace')
    expect(searchSettingsSections('退避').map((section) => section.key)).toContain('retry')
    expect(searchSettingsSections('完全不存在的设置词')).toEqual([])
  })

  test('builds a retry cadence with exponential backoff and the engine cap', () => {
    expect(retryDelaySchedule(3, 2000).map((item) => item.delayMs)).toEqual([2000, 4000, 8000])
    expect(retryDelaySchedule(8, 5000).at(-1)?.delayMs).toBe(60000)
    expect(retryDelaySchedule(0, 2000)).toEqual([])
  })

  test('summarizes live section state in user language', () => {
    expect(summarizeSection('workspace', { 'workspace.root': 'D:\\work\\maxma-demo' })).toBe('maxma-demo')
    expect(summarizeSection('workspace', {})).toBe('应用目录')
    expect(summarizeSection('retry', { 'retry.enabled': false })).toBe('已关闭')
    expect(formatIdleDuration(300)).toBe('5 分钟')
    expect(formatIdleDuration(3600)).toBe('1 小时')
  })
})
