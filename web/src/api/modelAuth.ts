/** M3：pi 原生模型 OAuth 登录面（后端 routes/model-auth.ts）。 */

export interface ModelAuthProvider {
  id: string
  name: string
  login_label: string
  oauth_name: string
  subscription: boolean
  configured: boolean
  using_oauth: boolean
  auth_status?: unknown
}

type Request = <T>(url: string, options?: RequestInit) => Promise<T>

export function createModelAuthApi(request: Request) {
  return {
    listModelAuthProviders: (sessionId: string) =>
      request<{ ok: boolean; providers: ModelAuthProvider[] }>(
        `/model-auth/providers?session_id=${encodeURIComponent(sessionId)}`,
      ),

    modelAuthStatus: (sessionId: string, provider?: string) => {
      const qs = new URLSearchParams({ session_id: sessionId })
      if (provider) qs.set('provider', provider)
      return request<{ ok: boolean; providers: ModelAuthProvider[] }>(`/model-auth/status?${qs.toString()}`)
    },

    loginModelProvider: (sessionId: string, provider: string, type: 'oauth' | 'api_key' = 'oauth') =>
      request<{ ok: boolean; provider: string; type: string }>('/model-auth/login', {
        method: 'POST',
        body: JSON.stringify({ session_id: sessionId, provider, type }),
      }),

    logoutModelProvider: (sessionId: string, provider: string) =>
      request<{ ok: boolean; provider: string }>('/model-auth/logout', {
        method: 'POST',
        body: JSON.stringify({ session_id: sessionId, provider }),
      }),
  }
}
