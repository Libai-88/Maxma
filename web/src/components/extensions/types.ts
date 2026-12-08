/**
 * components/extensions/types.ts - 扩展页的局部类型与分类表。
 *
 * 从 `views/ExtensionView.tsx` 抽出(体量棘轮)。这些类型只服务本页三个面板,
 * 因此就近放置,不塞进已经 1100 行的 `@/types`。
 */

/**
 * 注意:`@/types` 里也有一个 `ToolInfo`(`GET /tools` 的返回,`description` 必填)。
 * 这里是 `GET /capabilities` 的形状,多一个 `source` 且 `description` 可选。
 * 两者来源不同,故意不合并--合并就得放宽其中一边的契约。
 */

export interface ToolInfo {
  name: string
  label?: string
  description?: string
  category?: string
  builtin?: boolean
  source?: string
}

export interface McpServerInfo {
  id?: string
  name?: string
  status?: string
  tool_count?: number
}

export interface CapabilitiesData {
  tools?: ToolInfo[]
  mcp_servers?: McpServerInfo[]
  system?: { sidecar_available?: boolean; session_count?: number }
}

export interface MarketSkill {
  slug: string
  name?: string
  description?: string
  description_zh?: string
  source?: string
  ownerName?: string
  downloads?: number
  stars?: number
}

export interface DiscoveredSkill {
  name: string
  description: string
  source: string
  base_dir?: string
  file_path?: string
}

// 工具分类的中文名与固定展示顺序(未列出的分类排在末尾)。
export const TOOL_CATEGORY_LABELS: Record<string, string> = {
  file: '文件操作',
  code: '代码',
  web: '网络',
  system: '系统',
  interactive: '交互',
  memory: '记忆',
  skills: '技能',
  office: '办公文件',
  doc: '文档',
  fun: '趣味',
}

export const TOOL_CATEGORY_ORDER = ['file', 'code', 'web', 'memory', 'office', 'doc', 'system', 'interactive', 'skills', 'fun']
