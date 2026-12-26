import { create } from 'zustand'

export interface MediaItem { src: string; alt?: string }

interface MediaState {
  items: MediaItem[]
  currentIndex: number
  open: (list: MediaItem[], startIndex?: number) => void
  close: () => void
  next: () => void
  prev: () => void
}

/** 与 MediaViewer 弹窗组件分文件，避免仅引用 store 就把 lazy 弹窗及其 Dialog 依赖拉进首屏。 */
export const useMediaViewer = create<MediaState>((set, get) => ({
  items: [],
  currentIndex: -1,
  open: (list, startIndex = 0) => {
    if (!list.length) return
    set({ items: list, currentIndex: Math.max(0, Math.min(startIndex, list.length - 1)) })
  },
  close: () => set({ currentIndex: -1 }),
  next: () => {
    const { currentIndex, items } = get()
    if (currentIndex < items.length - 1) set({ currentIndex: currentIndex + 1 })
  },
  prev: () => {
    const { currentIndex } = get()
    if (currentIndex > 0) set({ currentIndex: currentIndex - 1 })
  },
}))
