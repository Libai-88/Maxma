type Request = <T>(url: string, options?: RequestInit) => Promise<T>

export interface StoredCanvasDocument {
  id: string
  kind: 'deck' | 'canvas'
  sessionId: string
  revision: number
  updatedAt: number
  payload: Record<string, unknown>
}

export function createDocsApi(request: Request) {
  return {
    getDocument: (kind: 'deck' | 'canvas', sessionId: string) =>
      request<{ document: StoredCanvasDocument; readOnly?: boolean }>(`/docs/${kind}?session_id=${encodeURIComponent(sessionId)}`),
    putDocument: (kind: 'deck' | 'canvas', sessionId: string, payload: Record<string, unknown>, baseRevision?: number | null, revision?: number, runId?: string) =>
      request<{ document: StoredCanvasDocument; receipt?: Record<string, unknown> }>(`/docs/${kind}?session_id=${encodeURIComponent(sessionId)}`, {
        method: 'PUT',
        body: JSON.stringify({
          payload, baseRevision,
          ...(typeof revision === 'number' ? { revision } : {}),
          ...(typeof runId === 'string' ? { runId } : {}),
        }),
      }),
  }
}
