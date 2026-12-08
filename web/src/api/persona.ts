/**
 * api/persona.ts — 人格（soul / user）的读写、切换与重命名。
 *
 * 从 api/index.ts 拆出来（体量棘轮）。
 */

import type { CreatePersonaBody, CreatePersonaResponse, ListPersonasResponse, SwitchPersonaResponse } from '@/types/persona'

type Request = <T>(url: string, options?: RequestInit) => Promise<T>

export function createPersonaApi(request: Request) {
  return {
    getPersona: (type: 'soul' | 'user', variant?: string) =>
      request<{ content: string; type: string }>(`/persona?type=${type}${variant ? `&variant=${encodeURIComponent(variant)}` : ''}`),

    updatePersona: (type: 'soul' | 'user', content: string, variant?: string) =>
      request<{ content: string; type: string }>(`/persona?type=${type}${variant ? `&variant=${encodeURIComponent(variant)}` : ''}`, {
        method: 'PUT',
        body: JSON.stringify({ content }),
      }),

    listPersonas: () =>
      request<ListPersonasResponse>('/personas'),

    switchPersona: (file: string) =>
          request<SwitchPersonaResponse>('/personas/active', { method: 'PUT', body: JSON.stringify({ file }) }),

    createPersona: (body: CreatePersonaBody) =>
          request<CreatePersonaResponse>('/personas', { method: 'POST', body: JSON.stringify(body) }),

    // UX-SOUL-MANAGE-001：人设删除 / 重命名
    deletePersona: (file: string) =>
      request<{ status: string; file: string }>(`/personas/${encodeURIComponent(file)}`, { method: 'DELETE' }),

    renamePersona: (file: string, newName: string) =>
      request<{ status: string; file: string }>(`/personas/${encodeURIComponent(file)}/rename`, {
        method: 'PUT',
        body: JSON.stringify({ new_name: newName }),
      }),

    // ── 文件选择器 ──
  }
}
