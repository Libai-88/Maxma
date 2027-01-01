import { playInterfaceCue, soundSettings, userIsPresent } from './interfaceSounds'
import { createNoticeClaim } from './noticeReceipts'
import { isNotifyEnabled, isNotificationSupported, showSystemNotification } from './notify'

const claim = createNoticeClaim('maxma.chat.notice-receipts')
const privateReceipts = new Set<string>()

export function notifyChatAttention(kind: 'attention' | 'interrupted', id: string, privateMode: boolean, message: string) {
  if (typeof document === 'undefined') return
  const foreground = userIsPresent()
  const desktop = typeof window !== 'undefined' ? window.maxmaDesktop : undefined
  const title = kind === 'attention' ? 'Maxma — 等你回应' : 'Maxma — 回复中断'
  if (foreground && !soundSettings().attention) return
  const canNotify = desktop?.notify || (isNotificationSupported() && Notification.permission === 'granted')
  if (!foreground && (privateMode || !isNotifyEnabled() || !canNotify)) return
  const key = `${kind}:${id}`
  const deliver = async (): Promise<void> => {
    if (userIsPresent()) {
      await playInterfaceCue(kind)
      return
    }
    if (privateMode || !isNotifyEnabled()) return
    const silent = !soundSettings().attention
    if (desktop?.notify) await desktop.notify({ title, body: message, silent }).catch(() => null)
    else showSystemNotification(title, message, true, silent)
  }
  if (privateMode) {
    if (privateReceipts.has(key)) return
    privateReceipts.add(key)
    if (privateReceipts.size > 300) privateReceipts.delete(privateReceipts.values().next().value!)
    void deliver()
    return
  }
  void claim(key).then((first) => { if (first) return deliver() }).catch(() => {})
}
