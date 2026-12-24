import { getApiBase } from '@/utils/env'

export interface WorkbenchPresenceInput {
  pane?: string | null
  objectId?: string
  selectedIds?: string[]
  selectionText?: string
}

export interface WorkbenchPresenceReporter {
  update: (input: WorkbenchPresenceInput) => void
  flush: () => void
  stop: () => void
}

export async function postWorkbenchPresence(sessionId: string, input: WorkbenchPresenceInput): Promise<void> {
  if (!sessionId || typeof fetch === 'undefined') return
  try {
    const mod = await import('@/api')
    await mod.ensureTokenLoaded()
    const token = mod.getToken()
    const base = getApiBase().replace(/\/$/, '')
    await fetch(`${base}/runtime/${encodeURIComponent(sessionId)}/presence`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Maxma-Token': token } : {}) },
      body: JSON.stringify(input),
    })
  } catch {
    // presence 为易失增强信息：离线或无后端时静默降级，不刷报错。
  }
}

export function createWorkbenchPresenceReporter(options: {
  sessionId: string
  throttleMs?: number
  send?: (sessionId: string, input: WorkbenchPresenceInput) => Promise<unknown> | unknown
}): WorkbenchPresenceReporter {
  const throttleMs = options.throttleMs ?? 500
  const send = options.send ?? ((sid: string, input: WorkbenchPresenceInput) => postWorkbenchPresence(sid, input))
  let pending: WorkbenchPresenceInput | null = null
  let latest: WorkbenchPresenceInput | null = null
  let lastSentAt = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false

  const merge = (prev: Partial<WorkbenchPresenceInput> | null, next: Partial<WorkbenchPresenceInput> | null): WorkbenchPresenceInput => ({
    ...prev,
    ...next,
  })

  const dispatch = () => {
    timer = null
    if (stopped || !pending || !options.sessionId) return
    const batch = pending
    pending = null
    lastSentAt = Date.now()
    try {
      void Promise.resolve(send(options.sessionId, batch)).catch(() => {})
    } catch { /* 忽略发送异常 */ }
  }

  return {
    update(input) {
      if (stopped || !options.sessionId) return
      pending = merge(merge(latest ?? { pane: null }, pending), input)
      latest = pending
      const elapsed = Date.now() - lastSentAt
      if (lastSentAt === 0 || elapsed >= throttleMs) {
        if (timer) { clearTimeout(timer); timer = null }
        dispatch()
      } else if (!timer) {
        timer = setTimeout(dispatch, Math.max(10, throttleMs - elapsed))
      }
    },
    flush: dispatch,
    stop() {
      stopped = true
      pending = null
      latest = null
      if (timer) clearTimeout(timer)
      timer = null
    },
  }
}
