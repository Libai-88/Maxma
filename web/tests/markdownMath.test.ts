import { describe, expect, test } from 'bun:test'
import { contentHasMath } from '@/utils/markdown'

describe('contentHasMath', () => {
  test('识别行内与块级美元公式', () => {
    expect(contentHasMath('质能方程 $E = mc^2$')).toBe(true)
    expect(contentHasMath('$$\n\\int_0^1 x dx\n$$')).toBe(true)
  })

  test('识别 \\(...\\) 与 \\[...\\] 定界符', () => {
    expect(contentHasMath('用 \\(a+b\\) 表示')).toBe(true)
    expect(contentHasMath('\\[a+b\\]')).toBe(true)
  })

  test('围栏代码块与行内代码中的美元符号不触发', () => {
    expect(contentHasMath('```js\nconst price = "$5"\n```')).toBe(false)
    expect(contentHasMath('~~~\n$E=mc^2$\n~~~')).toBe(false)
    expect(contentHasMath('行内 `$a+b$` 不算公式')).toBe(false)
  })

  test('转义的美元符号不触发', () => {
    expect(contentHasMath('价格是 \\$5 和 \\$6')).toBe(false)
  })

  test('空内容与普通文本不触发', () => {
    expect(contentHasMath('')).toBe(false)
    expect(contentHasMath('没有公式的普通回答')).toBe(false)
  })

  test('代码块之后出现的公式仍会被识别', () => {
    expect(contentHasMath('```js\nconst a = 1\n```\n之后是 $x+1$')).toBe(true)
  })
})
