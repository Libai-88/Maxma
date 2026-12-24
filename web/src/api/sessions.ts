/**
 * api/sessions.ts — 会话 API 分片。
 *
 * 从 api/index.ts 拆出来（体量棘轮）。这里只做请求拼装，会话生命周期与
 * 内核状态仍由后端 `routes/sessions.ts` 负责。
 *
 * `sessPath` 是会话 id 的**唯一编码点**（id 可能含 `/`、`+`、空格），
 * 26 处调用全在本文件内，因此随本分片一起搬走。
 */

import type { CreateSessionResponse, ListSessionsResponse, SessionHistoryResponse, SessionPermissionModeResponse, PermissionMode, PiUsage } from '@/types'
import { deleteSessionDeckCache } from '@/lib/deckStorage'
import { deleteSessionCanvasCache } from '@/components/workbench/design/designCanvasStorage'
import { useSessionRuntimeStore } from '@/stores/sessionRuntime'
import { useRuntimeRunsStore } from '@/stores/runtimeRuns'
import { clearWorkbenchBufferForSession } from '@/lib/workbenchEventBuffer'

export async function applySessionDeletion(sessionId: string): Promise<void> {
  clearWorkbenchBufferForSession(sessionId)
  useRuntimeRunsStore.getState().clearSession(sessionId)
  useSessionRuntimeStore.getState().markDeleted(sessionId)
  await Promise.all([deleteSessionDeckCache(sessionId), deleteSessionCanvasCache(sessionId)])
}

type Request = <T>(url: string, options?: RequestInit) => Promise<T>

/** 会话级路由前缀（唯一编码点：会话 id 可能含 `/`、`+`、空格）。
 *  协作分片（plugins.ts 的分享/快照）也用它，因此导出。 */
export const sessPath = (id: string) => `/sessions/${encodeURIComponent(id)}`

