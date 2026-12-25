import { describe, expect, test } from 'bun:test'
import { classifyVoiceTurn } from '../src/lib/voice-intent-class'

describe('语音快慢车道判定（VOICE-LANE）', () => {
  test('确定性短指令走 off：动作和目标都明确，思考没有增量信息', () => {
    for (const text of ['打开记事本', '帮我打开计算器', '关掉这个窗口', '切到微信', '点一下确定', '往下翻']) {
      const p = classifyVoiceTurn(text)
      expect({ text, lane: p.lane, thinking: p.thinking }).toEqual({ text, lane: 'fast', thinking: 'off' })
    }
  })

  test('跨应用搬运走 medium：要取内容再放到另一处，关思考必错', () => {
    const p = classifyVoiceTurn('把群里批准的采购申请填进表格')
    expect(p.lane).toBe('plan')
    expect(p.thinking).toBe('medium')
    expect(p.reason).toBe('cross_app')
  })

  test('要求核对/检查走 medium', () => {
    expect(classifyVoiceTurn('填好之后再核对一遍').thinking).toBe('medium')
    expect(classifyVoiceTurn('看看这两列数字对不对，检查一下').thinking).toBe('medium')
  })

  test('批量/遍历走 medium', () => {
    expect(classifyVoiceTurn('把桌面上的图片都重命名成日期').thinking).toBe('medium')
    expect(classifyVoiceTurn('把这些文件逐个上传').thinking).toBe('medium')
  })

  test('条件分支走 medium', () => {
    expect(classifyVoiceTurn('如果有未读消息就回一句收到了').thinking).toBe('medium')
  })

  test('一句里多个动作走 medium', () => {
    expect(classifyVoiceTurn('打开浏览器然后搜索武汉天气').thinking).toBe('medium')
    expect(classifyVoiceTurn('先把窗口最大化接着截图').thinking).toBe('medium')
  })

  test('指代不明的短句给 minimal：要看屏幕找目标，但不是复合任务', () => {
    const p = classifyVoiceTurn('点一下那个')
    expect(p.lane).toBe('balanced')
    expect(p.thinking).toBe('minimal')
    expect(p.reason).toBe('vague_target')
  })

  test('普通问答给 minimal：留一点推理余量，又不至于把首字推到几秒', () => {
    expect(classifyVoiceTurn('武汉今天多少度').thinking).toBe('minimal')
    expect(classifyVoiceTurn('').thinking).toBe('minimal')
  })

  test('长句默认升到 medium：短指令不会这么长', () => {
    expect(classifyVoiceTurn('把左边那份报表里上周三到周五的销售数字抄到右边的汇总表里按区域排好').thinking).toBe('medium')
  })

  test('三个档位都只用合法档位值', () => {
    const legal = new Set(['off', 'minimal', 'medium'])
    for (const text of ['打开记事本', '点一下那个', '把所有文件都删了然后确认']) {
      expect(legal.has(classifyVoiceTurn(text).thinking)).toBe(true)
    }
  })
})
