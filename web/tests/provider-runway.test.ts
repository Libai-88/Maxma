import { describe, expect, test } from 'bun:test'
import type { ProviderConfig } from '@/types'
import { moveProviderId, orderProviderRunway } from '@/lib/providerRunway'

function provider(id: string, overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    id,
    provider_type: 'openai',
    label: id,
    api_key: '',
    base_url: 'https://api.example.com/v1',
    models: ['m1'],
    enabled: true,
    ...overrides,
  }
}

describe('provider runway', () => {
  test('sorts explicit priority first and preserves legacy file order', () => {
    const ordered = orderProviderRunway([
      provider('legacy-first'),
      provider('priority-2', { priority: 2 }),
      provider('priority-0', { priority: 0 }),
      provider('legacy-second'),
    ])

    expect(ordered.map((entry) => entry.provider.id)).toEqual([
      'priority-0',
      'priority-2',
      'legacy-first',
      'legacy-second',
    ])
    expect(ordered.map((entry) => entry.rank)).toEqual([1, 2, 3, 4])
  })

  test('marks local endpoints without changing ordering', () => {
    const ordered = orderProviderRunway([
      provider('local', { base_url: 'http://127.0.0.1:11434/v1' }),
      provider('cloud'),
    ])

    expect(ordered[0]?.isLocal).toBe(true)
    expect(ordered[1]?.isLocal).toBe(false)
  })

  test('moves one provider by an adjacent position and rejects boundaries', () => {
    expect(moveProviderId(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c'])
    expect(moveProviderId(['a', 'b', 'c'], 'b', 1)).toEqual(['a', 'c', 'b'])
    expect(moveProviderId(['a', 'b', 'c'], 'a', -1)).toBeNull()
    expect(moveProviderId(['a', 'b', 'c'], 'c', 1)).toBeNull()
    expect(moveProviderId(['a', 'b', 'c'], 'missing', 1)).toBeNull()
  })
})
