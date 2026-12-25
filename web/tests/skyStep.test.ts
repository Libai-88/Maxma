import { describe, expect, test } from 'bun:test'
import { isSkyToolName, skyStepInfo, skyStepText } from '../src/lib/sky-step'

describe('桌面操控步骤归纳（DEC-12）', () => {
  test('只有 desktop_observe / desktop_act 走专用行', () => {
    expect(isSkyToolName('desktop_observe')).toBe(true)
    expect(isSkyToolName('desktop_act')).toBe(true)
    expect(isSkyToolName('shell')).toBe(false)
    expect(isSkyToolName(undefined)).toBe(false)
  })

  test('act：动作词、目标、风险都来自真实入参', () => {
    const info = skyStepInfo('desktop_act', { action: 'invoke', targetLabel: '保存', riskLevel: 'low' })
    expect(info.verb).toBe('触发')
    expect(info.target).toBe('「保存」')
    expect(skyStepText(info)).toBe('触发 「保存」')
    expect(info.risky).toBe(false)

    const risky = skyStepInfo('desktop_act', { action: 'click', targetLabel: '确认付款', riskLevel: 'payment' })
    expect(risky.risky).toBe(true)
    expect(risky.tone).toBe('act')
  })

  test('act：输入/按键/打开应用各取自己的字段，不串位', () => {
    expect(skyStepInfo('desktop_act', { action: 'type', text: '周报', targetLabel: '标题框' }).target).toBe('「周报」')
    expect(skyStepInfo('desktop_act', { action: 'press', keys: 'ctrl+s' }).target).toBe('「ctrl+s」')
    expect(skyStepInfo('desktop_act', { action: 'open_app', appName: '记事本' }).target).toBe('「记事本」')
  })

  test('observe：优先显式过滤词，其次窗口标题，最后回落"当前窗口"', () => {
    expect(skyStepInfo('desktop_observe', { filter: '登录' }).target).toBe('「登录」')
    expect(skyStepInfo('desktop_observe', { window: { title: 'Chrome' } }).target).toBe('「Chrome」')
    expect(skyStepInfo('desktop_observe', {}).target).toBe('当前窗口')
  })

  test('wait/stop 的语义单独标记，未知 action 不编造动词', () => {
    expect(skyStepInfo('desktop_act', { action: 'wait' }).tone).toBe('wait')
    expect(skyStepInfo('desktop_act', { action: 'stop' }).tone).toBe('stop')
    expect(skyStepInfo('desktop_act', { action: 'macro' }).verb).toBe('连续操作')
    expect(skyStepInfo('desktop_act', { action: 'unknown_x' }).verb).toBe('操作')
    expect(skyStepText(skyStepInfo('desktop_act', {}))).toBe('操作')
  })

  test('过长目标被截断，不会把整段文本塞进一行', () => {
    const long = '确'.repeat(60)
    expect(skyStepInfo('desktop_act', { action: 'invoke', targetLabel: long }).target.length).toBeLessThanOrEqual(31)
  })
})
