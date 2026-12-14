/** MCP 服务器配置类型定义 */

export type MCPTransport = 'stdio' | 'streamable_http'

export interface MCPServerInfo {
  server_id: string
  transport: MCPTransport
  enabled: boolean
  description: string
  tool_count: number
  // 阶段 4.1：工具级 allowlist / blocklist
  allowed_tools?: string[] | null
  blocked_tools?: string[] | null
  // TLS 校验开关（仅 streamable_http）
  tls_verify?: boolean
  /** pi MCP 工具暴露策略：codemode / deferred / direct / hidden。 */
  exposure?: MCPExposure
  /** 单工具覆盖，键为工具名或 `*` 通配模式。 */
  tool_exposure?: Record<string, MCPExposure> | null
  /** MCP 协议版本：auto 或 2026-07-28。 */
  protocol?: MCPProtocol
}

export type MCPExposure = 'codemode' | 'deferred' | 'direct' | 'hidden'
export type MCPProtocol = 'auto' | '2026-07-28'

export interface MCPServerConfig extends MCPServerInfo {
  // stdio 专用
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  // streamable_http 专用
  url?: string
  headers?: Record<string, string>
  timeout?: number
}

export interface ListMCPServersResponse {
  servers: MCPServerInfo[]
  tool_count: number
}

export interface MCPServerCreateBody {
  server_id: string
  transport: MCPTransport
  enabled?: boolean
  description?: string
  // 阶段 4.1
  allowed_tools?: string[] | null
  blocked_tools?: string[] | null
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  // 阶段 4.3
  url?: string
  headers?: Record<string, string>
  timeout?: number
  tls_verify?: boolean
  exposure?: MCPExposure
  tool_exposure?: Record<string, MCPExposure> | null
  protocol?: MCPProtocol
}

export interface MCPServerUpdateBody {
  enabled?: boolean
  description?: string
  // 阶段 4.1
  allowed_tools?: string[] | null
  blocked_tools?: string[] | null
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  // 阶段 4.3
  url?: string
  headers?: Record<string, string>
  timeout?: number
  tls_verify?: boolean
  exposure?: MCPExposure
  tool_exposure?: Record<string, MCPExposure> | null
  protocol?: MCPProtocol
}

// OMP 自动发现的 MCP 服务器
export interface DiscoveredServer {
  id: string
  name: string
  status: string
  tools?: string[]
}

// 阶段 4.1：列出某个 MCP 服务器所有工具名（供前端勾选 allowlist）
export interface MCPServerToolsResponse {
  server_id: string
  tools: string[]
}

// ── Smithery Registry 市场 ──

export interface RegistryServer {
  name: string
  display_name: string
  description: string
  author: string
  downloads: number
  icon_url: string
  verified: boolean
}

export interface RegistryListResponse {
  servers: RegistryServer[]
  total: number
  page: number
  page_size: number
}

export interface RegistryInstallResponse {
  status: string
  server: Record<string, unknown>
  registry_name: string
  servers: MCPServerInfo[]
  tool_count: number
}

export interface ModelScopeMcpServer {
  id: string
  name: string
  description: string
  author: string
  logo_url?: string
  source_url?: string
  view_count?: number
}

export interface ModelScopeMcpListResponse {
  servers: ModelScopeMcpServer[]
  total: number
  page: number
  page_size: number
}

// ── OAuth 授权 ──

export interface OAuthAuthorizeResponse {
  auth_url: string
  state: string
  server_name: string
}

export interface OAuthStatusResponse {
  server_name: string
  authorized: boolean
  status: 'not_authorized' | 'active' | 'expired'
  token_type?: string
  scope?: string
  authorized_at?: number
  expires_at?: number
  has_refresh_token?: boolean
  /** M2：凭据来源（pi 原生 / 旧 YAML / 无）。 */
  source?: 'pi' | 'legacy' | 'none'
}
