/**
 * api/packages.ts — R6：pi packages 管理 API 分片。
 *
 * 与后端 `routes/packages.ts` 一一对应。包管理是全局能力，不依赖聊天会话。
 */

type Request = <T>(url: string, options?: RequestInit) => Promise<T>

export interface PiPackageFilters {
  autoload?: boolean
  extensions?: string[]
  skills?: string[]
  prompts?: string[]
  themes?: string[]
}

export interface PiConfiguredPackage {
  source: string
  scope: 'user' | 'project'
  filtered: boolean
  installedPath?: string
  filters?: PiPackageFilters
}

export interface PiPackageUpdate {
  source: string
  displayName: string
  type: 'npm' | 'git'
  scope: 'user' | 'project'
}

export interface PiPackageTrust {
  trusted: boolean
  source: string
  reason: string
  defaultProjectTrust: 'ask' | 'always' | 'never'
}

export interface PiPackagesResponse {
  packages: PiConfiguredPackage[]
  trust: PiPackageTrust
  cwd: string
  agent_dir: string
}

export function createPackagesApi(request: Request) {
  return {
    listPiPackages: () => request<PiPackagesResponse>('/packages'),

    checkPiPackageUpdates: () => request<{ updates: PiPackageUpdate[] }>('/packages/updates'),

    installPiPackage: (source: string, local: boolean) =>
      request<PiPackagesResponse>('/packages/install', {
        method: 'POST',
        body: JSON.stringify({ source, local }),
      }),

    removePiPackage: (source: string, local: boolean) =>
      request<{ removed: boolean; source: string; local: boolean }>('/packages/remove', {
        method: 'POST',
        body: JSON.stringify({ source, local }),
      }),

    /** 对象形式资源过滤；传 null 恢复字符串形式（加载该包全部资源）。 */
    setPiPackageFilters: (source: string, scope: 'user' | 'project', filters: PiPackageFilters | null) =>
      request<PiPackagesResponse>('/packages/filters', {
        method: 'POST',
        body: JSON.stringify({ source, scope, filters }),
      }),

    updatePiPackage: (source: string | undefined) =>
      request<PiPackagesResponse>('/packages/update', {
        method: 'POST',
        body: JSON.stringify({ ...(source ? { source } : {}) }),
      }),
  }
}
