import type { AgentRun, RuntimeEventEnvelope, SessionRuntimeSnapshot } from '@/types/runtime'

export interface RuntimeEventsResponse {
  snapshot: SessionRuntimeSnapshot
  reset: boolean
  truncated: boolean
  events: RuntimeEventEnvelope[]
}

function isMissingSessionResponse(sessionId: string, status: number, body: unknown): boolean {
  const detail = (body as { detail?: unknown } | null)?.detail
  return status === 404 && (detail === '会话不存在' || detail === `会话不存在：${sessionId.replace(/-/g, '').toLowerCase()}`)
}

export function isMissingRuntimeSession(sessionId: string, error: unknown): boolean {
  const response = error as { status?: number; body?: unknown } | null
  return isMissingSessionResponse(sessionId, response?.status ?? 0, response?.body)
}

export function createRuntimeApi(request: <T>(
  url: string,
  options?: RequestInit,
  isExpectedError?: (status: number, body: unknown) => boolean,
) => Promise<T>) {
  return {
    getRuntime: (sessionId: string) => request<SessionRuntimeSnapshot>(`/runtime/${encodeURIComponent(sessionId)}`),
    getRuntimeEvents: (sessionId: string, after = 0, epoch?: string) => {
      const params = new URLSearchParams({ after: String(Math.max(0, Math.floor(after))) })
      if (epoch) params.set('epoch', epoch)
      return request<RuntimeEventsResponse>(
        `/runtime/${encodeURIComponent(sessionId)}/events?${params.toString()}`,
        undefined,
        (status, body) => isMissingSessionResponse(sessionId, status, body),
      )
    },
    listRuns: (sessionId: string, limit = 30) =>
      request<{ session_id: string; runs: AgentRun[] }>(
        `/runs?session_id=${encodeURIComponent(sessionId)}&limit=${Math.max(1, Math.min(50, Math.floor(limit)))}`,
      ),
    getRun: (sessionId: string, runId: string) =>
      request<{ session_id: string; run: AgentRun }>(
        `/runs/${encodeURIComponent(runId)}?session_id=${encodeURIComponent(sessionId)}`,
      ),
  }
}
