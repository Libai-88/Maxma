export function createNoticeClaim(storageKey: string) {
  const delivered = new Set<string>()
  return (key: string): Promise<boolean> => {
    const claim = () => {
      if (delivered.has(key)) return false
      try {
        const parsed: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
        const seen = Array.isArray(parsed) ? parsed : []
        if (seen.includes(key)) return false
        localStorage.setItem(storageKey, JSON.stringify([...seen, key].slice(-300)))
      } catch { /* use the in-window receipt */ }
      delivered.add(key)
      if (delivered.size > 300) delivered.delete(delivered.values().next().value!)
      return true
    }
    const locks = globalThis.navigator?.locks
    return locks ? locks.request(storageKey, claim) : Promise.resolve(claim())
  }
}
