import { describe, expect, test } from 'bun:test'

import { highlightTokenStyle } from '../src/lib/highlighter'

describe('highlightTokenStyle', () => {
  test('Shiki 4 token colors become inline styles', () => {
    expect(highlightTokenStyle({ color: 'var(--syn-keyword)', fontStyle: 0 })).toEqual({
      color: 'var(--syn-keyword)',
    })
  })

  test('fontStyle bits map to italic, bold and decorations', () => {
    expect(highlightTokenStyle({ color: 'var(--syn-string)', fontStyle: 1 })).toEqual({
      color: 'var(--syn-string)',
      fontStyle: 'italic',
    })
    expect(highlightTokenStyle({ color: 'var(--foreground)', fontStyle: 6 })).toEqual({
      color: 'var(--foreground)',
      fontWeight: 600,
      textDecoration: 'underline',
    })
  })

  test('tokens without color or font style stay unstyled', () => {
    expect(highlightTokenStyle({ fontStyle: 0 })).toBeUndefined()
  })
})
