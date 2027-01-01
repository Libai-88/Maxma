import { useEffect, type RefObject } from 'react'

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

/**
 * 手写弹层的焦点管理：打开时把焦点移进去、Tab 在层内循环、关闭后还给触发元素。
 * base-ui 的 dialog / alert-dialog 自带这套行为，只有自定义浮层才需要它。
 */
export function useDialogFocus(ref: RefObject<HTMLElement | null>, open: boolean) {
  useEffect(() => {
    if (!open) return
    const container = ref.current
    if (!container) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const focusables = () => Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE))
      .filter((el) => {
        const closedDetails = el.closest('details:not([open])')
        return el.tabIndex >= 0 && (el.offsetParent !== null || el === document.activeElement)
          && (!closedDetails || (el.tagName === 'SUMMARY' && el.parentElement === closedDetails))
      })
    const first = focusables()[0]
    if (first) first.focus()
    else container.focus()

    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return
      const items = focusables()
      if (items.length === 0) {
        e.preventDefault()
        container.focus()
        return
      }
      const index = items.indexOf(document.activeElement as HTMLElement)
      const next = e.shiftKey
        ? (index <= 0 ? items.length - 1 : index - 1)
        : (index === items.length - 1 ? 0 : index + 1)
      e.preventDefault()
      items[next]?.focus()
    }
    container.addEventListener('keydown', onKey)
    return () => {
      container.removeEventListener('keydown', onKey)
      previous?.focus?.()
    }
  }, [open, ref])
}
