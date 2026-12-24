/**
 * 演示文稿导入/导出 API。导入用 FormData 上传 PPTX，导出把 DeckDoc 交给后端写 .pptx。
 */
import type { DeckDoc } from '@/types/deck'

type RequestFn = <T>(url: string, options?: RequestInit) => Promise<T>

export interface DeckExportResponse {
  ok: boolean
  path: string
  filename: string
  bytes: number
  slides: number
  rootId: string | null
}

export interface DeckImportResponse {
  ok: boolean
  deck: DeckDoc
  warnings: string[]
  stats: { slides: number; elements: number; skipped: number }
}

export function createDeckApi(request: RequestFn) {
  return {
    exportDeck: (params: { deck: DeckDoc; sessionId?: string; rootId?: string; path?: string }) => request<DeckExportResponse>('/decks/export', {
      method: 'POST',
      body: JSON.stringify({
        deck: params.deck,
        ...(params.sessionId ? { session_id: params.sessionId } : {}),
        ...(params.rootId ? { root_id: params.rootId } : {}),
        ...(params.path ? { path: params.path } : {}),
      }),
    }),
    importDeck: (file: File | Blob, name: string) => {
      const form = new FormData()
      form.append('file', file, name || '演示.pptx')
      return request<DeckImportResponse>(`/decks/import?name=${encodeURIComponent(name || '演示.pptx')}`, {
        method: 'POST',
        body: form,
      })
    },
  }
}
