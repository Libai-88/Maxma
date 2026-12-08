import { create } from 'zustand'
import { api } from '@/api'
import type { HealthResponse } from '@/types'

interface HealthState {
  health: HealthResponse | null
  refresh: () => Promise<void>
  startPolling: (intervalMs?: number) => void
  stopPolling: () => void
}

export const useHealthStore = create<HealthState>()((set) => {
  let _timer: ReturnType<typeof setInterval> | null = null
  let _fetching = false

  async function refresh() {
    if (_fetching) return
    _fetching = true
    try {
      const health = await api.health()
      set({ health })
    } catch {
      set({ health: null })
    } finally {
      _fetching = false
    }
  }

  function startPolling(intervalMs = 30000) {
    stopPolling()
    void refresh()
    // 快速探测：前 3 次 3s 间隔
    let fastPolls = 0
    _timer = setInterval(() => {
      if (_fetching) return
      if (fastPolls < 3) {
        fastPolls++
        void refresh()
      } else {
        clearInterval(_timer!)
        _timer = setInterval(() => void refresh(), intervalMs)
      }
    }, 3000)
  }

  function stopPolling() {
    clearInterval(_timer!)
    _timer = null
  }

  return {
    health: null,
    refresh,
    startPolling,
    stopPolling,
  }
})
