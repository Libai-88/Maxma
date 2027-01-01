/**
 * api/workspace.ts — 工作区文件面板的 API 分片。
 *
 * 从 api/index.ts 拆出来，避免主 API 文件继续变胖（体量棘轮上限 800 行，
 * 存量 api/index.ts 已有 1095 行基线）。这里只做请求拼装，安全边界仍在后端。
 */

import type { WorkbenchAnnotation } from '@/context/annotations'
import type {
  CodeIndexRootStatus,
  CommandResult,
  DocIndexRootStatus,
  DocSearchHit,
  GitCommitResult,
  GitDiffResult,
  GitPrResult,
  GitPushResult,
  GitRemoteStatus,
  GitStatusResult,
  WorkspaceRoot,
  WorkspaceSheetPreview,
  WorkspaceTextFile,
  WorkspaceTreeEntry,
  WorkspaceTreeResult,
} from '@/types/workspace'
import { getApiBase } from '@/utils/env'

interface WorkspaceApiDeps {
  request: <T>(url: string, options?: RequestInit) => Promise<T>
  getToken: () => string
  ensureTokenLoaded: () => Promise<void>
}

const BASE = getApiBase()

export function createWorkspaceApi({ request, getToken, ensureTokenLoaded }: WorkspaceApiDeps) {
  return {
    listWorkspaceRoots: () =>
      request<{ roots: WorkspaceRoot[] }>('/workspace/roots'),

    addWorkspaceRoot: (path: string, label?: string) =>
      request<{ root: WorkspaceRoot }>('/workspace/roots', {
        method: 'POST',
        body: JSON.stringify({ path, label }),
      }),

    removeWorkspaceRoot: (id: string) =>
      request<{ removed: WorkspaceRoot }>(`/workspace/roots/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),

    renameWorkspaceRoot: (id: string, label: string) =>
      request<{ root: WorkspaceRoot }>(`/workspace/roots/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ label }),
      }),

    workspaceTree: (rootId: string, path = '', showIgnored = false) => {
      const params = new URLSearchParams({ root_id: rootId, path })
      if (showIgnored) params.set('show_ignored', '1')
      return request<WorkspaceTreeResult>(`/workspace/tree?${params.toString()}`)
    },

    workspaceSheet: (rootId: string, path: string, options?: { sheet: string; start: number; version?: string }) => {
      const query = new URLSearchParams({ root_id: rootId, path })
      if (options) {
        query.set('sheet', options.sheet)
        query.set('start', String(options.start))
        if (options.version) query.set('version', options.version)
      }
      return request<WorkspaceSheetPreview>(`/workspace/xlsx?${query}`)
    },

    workspaceWrite: (rootId: string, path: string, content: string, baseHash: string) =>
      request<{ file: WorkspaceTextFile }>('/workspace/file', {
        method: 'PUT',
        body: JSON.stringify({ root_id: rootId, path, content, base_hash: baseHash }),
      }),

    /** 新建文件或目录（同名已存在时后端返回 409，不会覆盖）。 */
    workspaceCreateEntry: (rootId: string, path: string, kind: 'file' | 'dir') =>
      request<{ entry: { path: string; kind: 'file' | 'dir' } }>('/workspace/entry', {
        method: 'POST',
        body: JSON.stringify({ root_id: rootId, path, kind }),
      }),

    /** 删除文件或空目录（非空目录会被拒绝，避免递归误伤）。 */
    workspaceDeleteEntry: (rootId: string, path: string) =>
      request<{ removed: { path: string } }>('/workspace/entry', {
        method: 'DELETE',
        body: JSON.stringify({ root_id: rootId, path }),
      }),

    /** 重命名或移动（目标已存在时拒绝，不覆盖）。 */
    workspaceMoveEntry: (rootId: string, from: string, to: string) =>
      request<{ moved: { from: string; to: string } }>('/workspace/entry/move', {
        method: 'POST',
        body: JSON.stringify({ root_id: rootId, from, to }),
      }),

    workspaceRun: (
      rootId: string,
      command: string,
      timeoutMs = 60000,
      options: { allowNetwork?: boolean; runId?: string; signal?: AbortSignal } = {},
    ) =>
      request<CommandResult>('/workspace/run', {
        method: 'POST',
        body: JSON.stringify({
          root_id: rootId,
          command,
          timeout_ms: timeoutMs,
          ...(options.allowNetwork ? { allow_network: true } : {}),
          ...(options.runId ? { run_id: options.runId } : {}),
        }),
        ...(options.signal ? { signal: options.signal } : {}),
      }),

    workspaceCancel: (runId: string) =>
      request<{ cancelled: boolean }>('/workspace/run/cancel', {
        method: 'POST',
        body: JSON.stringify({ run_id: runId }),
      }),

    gitStatus: (rootId: string) =>
      request<GitStatusResult>(`/git/status?root_id=${encodeURIComponent(rootId)}`),

    gitDiff: (rootId: string, path: string, staged = false) => {
      const params = new URLSearchParams({ root_id: rootId, path })
      if (staged) params.set('staged', '1')
      return request<GitDiffResult>(`/git/diff?${params.toString()}`)
    },

    gitStage: (rootId: string, paths: string[]) =>
      request<GitStatusResult>('/git/stage', {
        method: 'POST',
        body: JSON.stringify({ root_id: rootId, paths }),
      }),

    gitDiscardWorktree: (rootId: string, paths: string[]) =>
      request<GitStatusResult & { reverted: string[] }>('/git/discard-worktree', {
        method: 'POST',
        body: JSON.stringify({ root_id: rootId, paths, confirm: true }),
      }),

    gitUnstage: (rootId: string, paths: string[]) =>
      request<GitStatusResult>('/git/unstage', {
        method: 'POST',
        body: JSON.stringify({ root_id: rootId, paths }),
      }),

    gitCommit: (rootId: string, message: string) =>
      request<GitCommitResult>('/git/commit', {
        method: 'POST',
        body: JSON.stringify({ root_id: rootId, message, confirm: true }),
      }),

    gitRemote: (rootId: string) =>
      request<GitRemoteStatus>(`/git/remote?root_id=${encodeURIComponent(rootId)}`),

    gitPush: (rootId: string) =>
      request<GitPushResult>('/git/push', {
        method: 'POST',
        body: JSON.stringify({ root_id: rootId, confirm: true }),
      }),

    gitPr: (rootId: string, title: string, body: string, base: string) =>
      request<GitPrResult>('/git/pr', {
        method: 'POST',
        body: JSON.stringify({ root_id: rootId, title, body, base, confirm: true }),
      }),

    codeIndexStatus: () => request<{ roots: CodeIndexRootStatus[] }>('/code-index/status'),

    codeIndexBuild: (rootId: string, force = false) =>
      request<{ ok: boolean; status: CodeIndexRootStatus }>('/code-index/build', {
        method: 'POST',
        body: JSON.stringify({ root_id: rootId, force }),
      }),

    docIndexStatus: (rootId?: string) => {
      const query = rootId ? `?root_id=${encodeURIComponent(rootId)}` : ''
      return request<{ roots: DocIndexRootStatus[] }>(`/doc-index/status${query}`)
    },

    docIndexBuild: (rootId: string, force = false) =>
      request<{ ok: boolean; status: DocIndexRootStatus }>('/doc-index/build', {
        method: 'POST',
        body: JSON.stringify({ root_id: rootId, force }),
      }),

    docIndexSearch: (q: string, rootId?: string, limit = 20, signal?: AbortSignal) => {
      const params = new URLSearchParams({ q, limit: String(limit) })
      if (rootId) params.set('root_id', rootId)
      return request<{ hits: DocSearchHit[] }>(`/doc-index/search?${params.toString()}`, { signal })
    },

    workspaceSearch: (rootId: string, q: string, showIgnored = false, signal?: AbortSignal) => {
      const params = new URLSearchParams({ root_id: rootId, q })
      if (showIgnored) params.set('show_ignored', '1')
      return request<{ query: string; entries: WorkspaceTreeEntry[]; truncated: boolean; scanned: number }>(
        `/workspace/search?${params.toString()}`,
        { signal },
      )
    },

    workspaceFile: (rootId: string, path: string) => {
      const params = new URLSearchParams({ root_id: rootId, path })
      return request<{ file: WorkspaceTextFile }>(`/workspace/file?${params.toString()}`)
    },

    workspaceBlob: async (rootId: string, path: string): Promise<Blob> => {
      await ensureTokenLoaded()
      const params = new URLSearchParams({ root_id: rootId, path })
      const token = getToken()
      const res = await fetch(`${BASE}/workspace/blob?${params.toString()}`, {
        headers: token ? { 'X-Maxma-Token': token } : undefined,
      })
      if (!res.ok) {
        let message = `文件读取失败 (${res.status})`
        try {
          const body = await res.json() as { error?: { message?: unknown } }
          if (typeof body.error?.message === 'string') message = body.error.message
        } catch { /* 二进制错误体或空体 */ }
        throw new Error(message)
      }
      return res.blob()
    },

    /** 工作台批注线程：localStorage 是即时缓存，这里负责跨重启/跨窗口落盘。 */
    annotationThreads: (sessionId: string) =>
      request<{ threads: WorkbenchAnnotation[] }>(`/annotations?session_id=${encodeURIComponent(sessionId)}`),

    syncAnnotationThreads: (sessionId: string, threads: WorkbenchAnnotation[]) =>
      request<{ ok: boolean; count: number }>('/annotations/sync', {
        method: 'PUT',
        body: JSON.stringify({ session_id: sessionId, threads }),
      }),

    /** EventSource 不能带自定义头；预览监听走 query token（同 Cowork SSE）。 */
    prepareWorkspaceWatch: async (rootId: string, path: string): Promise<string> => {
      await ensureTokenLoaded()
      const params = new URLSearchParams({ root_id: rootId, path, token: getToken() })
      return `${BASE}/workspace/watch?${params.toString()}`
    },
  }
}
