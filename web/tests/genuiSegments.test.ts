/**
 * web/tests/genuiSegments.test.ts — 生成式 UI 围栏切分的回归测试。
 *
 * 为什么值得单独测：切分是「聊天文本 -> 渲染组件」的唯一关口，判错一次就是
 * 用户可见的破坏——普通代码块被当成 UI 渲染（页面一片红）、或者 UI 围栏
 * 漏切后原样漏出 OpenUI Lang 源码。两个方向都真实发生过。
 *
 * 只测纯函数，不拉 React（与 chatTurns.test.ts 同一纪律）。
 */

import { describe, expect, test } from 'bun:test'
import { hasGenUiSegment, splitGenUiSegments } from '../src/genui/segments.ts'

describe('splitGenUiSegments', () => {
  test('无围栏 -> 单个 text 段，内容原样', () => {
    const segs = splitGenUiSegments('普通回答，没有 UI。')
    expect(segs).toHaveLength(1)
    expect(segs[0]!.kind).toBe('text')
    expect(segs[0]!.content).toBe('普通回答，没有 UI。')
  })

  test('闭合围栏 -> text / ui / text 三段，围栏标记被剥掉', () => {
    const segs = splitGenUiSegments('看这个：\n```openui\nroot = Stack([m1])\n```\n完成。')
    expect(segs.map((s) => s.kind)).toEqual(['text', 'ui', 'text'])
    expect(segs[1]!.content).toContain('root = Stack')
    expect(segs[1]!.content).not.toContain('```')
    expect(segs[1]!.open).toBeFalsy()
  })

  test('流式未闭合 -> ui 段标 open，供渲染器 progressive 渲染', () => {
    const segs = splitGenUiSegments('看这个：\n```openui\nroot = Stack([m1])\nm1 = Met')
    const ui = segs.find((s) => s.kind === 'ui')
    expect(ui).toBeDefined()
    expect(ui!.open).toBe(true)
    expect(ui!.content).toContain('root = Stack')
  })

  test('oui 简写等价于 openui', () => {
    const segs = splitGenUiSegments('```oui\nroot = Stack([])\n```')
    expect(segs[0]!.kind).toBe('ui')
  })

  test('普通代码块不被误判为 UI（最危险的回归）', () => {
    const src = '```js\nconsole.log(1)\n```'
    const segs = splitGenUiSegments(src)
    expect(segs).toHaveLength(1)
    expect(segs[0]!.kind).toBe('text')
    expect(segs[0]!.content).toContain('console.log(1)')
  })
})

describe('hasGenUiSegment', () => {
  test('有 openui 围栏（含流式未闭合）返回 true', () => {
    expect(hasGenUiSegment('看这个：\n```openui\nroot = Stack([m1])\n```')).toBe(true)
    expect(hasGenUiSegment('```oui\nroot = Stack([])\n')).toBe(true)
  })

  test('普通文本与普通代码块返回 false', () => {
    expect(hasGenUiSegment('普通回答')).toBe(false)
    expect(hasGenUiSegment('```js\nconsole.log(1)\n```')).toBe(false)
    expect(hasGenUiSegment('')).toBe(false)
  })
})