export function createSessionsApi(request: Request) {
  return {
    /**
     * cwd 省略 = 使用当前 workspace.root 设置；
     * cwd 为 null = 明确使用应用默认目录（不受旧设置影响）；
     * cwd 为字符串 = 在该工作区创建会话。
     */
    createSession: (cwd?: string | null) =>
      request<CreateSessionResponse>('/sessions', {
        method: 'POST',
        ...(cwd !== undefined ? { body: JSON.stringify({ cwd }) } : {}),
      }),

    listSessions: () =>
      request<ListSessionsResponse>('/sessions'),

    /** 磁盘上的历史会话（重启后仍可见）；`active` 标记是否已在本进程 hub 中。 */
    listSessionHistory: (limit: number = 50, offset: number = 0, query: string = '') => {
      const params = new URLSearchParams({ limit: String(limit), offset: String(offset) })
      const q = query.trim()
      if (q) params.set('query', q)
      return request<SessionHistoryResponse>(`/sessions/history?${params.toString()}`)
    },

    /** 把历史会话恢复到内核（id 不变，前端 turns 缓存/WS 直接接上）。 */
    resumeSession: (id: string) =>
      request<{
        session_id: string
        resumed: boolean
        active: boolean
        cwd?: string
        diagnostics?: Array<{ type: 'info' | 'warning' | 'error'; message: string }>
        model_fallback?: string
      }>(
        `${sessPath(id)}/resume`,
        { method: 'POST' },
      ),

    getMessages: (id: string, limit: number = 50, before?: number) => {
      const query = new URLSearchParams({ limit: String(limit) })
      if (typeof before === 'number') query.set('before', String(before))
      return request<{
        session_id: string
        messages: Array<{
          role: string
          content: string
          blocks?: import('@/hooks/chatTurns').BackendMessageBlock[]
          tool_call_id?: string
          tool_name?: string
          is_error?: boolean
          duration_ms?: number
          /** pi 的 assistant 消息原始用量（清掉本地缓存后靠它重建每轮脚注）。 */
          usage?: PiUsage | null
          provider?: string | null
          model?: string | null
          timestamp?: number
        }>
        total?: number
        start_index?: number
        has_more?: boolean
        source?: string
      }>(`${sessPath(id)}/messages?${query.toString()}`)
    },

    /** 历史图片按需取回（HISTORY-IMAGE-001）：get_messages 对大图只回 image_ref。 */
    getMessageImage: (id: string, message: number, block: number) =>
      request<{ data: string; mimeType: string; bytes: number }>(
        `${sessPath(id)}/message-image?message=${message}&block=${block}`,
      ),

    /** 当前分支最后一条 assistant 的纯文本（/copy 用）。 */
    getLastAssistantText: (id: string) =>
      request<{ session_id: string; text: string; timestamp: number | null }>(
        `${sessPath(id)}/last-assistant-text`,
      ),

    deleteSession: async (id: string) => {
      const result = await request<{ status: string }>(sessPath(id), { method: 'DELETE' })
      if (result.status === 'deleted') await applySessionDeletion(id)
      return result
    },

    batchDeleteSessions: async (sessionIds: string[]) => {
      const result = await request<{ deleted: string[], count: number }>(`/sessions/batch-delete`, {
        method: 'POST',
        body: JSON.stringify({ session_ids: sessionIds }),
      })
      await Promise.all(result.deleted.map(applySessionDeletion))
      return result
    },

    clearTempSessions: async () => {
      const result = await request<{ deleted: string[], count: number }>(`/sessions/clear-temp`, { method: 'POST' })
      await Promise.all(result.deleted.map(applySessionDeletion))
      return result
    },

    // UX-CLEAR-001：清空会话消息（后端销毁 sidecar 会话 + 清空持久化历史）
    clearSessionMessages: (id: string) =>
      request<{ status: string, cleared_turns: number }>(`${sessPath(id)}/messages`, { method: 'DELETE' }),

    // GAP-B3-001：会话闲置回顾（基于当前会话上下文生成简短进展总结）
    recapSession: (id: string) =>
      request<{ answer: string, status: string }>(`${sessPath(id)}/recap`, { method: 'POST' }),

    // GAP-CMD-001：压缩上下文历史（斜杠命令 /compact）；customInstructions
    // 对应 pi 官方 `/compact [instructions]`，用于聚焦摘要重点。
    compactSession: (id: string, keepLast: number = 20, customInstructions?: string) =>
      request<{ compressed: boolean, removed_count: number, tokens_before?: number | null, tokens_after?: number | null, detail: string }>(
        `${sessPath(id)}/compact?keep_last=${keepLast}`,
        {
          method: 'POST',
          body: JSON.stringify(
            customInstructions?.trim()
              ? { custom_instructions: customInstructions.trim() }
              : {},
          ),
        },
      ),

    getSessionPermissionMode: (sessionId: string) =>
      request<SessionPermissionModeResponse>(
        `${sessPath(sessionId)}/permission-mode`,
      ),

    setSessionPermissionMode: (sessionId: string, permissionMode: PermissionMode) =>
      request<SessionPermissionModeResponse>(
        `${sessPath(sessionId)}/permission-mode`,
        {
          method: 'PUT',
          body: JSON.stringify({ permission_mode: permissionMode }),
        },
      ),

    /** R5：在 enabledModels 范围内切到下一个/上一个模型。 */
    cycleSessionModel: (sessionId: string, direction: 'forward' | 'backward' = 'forward', patterns?: string[]) =>
      request<{
        model: { provider: string; id: string; name?: string; thinking_level?: string } | null
        is_scoped: boolean
        diagnostics?: Array<{ type: string; code?: string; pattern?: string; message: string }>
      }>(
        `${sessPath(sessionId)}/cycle-model`,
        {
          method: 'POST',
          body: JSON.stringify({
            direction,
            ...(patterns !== undefined ? { patterns } : {}),
          }),
        },
      ),

    // Server-side feature flag controls availability. No client-side opt-in is needed.
    undoMessages: (sessionId: string, n: number = 1) =>
      request<{ deleted_count: number }>(`${sessPath(sessionId)}/undo?n=${n}`, { method: 'POST' }),

    // ── 会话树（TREE-001..004）──
    /** 整棵会话树（append-only entry 树 + 活动 leaf）。 */
    getSessionTree: (sessionId: string) =>
      request<{
        session_id: string
        leaf_id: string | null
        session_name: string | null
        entry_count: number
        tree: Array<{
          id: string
          parentId: string | null
          type: string
          role: string | null
          preview: string
          timestamp: string | null
          label: string | null
          isLeaf: boolean
          children: Array<unknown>
        }>
      }>(`${sessPath(sessionId)}/tree`),

    /** 给树节点打标签；空字符串清除。 */
    setTreeLabel: (sessionId: string, targetId: string, label: string) =>
      request<{ ok: boolean; entry_id: string; target_id: string; label: string | null }>(
        `${sessPath(sessionId)}/tree/label`,
        { method: 'PUT', body: JSON.stringify({ target_id: targetId, label }) },
      ),

    /** 把 leaf 移到某个 entry（不删除任何条目）。 */
    navigateTree: (sessionId: string, targetId: string, summarize = false) =>
      request<{ cancelled: boolean; aborted?: boolean; leaf_id: string | null; editor_text?: string | null }>(
        `${sessPath(sessionId)}/tree/navigate`,
        { method: 'POST', body: JSON.stringify({ target_id: targetId, summarize }) },
      ),

    /** 从某条 entry 分出新会话，返回新 session_id（已 resume 成活会话）。 */
    forkSession: (sessionId: string, entryId: string) =>
      request<{ session_id: string; source_session_id: string; entry_id: string; entry_count: number }>(
        `${sessPath(sessionId)}/tree/fork`,
        { method: 'POST', body: JSON.stringify({ entry_id: entryId }) },
      ),

    /** 会话重命名（空串 = 清除名称）。 */
    setSessionName: (sessionId: string, name: string) =>
      request<{ session_id: string; name: string | null }>(
        `${sessPath(sessionId)}/name`,
        { method: 'PUT', body: JSON.stringify({ name }) },
      ),

    /** 取消正在进行的压缩/分支摘要（provider 卡住时用）。 */
    abortCompaction: (sessionId: string, what?: 'branch_summary') =>
      request<{ session_id: string; ok: boolean; aborted: string; compacting: boolean }>(
        `${sessPath(sessionId)}/compact/abort`,
        { method: 'POST', body: JSON.stringify(what ? { what } : {}) },
      ),

    /** 当前模型实际支持的思考档位（pi 按模型裁剪）。 */
    getThinkingLevels: (sessionId: string) =>
      request<{ session_id: string; available: string[]; current: string }>(
        `${sessPath(sessionId)}/thinking-levels`,
      ),

    /** 切到下一个思考档位；模型不支持思考时 supported=false，不伪装成功。 */
    cycleThinkingLevel: (sessionId: string) =>
      request<{
        session_id: string;
        ok: boolean;
        supported: boolean;
        level: string;
        available: string[];
      }>(`${sessPath(sessionId)}/thinking-level/cycle`, { method: 'POST' }),

    /** 取消 pi 自动重试的退避等待；没有在重试时 aborted=false。 */
    abortRetry: (sessionId: string) =>
      request<{ session_id: string; ok: boolean; aborted: boolean; is_retrying: boolean }>(
        `${sessPath(sessionId)}/retry/abort`,
        { method: 'POST' },
      ),

    /**
     * 用户 shell 模式（pi 的 `!` / `!!`）：直接执行命令，不经过模型。
     * excludeFromContext=true 时输出只留在会话历史，不进入下一轮模型上下文。
     */
    runShell: (sessionId: string, command: string, excludeFromContext = false) =>
      request<{
        session_id: string;
        ok: boolean;
        execution_id: string;
        output: string;
        exit_code: number | null;
        cancelled: boolean;
        truncated: boolean;
        full_output_path?: string;
        full_output_error?: string;
        exclude_from_context: boolean;
      }>(
        `${sessPath(sessionId)}/shell`,
        {
          method: 'POST',
          body: JSON.stringify({ command, exclude_from_context: excludeFromContext }),
        },
      ),

    /** 取消正在执行的用户 shell（pi abortBash）。 */
    abortShell: (sessionId: string) =>
      request<{ session_id: string; ok: boolean; aborted: boolean; running: boolean }>(
        `${sessPath(sessionId)}/shell/abort`,
        { method: 'POST', body: '{}' },
      ),

    /** 重新加载扩展/技能/模板，不重建会话（历史与分支保留）。 */
    reloadSessionResources: (sessionId: string) =>
      request<{
        session_id: string;
        ok: boolean;
        templates: number;
        tools: number;
        tool_names: string[];
        tool_sources: Array<{
          name: string;
          exposure: string;
          path?: string;
          default_active?: boolean;
        }>;
      }>(
        `${sessPath(sessionId)}/reload`,
        { method: 'POST' },
      ),

    /**
     * 把某条 entry 从未来模型上下文中移除（不删历史、不改界面、不改计费）。
     * pi 的 `appendContextEdit(targetId, null)`。
     */
    editContext: (sessionId: string, targetId: string, options?: { omit?: boolean; replacement?: string }) =>
      request<{ ok: boolean; edit_id: string; target_id: string; omitted: boolean }>(
        `${sessPath(sessionId)}/context-edit`,
        {
          method: 'POST',
          body: JSON.stringify({
            target_id: targetId,
            omit: options?.omit !== false,
            ...(options?.replacement !== undefined ? { replacement: options.replacement } : {}),
          }),
        },
      ),

    /** 导出会话为 JSONL（pi 原始格式，可被 /import 读回）。 */
    exportSessionJsonl: (sessionId: string, outputPath?: string) =>
      request<{ session_id: string; path: string | null }>(
        `${sessPath(sessionId)}/export/jsonl`,
        { method: 'POST', body: JSON.stringify(outputPath ? { output_path: outputPath } : {}) },
      ),

    /** pi 的会话状态（含虚拟模型路由后的实际模型）。 */
    getSessionState: (sessionId: string) =>
      request<{
        session_id: string
        model: { provider: string; id: string; name: string } | null
        routed_model: { provider: string; id: string; name: string; thinking_level: string | null } | null
        thinking_level: string
        is_streaming: boolean
        is_idle: boolean
        session_name: string | null
      }>(`${sessPath(sessionId)}/state`),

    /** pi 发现的提示词模板（文件名即斜杠命令）。 */
    getPromptTemplates: (sessionId: string) =>
      request<{
        session_id: string
        templates: Array<{ name: string; description: string; argument_hint?: string; source: string }>
      }>(`${sessPath(sessionId)}/prompt-templates`),

    /** pi 扩展注册的斜杠命令（由扩展 handler 执行，不是提示词模板）。 */
    getCommands: (sessionId: string) =>
      request<{
        session_id: string
        commands: Array<{ name: string; description?: string; source: string; scope?: string }>
      }>(`${sessPath(sessionId)}/commands`),

    /** 原始 append-only entries（含废弃分支/压缩摘要，不是界面消息投影）。 */
    getEntries: (sessionId: string, limit?: number, since?: string) => {
      const query = new URLSearchParams();
      if (limit) query.set('limit', String(limit));
      if (since) query.set('since', since);
      const suffix = query.toString() ? `?${query.toString()}` : '';
      return request<{
        session_id: string;
        entries: unknown[];
        total: number;
        truncated: boolean;
        since?: string;
        leaf_id: string | null;
      }>(`${sessPath(sessionId)}/entries${suffix}`);
    },

    /** 导入 pi JSONL（或裸 entries）为新会话，不覆盖当前会话。 */
    importSession: (content: string, name?: string, cwd?: string) =>
      request<{ session_id: string; session_file: string; entry_count: number; active: boolean }>(
        '/sessions/import',
        {
          method: 'POST',
          body: JSON.stringify({
            content,
            ...(name ? { name } : {}),
            ...(cwd ? { cwd } : {}),
          }),
        },
      ),

    /** 克隆当前会话（复制完整历史，不改源会话）。 */
    cloneSession: (sessionId: string) =>
      request<{ session_id: string; source_session_id: string; entry_count: number }>(
        `${sessPath(sessionId)}/clone`,
        { method: 'POST', body: '{}' },
      ),

    /** 清空 steer/followUp 队列。 */
    clearQueue: (sessionId: string) =>
      request<{ session_id: string; ok: boolean; steering: string[]; follow_up: string[]; cleared: number }>(
        `${sessPath(sessionId)}/queue/clear`,
        { method: 'POST', body: '{}' },
      ),

    /**
     * 下一轮提示建议（输入框上方 chips）。
     * 后端保证不 5xx：模型不可用时返回 source=fallback 的模板建议。
     */
    nextPrompts: (sessionId: string, payload: { question: string; answer: string; provider?: string; model?: string }) =>
      request<{ suggestions: string[]; source: 'model' | 'fallback' }>(
        `${sessPath(sessionId)}/next-prompts`,
        { method: 'POST', body: JSON.stringify(payload) },
      ),

    /** 会话统计（覆盖含被压缩历史在内的全部 entry）。 */
    getSessionStats: (sessionId: string) =>
      request<Record<string, unknown>>(`${sessPath(sessionId)}/stats`),

    /** 导出会话为 HTML。 */
    exportSessionHtml: (sessionId: string, outputPath?: string) =>
      request<{ session_id: string; path: string | null }>(
        `${sessPath(sessionId)}/export`,
        { method: 'POST', body: JSON.stringify(outputPath ? { output_path: outputPath } : {}) },
      ),
  }
}
