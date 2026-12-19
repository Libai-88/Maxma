import type { ProviderConfig } from '@/types'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', 'host.docker.internal'])

export interface ProviderRunwayEntry {
  provider: ProviderConfig
  rank: number
  effectivePriority: number
  isLocal: boolean
}

export function isLocalProviderUrl(baseUrl: string): boolean {
  try {
    return LOCAL_HOSTS.has(new URL(baseUrl).hostname.toLowerCase())
  } catch {
    return false
  }
}

/**
 * 显式优先级排在前面。尚未写过优先级的旧数据保有原始文件顺序，
 * 因此升级不会突然改写用户的既有渠道先后。
 */
export function orderProviderRunway(providers: readonly ProviderConfig[]): ProviderRunwayEntry[] {
  return providers
    .map((provider, index) => ({
      provider,
      originalIndex: index,
      effectivePriority: typeof provider.priority === 'number' ? provider.priority : 1000 + index,
      isLocal: isLocalProviderUrl(provider.base_url),
    }))
    .sort((a, b) => a.effectivePriority - b.effectivePriority || a.originalIndex - b.originalIndex)
    .map(({ provider, effectivePriority, isLocal }, index) => ({
      provider,
      rank: index + 1,
      effectivePriority,
      isLocal,
    }))
}

export function moveProviderId(ids: readonly string[], providerId: string, direction: -1 | 1): string[] | null {
  const index = ids.indexOf(providerId)
  const target = index + direction
  if (index < 0 || target < 0 || target >= ids.length) return null
  const next = [...ids]
  ;[next[index], next[target]] = [next[target], next[index]]
  return next
}
