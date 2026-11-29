import { describe, expect, test } from 'bun:test'
import { clampCursor, moveCursor } from '../src/lib/listCursor'

describe('moveCursor', () => {
  test('往下走一格，到底回绕到第一行', () => {
    expect(moveCursor(0, 1, 3)).toBe(1)
    expect(moveCursor(2, 1, 3)).toBe(0)
  })

  test('往上走一格，从第一行绕到最后一行', () => {
    expect(moveCursor(0, -1, 3)).toBe(2)
    expect(moveCursor(1, -1, 3)).toBe(0)
  })

  test('空列表永远停在 0，不会算成 -1 或 NaN', () => {
    expect(moveCursor(0, 1, 0)).toBe(0)
    expect(moveCursor(5, -2, 0)).toBe(0)
  })

  test('游标越界（换搜索词后行数变少）也不会跑出范围', () => {
    expect(moveCursor(9, 1, 2)).toBe(0)
    expect(moveCursor(9, -1, 2)).toBe(0)
  })
})

describe('clampCursor', () => {
  test('行数变少时夹到最后一行', () => {
    expect(clampCursor(5, 3)).toBe(2)
  })

  test('负数与非数字回到 0', () => {
    expect(clampCursor(-1, 3)).toBe(0)
    expect(clampCursor(Number.NaN, 3)).toBe(0)
  })

  test('空列表是 0', () => {
    expect(clampCursor(2, 0)).toBe(0)
  })
})
