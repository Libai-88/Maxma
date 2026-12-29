import { create } from 'zustand'
import { useWorkbenchStore } from './workbench'

export type FileJourney = {
  sessionId: string
  root: { id: string; path: string; label: string }
  file: { path: string; name: string; size: number }
  destination: 'chat' | 'materials' | 'files'
}

export const useFileJourney = create<{ journey: FileJourney | null }>(() => ({ journey: null }))

export function showFileJourney(journey: FileJourney) {
  useFileJourney.setState({ journey })
  if (journey.destination !== 'chat') {
    const workbench = useWorkbenchStore.getState()
    workbench.setTab(journey.destination, journey.sessionId)
    workbench.open()
  }
}
