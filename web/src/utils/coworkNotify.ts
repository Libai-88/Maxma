import { createNoticeClaim } from '@/lib/noticeReceipts'
import type { InterfaceCue } from '@/lib/interfaceSounds'

export const COWORK_NOTIFY_KEY = 'maxma.cowork.notify'
export const COWORK_NOTIFY_CHANGED = 'maxma:cowork-notify-changed'
const SEEN_KEY = 'maxma.cowork.notice-receipts'

const titles = {
  'cowork.approval.requested': '任务需要审批',
  'cowork.run.completed': '任务等待验收',
  'cowork.deck.submitted': '演示文稿等待验收',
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
  run_id?: string | null
  delivery_count?: number | null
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

const claim = createNoticeClaim(SEEN_KEY)

export function claimCoworkNotice(notice: CoworkNotice): Promise<boolean> {
  const key = notice.type === 'cowork.run.completed' && notice.run_id
    ? `completed:${notice.task_id}:${notice.run_id}`
    : `${notice.id}:${notice.created_at}`
  return claim(key)
}

export function coworkNoticeCue(notice: CoworkNotice): InterfaceCue | null {
  switch (notice.type) {
    case 'cowork.approval.requested': return 'attention'
    case 'cowork.deck.submitted': return 'delivery'
    case 'cowork.run.failed':
    case 'cowork.schedule.failed': return 'interrupted'
    case 'cowork.run.completed': return typeof notice.delivery_count === 'number' && notice.delivery_count > 0 ? 'delivery' : null
    default: return null
  }
}
