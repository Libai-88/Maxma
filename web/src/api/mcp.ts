/**
 * api/mcp.ts — MCP 服务器与 Registry / ModelScope / OAuth 的 API 分片。
 *
 * 从 api/index.ts 拆出来（体量棘轮）。这里只做请求拼装，进程管理与
 * 安全边界仍在后端。
 */

import type { DiscoveredServer, ListMCPServersResponse, MCPServerConfig, MCPServerCreateBody, MCPServerInfo, MCPServerToolsResponse, MCPServerUpdateBody, ModelScopeMcpListResponse, OAuthAuthorizeResponse, OAuthStatusResponse, RegistryInstallResponse, RegistryListResponse } from '@/types'

type Request = <T>(url: string, options?: RequestInit) => Promise<T>

export function createMcpApi(request: Request) {
  return {
    listMcpServers: () =>
      request<ListMCPServersResponse>('/mcp/servers'),

    getMcpServer: (serverId: string) =>
      request<MCPServerConfig>(`/mcp/servers/${encodeURIComponent(serverId)}`),

    createMcpServer: (body: MCPServerCreateBody) =>
      request<MCPServerConfig & { status: string; servers: MCPServerInfo[]; tool_count: number }>('/mcp/servers', {
        method: 'POST',
        body: JSON.stringify(body),
      }),

    updateMcpServer: (serverId: string, body: MCPServerUpdateBody) =>
      request<MCPServerConfig & { status: string; servers: MCPServerInfo[]; tool_count: number }>(`/mcp/servers/${encodeURIComponent(serverId)}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      }),

    deleteMcpServer: (serverId: string) =>
      request<MCPServerConfig & { status: string; servers: MCPServerInfo[]; tool_count: number }>(`/mcp/servers/${encodeURIComponent(serverId)}`, {
        method: 'DELETE',
      }),

    // 阶段 4.1：列出某 MCP 服务器加载的所有工具名（供前端勾选 allowlist）
    listMcpServerTools: (serverId: string) =>
      request<MCPServerToolsResponse>(`/mcp/servers/${encodeURIComponent(serverId)}/tools`),

    // MCP-WIRE-001：热加载 MCP 配置到所有活跃会话（保存/删除/启停后调用，
    // 否则新配置仅在新会话生效）
    reloadMcp: () =>
      request<{ status: string; reloaded: number }>('/mcp/reload', { method: 'POST' }),

    // 获取 OMP 自动发现的 MCP 服务器
    listMcpDiscovered: () =>
      request<DiscoveredServer[]>('/mcp/discovered'),

    // 测试 MCP 服务器连接（stdio 命令解析 + 子进程启动探测 / URL 类 HTTP 可达性探测）
    testMcpConnection: (body:
      | { server_id: string }
      | { command: string; args: string[]; env: Record<string, string>; transport?: string; url?: string }) =>
      request<{
        success: boolean
        error: string | null
        resolved_command: string
        tool_count?: number
        server_name?: string
        protocol_version?: string
        stderr_tail?: string
        hint?: string
      }>('/mcp/test-connection', {
        method: 'POST',
        body: JSON.stringify(body),
      }),

    // ── MCP Registry 市场（Smithery 代理） ──

    getMcpRegistry: (params?: { q?: string; page?: number; page_size?: number }) => {
      const qs = new URLSearchParams()
      if (params?.q) qs.set('q', params.q)
      if (params?.page) qs.set('page', String(params.page))
      if (params?.page_size) qs.set('page_size', String(params.page_size))
      const query = qs.toString()
      return request<RegistryListResponse>(`/mcp/registry${query ? `?${query}` : ''}`)
    },

    installMcpFromRegistry: (name: string, body?: { server_id?: string; config?: Record<string, unknown> }) =>
      request<RegistryInstallResponse>('/mcp/registry/install', {
        method: 'POST',
        body: JSON.stringify({ name, ...body }),
      }),

    searchModelScopeMcp: (params?: { q?: string; page?: number }) => {
      const qs = new URLSearchParams()
      if (params?.q) qs.set('q', params.q)
      if (params?.page) qs.set('page', String(params.page))
      return request<ModelScopeMcpListResponse>(`/mcp/modelscope${qs.size ? `?${qs}` : ''}`)
    },

    getModelScopeMcpDetail: (serverId: string) =>
      request<{ id: string; name: string; description: string; server_config: unknown[] }>('/mcp/modelscope/' + encodeURIComponent(serverId)),

    installModelScopeMcp: (serverId: string, env?: Record<string, string>) =>
      request<RegistryInstallResponse>('/mcp/modelscope/install', {
        method: 'POST', body: JSON.stringify({ server_id: serverId, env }),
      }),

    // ── MCP OAuth 授权 ──

    mcpOAuthAuthorize: (serverName: string, options?: { client_id?: string; auth_endpoint?: string; redirect_uri?: string; scope?: string }) =>
      request<OAuthAuthorizeResponse>('/mcp/oauth/authorize', {
        method: 'POST',
        body: JSON.stringify({ server_name: serverName, ...options }),
      }),

    mcpOAuthStatus: (serverName: string) =>
      request<OAuthStatusResponse>(`/mcp/oauth/status/${encodeURIComponent(serverName)}`),

    mcpOAuthLogout: (serverName: string) =>
      request<{ ok: boolean; server_name: string; removed: boolean }>('/mcp/oauth/logout', {
        method: 'POST',
        body: JSON.stringify({ server_name: serverName }),
      }),
  }
}
