/**
 * 会话材料库 API：保存、浏览、预览与删除工作台材料。
 * 数据与 Agent 的 material_* 工具同一份（后端 `agent-store.db` 的 materials 表）。
 */

type RequestFn = <T>(url: string, options?: RequestInit) => Promise<T>

export type SessionMaterialKind = 'image' | 'text'

export interface SessionMaterialIndex {
  id: string
  sessionId: string
  kind: SessionMaterialKind
  title: string
  summary: string
  source: string
  bytes: number
  createdAt: number
}

export interface SessionMaterial extends SessionMaterialIndex {
  /** 图片是 data URL；文字是正文。 */
  content: string
}

export type MaterialDraft = Pick<SessionMaterial, 'kind' | 'title' | 'content'> & { source?: string }

export function createMaterialsApi(request: RequestFn) {
  return {
    addMaterial: (sessionId: string, material: MaterialDraft) =>
      request<{ material: SessionMaterialIndex }>(`/materials?${new URLSearchParams({ session_id: sessionId })}`, {
        method: 'POST',
        body: JSON.stringify(material),
      }),
    listMaterials: (sessionId: string, options?: { kind?: SessionMaterialKind; limit?: number; before?: string }) => {
      const query = new URLSearchParams({ session_id: sessionId })
      if (options?.kind) query.set('kind', options.kind)
      if (options?.limit) query.set('limit', String(options.limit))
      if (options?.before) query.set('before', options.before)
      return request<{ materials: SessionMaterialIndex[]; nextCursor: string | null }>(`/materials?${query.toString()}`)
    },
    getMaterial: (sessionId: string, id: string) =>
      request<{ material: SessionMaterial }>(
        `/materials/${encodeURIComponent(id)}?session_id=${encodeURIComponent(sessionId)}`,
      ),
    deleteMaterial: (sessionId: string, id: string) =>
      request<{ ok: boolean; deleted: boolean }>(
        `/materials/${encodeURIComponent(id)}?session_id=${encodeURIComponent(sessionId)}`,
        { method: 'DELETE' },
      ),
  }
}
