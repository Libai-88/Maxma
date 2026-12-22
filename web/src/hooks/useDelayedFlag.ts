import { useEffect, useState } from 'react'

/** 快加载不闪骨架：active 持续超过 delay 毫秒后才返回 true。 */
export function useDelayedFlag(active: boolean, delay = 150): boolean {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!active) {
      setShown(false)
      return
    }
    const timer = window.setTimeout(() => setShown(true), Math.max(0, delay))
    return () => window.clearTimeout(timer)
  }, [active, delay])
  return shown
}
