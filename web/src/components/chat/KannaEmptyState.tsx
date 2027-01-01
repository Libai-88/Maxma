import { useEffect, useRef } from 'react'
import { BrandMark } from '@/components/common/BrandMark'
import inkArtwork from '@/assets/maxma-fold-ink.webp'
import paperArtwork from '@/assets/maxma-fold-paper.webp'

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
      <header className="empty-hero-heading">
        <div className="empty-hero-copy">
          <h2>哥们儿，你来了<span aria-hidden>。</span></h2>
          <p><BrandMark />今天想聊点啥？手边有资料，也可以直接拖进来。</p>
        </div>
        <CoverArtwork />
      </header>
    )
  }
  return (
    <h2 className="mx-auto mb-5 w-[calc(100%-2rem)] max-w-[min(960px,calc(100%-2rem))] shrink-0 text-left font-heading text-title font-semibold tracking-[-0.01em] max-sm:text-display">哥们儿，你来了。</h2>
  )
}
