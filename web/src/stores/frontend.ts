import { create } from 'zustand'

import { api } from '@/api'
import {
  applyFrontend,
  normalizeFrontend,
  persistFrontend,
  readStoredFrontend,
  type FrontendId,
  type UiPreferences,
} from '@/lib/frontend'

interface FrontendState {
  frontend: FrontendId
  hydrated: boolean
  saving: boolean
  setFrontend: (frontend: FrontendId) => Promise<boolean>
  toggleFrontend: () => Promise<boolean>
  hydrate: () => Promise<void>
}

function applyAndCache(frontend: FrontendId): FrontendId {
  const next = normalizeFrontend(frontend)
  applyFrontend(next)
  persistFrontend(next)
  return next
}

export const useFrontendStore = create<FrontendState>()((set, get) => ({
  frontend: readStoredFrontend(),
  hydrated: false,
  saving: false,

  async setFrontend(frontend) {
    const next = applyAndCache(frontend)
    set({ frontend: next, saving: true })
    try {
      const saved = await api.setUiPreferences({ frontend: next })
      const resolved = applyAndCache(saved.frontend)
      set({ frontend: resolved, hydrated: true })
      return true
    } catch {
      return false
    } finally {
      set({ saving: false })
    }
  },

  async toggleFrontend() {
    const next: FrontendId = get().frontend === 'kanna' ? 'classic' : 'kanna'
    return get().setFrontend(next)
  },

  async hydrate() {
    try {
      const saved: UiPreferences = await api.getUiPreferences()
      set({ frontend: applyAndCache(saved.frontend), hydrated: true })
    } catch {
      set({ hydrated: true })
    }
  },
}))
