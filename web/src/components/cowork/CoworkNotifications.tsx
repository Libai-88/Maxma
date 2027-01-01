import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { api } from '@/api'
import { useCapabilitiesStore } from '@/stores/capabilities'
import { useCoworkStore } from '@/stores/cowork'
import { playInterfaceCue, soundSettings, userIsPresent } from '@/lib/interfaceSounds'
import { showSystemNotification } from '@/lib/notify'
import {
  claimCoworkNotice, coworkNoticeCue, COWORK_NOTIFY_CHANGED, COWORK_NOTIFY_KEY, noticeTitle, notifyEnabled,
  type CoworkNotice,
} from '@/utils/coworkNotify'

export default function CoworkNotifications() {
  const [enabled, setEnabled] = useState(notifyEnabled)
  const available = useCapabilitiesStore((state) => {
    const feature = state.capabilities?.features?.cowork
    return Boolean(feature && feature.enabled !== false && feature.engine_supported !== false)
  })
  const navigate = useNavigate()
  const navigateRef = useRef(navigate)
  useEffect(() => { navigateRef.current = navigate }, [navigate])
  const params = new URLSearchParams(location.search)
  const secondary = params.has('companion') || params.has('popout')

  useEffect(() => {
    const sync = () => setEnabled(notifyEnabled())
    const onStorage = (event: StorageEvent) => { if (event.key === COWORK_NOTIFY_KEY) sync() }
    window.addEventListener(COWORK_NOTIFY_CHANGED, sync)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(COWORK_NOTIFY_CHANGED, sync)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  useEffect(() => {
    const desktop = window.maxmaDesktop
    if (secondary) return
    const open = (taskId: string) => { void navigateRef.current(`/cowork?task=${encodeURIComponent(taskId)}`) }
    desktop?.onCoworkNotification?.(open)
    return () => desktop?.offCoworkNotification?.(open)
  }, [secondary])

  useEffect(() => {
    if (!enabled || !available || secondary) return
    let disposed = false
    let source: EventSource | undefined
    let reconnect: ReturnType<typeof setTimeout> | undefined
    let cursor: number | undefined
    const pending: Array<{ title: string; body: string; taskId: string }> = []
    const open = (taskId: string) => { void navigateRef.current(`/cowork?task=${encodeURIComponent(taskId)}`) }
    const show = ({ title, body, taskId }: typeof pending[number]) => {
      if (location.pathname === '/cowork' && useCoworkStore.getState().selectedId === taskId) return
      toast.info(title, { description: body, action: { label: '查看任务', onClick: () => open(taskId) } })
    }
    const flush = () => {
      if (userIsPresent()) pending.splice(0).forEach(show)
    }

    async function deliver(notice: CoworkNotice) {
      const title = noticeTitle(notice)
      if (!title || !/^[a-z0-9_-]{1,160}$/i.test(notice.task_id)) return
      if (!await claimCoworkNotice(notice) || disposed) return
      const message = { title, body: notice.task_title || '打开 Maxma 查看任务', taskId: notice.task_id }
      const cue = coworkNoticeCue(notice)
      if (userIsPresent()) {
        if (cue) void playInterfaceCue(cue)
        return show(message)
      }
      const silent = cue !== 'delivery' && (!cue || !soundSettings().attention)
      const desktop = window.maxmaDesktop
      if (!desktop?.notify && showSystemNotification(title, message.body, true, silent)) return
      const result = await desktop?.notify?.({ title, body: message.body, coworkTaskId: notice.task_id, silent }).catch(() => null)
      if (result?.shown || disposed) return
      pending.push(message)
      if (pending.length > 30) pending.shift()
      flush()
    }

    function retry() {
      clearTimeout(reconnect)
      if (!disposed) reconnect = setTimeout(() => { void connect() }, 2500)
    }

    async function connect() {
      try {
        const url = await api.prepareCoworkNotifications(cursor)
        if (disposed) return
        source = new EventSource(url)
        source.addEventListener('cursor', (event) => { cursor = Number(event.data) })
        source.addEventListener('notice', (event) => {
          try {
            const notice = JSON.parse(event.data) as CoworkNotice
            cursor = notice.id
            void deliver(notice).catch(() => {})
          } catch { /* ignore malformed payload */ }
        })
        source.onerror = () => { if (source?.readyState === EventSource.CLOSED) retry() }
      } catch { retry() }
    }

    void connect()
    window.addEventListener('focus', flush)
    document.addEventListener('visibilitychange', flush)
    return () => {
      disposed = true
      source?.close()
      clearTimeout(reconnect)
      window.removeEventListener('focus', flush)
      document.removeEventListener('visibilitychange', flush)
    }
  }, [enabled, available, secondary])

  return null
}
