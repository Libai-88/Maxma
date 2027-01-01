import { useEffect, useRef, useState } from 'react'
import { Cpu } from 'lucide-react'

import inkArtwork from '@/assets/maxma-fold-ink.webp'
import paperArtwork from '@/assets/maxma-fold-paper.webp'
import { getModelSelection, subscribeModelSelection, type ModelSelection } from '@/lib/modelSelection'
import { useChatStore } from '@/stores/chat'

function CoverArtwork() {
  const artwork = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = artwork.current
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
    if (!element || connection?.saveData || typeof IntersectionObserver === 'undefined') return

    let cancelled = false
    let cancelIdle: (() => void) | undefined
    let resources: PerformanceObserver | undefined
    let prefetch: HTMLLinkElement | undefined
    const observer = new IntersectionObserver(([entry]) => {
      if (cancelled || !entry.isIntersecting || entry.intersectionRatio === 0) return
      observer.disconnect()

      const dark = document.documentElement.classList.contains('dark')
      const current = new URL(dark ? inkArtwork : paperArtwork, document.baseURI).href

      // 仅预取另一张原画的文件，具体解码尺寸仍由 CSS 背景决定。
      const schedulePrefetch = () => {
        resources?.disconnect()
        if (cancelled) return
        const prepare = () => {
          // 等待期间，窗口可能已经缩窄到隐藏插画的尺寸。
          if (!element.getClientRects().length) return
          prefetch = document.createElement('link')
          prefetch.rel = 'preload'
          prefetch.as = 'image'
          prefetch.fetchPriority = 'low'
          prefetch.href = dark ? paperArtwork : inkArtwork
          document.head.append(prefetch)
        }
        if (typeof window.requestIdleCallback === 'function') {
          const id = window.requestIdleCallback(prepare, { timeout: 1500 })
          cancelIdle = () => window.cancelIdleCallback(id)
        } else {
          const id = window.setTimeout(prepare, 150)
          cancelIdle = () => window.clearTimeout(id)
        }
      }
      if (performance.getEntriesByName(current, 'resource').length) {
        schedulePrefetch()
      } else if (typeof PerformanceObserver !== 'undefined') {
        resources = new PerformanceObserver((list) => {
          if (list.getEntriesByName(current).length) schedulePrefetch()
        })
        resources.observe({ type: 'resource', buffered: true })
      }
    })
    observer.observe(element)
    return () => {
      cancelled = true
      observer.disconnect()
      resources?.disconnect()
      cancelIdle?.()
      prefetch?.remove()
    }
  }, [])

  return <div ref={artwork} className="empty-hero-art" aria-hidden="true" />
}

export function EmptyHeroHeading({ kanna }: { kanna: boolean }) {
  if (kanna) {
    return (
      <div className="empty-hero-heading shrink-0">
        <CoverArtwork />
        <div className="empty-hero-copy">
          <h2>今天，<br />想弄清楚什么？</h2>
          <p>写下目标和约束，Maxma 会与你一起梳理。</p>
          <EmptyContext />
        </div>
      </div>
    )
  }
  return (
    <h2 className="mx-auto mb-5 w-[calc(100%-2rem)] max-w-[min(960px,calc(100%-2rem))] shrink-0 text-left font-heading text-title font-semibold tracking-[-0.01em] max-sm:text-display">今天想弄清楚什么？</h2>
  )
}

export function EmptyContext() {
  const availableModels = useChatStore((s) => s.availableModels)
  const [modelSelection, setModelSelection] = useState<ModelSelection>(getModelSelection)
  useEffect(() => subscribeModelSelection(setModelSelection), [])

  const model = availableModels.find(
    (item) => item.provider === modelSelection.providerId && item.name === modelSelection.modelName,
  ) ?? (!modelSelection.providerId ? availableModels[0] : undefined)
  const rawLabel = model ? (model.displayName || model.name) : modelSelection.modelName
  const selectedModelLabel = rawLabel ? rawLabel.split('/').pop()?.split('::').pop() || rawLabel : ''

  return (
    <div className="empty-context">
      {selectedModelLabel ? (
        <span className="empty-context-item" title="当前模型">
          <Cpu className="size-3.5 shrink-0" aria-hidden />
          <span>{selectedModelLabel}</span>
        </span>
      ) : null}
    </div>
  )
}
