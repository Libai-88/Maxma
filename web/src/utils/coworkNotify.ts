export const COWORK_NOTIFY_KEY = 'maxma.cowork.notify'
export const COWORK_NOTIFY_CHANGED = 'maxma:cowork-notify-changed'
const SEEN_KEY = 'maxma.cowork.notice-receipts'

const titles = {
  'cowork.approval.requested': '任务需要审批',
  'cowork.run.completed': '任务等待验收',
  'cowork.run.failed': '任务执行失败',
  'cowork.schedule.triggered': '定时任务已启动',
  'cowork.schedule.failed': '定时任务启动失败',
} as const

export interface CoworkNotice {
  id: number
  task_id: string
  task_title: string
  type: keyof typeof titles
  created_at: string
}

export function notifyEnabled(): boolean {
  try { return localStorage.getItem(COWORK_NOTIFY_KEY) !== 'off' } catch { return true }
}

export function setNotifyEnabled(enabled: boolean): void {
  try { localStorage.setItem(COWORK_NOTIFY_KEY, enabled ? 'on' : 'off') } catch { /* unavailable storage */ }
  window.dispatchEvent(new Event(COWORK_NOTIFY_CHANGED))
}

export function noticeTitle(notice: CoworkNotice): string | undefined {
  return Object.hasOwn(titles, notice.type) ? titles[notice.type] : undefined
}

const delivered = new Set<string>()

export function claimCoworkNotice(notice: CoworkNotice): Promise<boolean> {
  const key = `${notice.id}:${notice.created_at}`
  const claim = () => {
    if (delivered.has(key)) return false
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]')
      const seen = Array.isArray(parsed) ? parsed : []
      if (seen.includes(key)) return false
      localStorage.setItem(SEEN_KEY, JSON.stringify([...seen, key].slice(-300)))
    } catch { /* use the in-window receipt */ }
    delivered.add(key)
    if (delivered.size > 300) delivered.delete(delivered.values().next().value!)
    return true
  }
  return navigator.locks ? navigator.locks.request(SEEN_KEY, claim) : Promise.resolve(claim())
}
