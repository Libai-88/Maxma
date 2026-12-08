/**
 * api/rules.ts — 自定义规则 CRUD 与行为偏好（evolution）。
 *
 * 从 api/index.ts 拆出来（体量棘轮）。
 */

type Request = <T>(url: string, options?: RequestInit) => Promise<T>

export function createRulesApi(request: Request) {
  return {
    createRule: (body: {
      id?: string
      name: string
      description: string
      language: string
      severity: 'error' | 'warning' | 'info'
      pattern?: string
      enabled?: boolean
    }) =>
      request<{
        id: string
        name: string
        description: string
        language: string
        severity: string
        pattern: string
        enabled: boolean
        source: 'custom'
        editable: true
      }>('/rules', {
        method: 'POST',
        body: JSON.stringify(body),
      }),

    updateRule: (ruleId: string, body: {
      name?: string
      description?: string
      language?: string
      severity?: 'error' | 'warning' | 'info'
      pattern?: string
      enabled?: boolean
    }) =>
      request<{
        id: string
        name: string
        description: string
        language: string
        severity: string
        pattern: string
        enabled: boolean
        source: 'custom'
        editable: true
      }>(`/rules/${encodeURIComponent(ruleId)}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      }),

    deleteRule: (ruleId: string) =>
          request<{ status: string; id: string }>(`/rules/${encodeURIComponent(ruleId)}`, { method: 'DELETE' }),

    toggleRule: (ruleId: string, enabled: boolean) =>
      request<{
        id: string
        name: string
        description: string
        language: string
        severity: string
        pattern: string
        enabled: boolean
        source: 'builtin' | 'custom'
        editable: boolean
      }>(`/rules/${encodeURIComponent(ruleId)}/toggle`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled }),
      }),

    // ── 行为偏好（evolution）──
    listEvolutionRules: (status?: string) =>
      request<{ rules: Array<Record<string, unknown>> }>(`/evolution/rules${status ? `?status=${encodeURIComponent(status)}` : ''}`),

    /** 预览：这条消息会命中哪些偏好、注入原文（只读）。 */
    previewEvolution: (query: string) =>
      request<{
        query: string
        injection: string
        matches: Array<{
          id: string
          rule_text: string
          scope: string
          confidence: number
          score: number
          matched_keywords: string[]
          scope_matched: boolean
        }>
      }>(`/evolution/preview?q=${encodeURIComponent(query)}`),

    getEvolutionStats: () =>
      request<{ total: number; active: number; candidates: number; paused: number; avg_confidence: number }>('/evolution/stats'),

    learnEvolutionRule: (text: string, scope = 'global') =>
      request<{ learned: boolean; rule: Record<string, unknown> | null }>('/evolution/learn', {
        method: 'POST',
        body: JSON.stringify({ text, scope }),
      }),

    setEvolutionRuleStatus: (id: string, status: string) =>
      request<{ rule: Record<string, unknown> }>(`/evolution/rules/${encodeURIComponent(id)}/status`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      }),

    feedbackEvolutionRule: (id: string, feedback: string, correction?: string) =>
      request<{ rule: Record<string, unknown> }>(`/evolution/rules/${encodeURIComponent(id)}/feedback`, {
        method: 'POST',
        body: JSON.stringify({ feedback, correction }),
      }),
  }
}
