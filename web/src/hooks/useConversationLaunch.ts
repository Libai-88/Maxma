import { useLayoutEffect, useState, type RefObject } from 'react'

interface LaunchOrigin {
  sessionId: string
  input: HTMLElement
  x: number
  y: number
}

const launchDuration = 390
const launchEasing = 'cubic-bezier(0.34, 0.05, 0.22, 1)'

export function useConversationLaunch(
  column: RefObject<HTMLDivElement | null>,
  sessionId: string,
  hasMessages: boolean,
) {
  const [origin, setOrigin] = useState<LaunchOrigin | null>(null)
  const launching = hasMessages && origin?.sessionId === sessionId

  const capture = (): LaunchOrigin | null => {
    if (hasMessages || !sessionId || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null
    const input = column.current?.querySelector<HTMLElement>('.chat-input-inner')
    if (!input?.animate) return null
    const bounds = input.getBoundingClientRect()
    if (bounds.width === 0 || bounds.bottom <= 0 || bounds.top >= window.innerHeight) return null
    return { sessionId, input, x: bounds.left, y: bounds.top }
  }

  useLayoutEffect(() => {
    if (!launching || !origin || !column.current?.contains(origin.input)) return
    const { input, x, y } = origin
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    if (media.matches) return

    const bounds = input.getBoundingClientRect()
    const dx = x - bounds.left
    const dy = y - bounds.top
    input.dataset.chatLaunch = 'true'
    // Preserve the live controls and the caret. The compositor inverts the new
    // placement once, then brings the same DOM element to its destination.
    const animation = input.animate([
      { transform: `translate3d(${dx}px, ${dy}px, 0)` },
      { transform: 'translate3d(0, 0, 0)' },
    ], { duration: launchDuration, easing: launchEasing, fill: 'backwards' })

    const finish = () => {
      window.clearTimeout(settleTimer)
      delete input.dataset.chatLaunch
      setOrigin((active) => active === origin ? null : active)
    }
    const interrupt = () => {
      animation.cancel()
      finish()
    }
    // An occluded Electron window can suspend compositor animation events.
    const settleTimer = window.setTimeout(interrupt, launchDuration + 180)
    animation.addEventListener('finish', finish, { once: true })
    media.addEventListener('change', interrupt, { once: true })
    window.addEventListener('resize', interrupt, { once: true })

    return () => {
      animation.removeEventListener('finish', finish)
      media.removeEventListener('change', interrupt)
      window.removeEventListener('resize', interrupt)
      window.clearTimeout(settleTimer)
      animation.cancel()
      delete input.dataset.chatLaunch
    }
  }, [column, launching, origin])

  return { capture, start: setOrigin, launching }
}
