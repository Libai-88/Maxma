/**
 * api/settings-panels.ts — 配置面板（语音 / 子 Agent / 扩展更新）的 API 分片。
 *
 * 从 api/index.ts 拆出来，避免主 API 文件继续变胖（体量棘轮上限 800 行）。
 * 三组面板都是「读写一个 JSON 对象」，形状一致，放同一处便于对照。
 * 校验与默认值都在后端 `routes/settings-panels.ts`，这里只做请求拼装。
 */

export interface TtsConfig {
  enabled: boolean
  provider: 'system' | 'custom'
  voice: string
  speed: number
  pitch: number
  auto_read: boolean
}

export interface SubAgentConfig {
  enabled: boolean
  max_concurrent: number
  timeout_seconds: number
}

/**
 * 扩展自动更新设置。默认全关——更新会替换磁盘上的可执行代码，
 * 更新权在用户手上。
 */
export interface ExtensionUpdateConfig {
  /** 启动时检查一次（只读，不写盘）。 */
  check_on_startup: boolean
  /** 发现新版本时自动安装。 */
  auto_update: boolean
  /** 自动更新的范围：patch 只升补丁版，all 任何新版本。 */
  auto_update_scope: 'patch' | 'all'
  /** 后台检查间隔（分钟）。0 = 关。 */
  check_interval_minutes: number
}

interface SettingsPanelsApiDeps {
  request: <T>(url: string, options?: RequestInit) => Promise<T>
}

export function createSettingsPanelsApi({ request }: SettingsPanelsApiDeps) {
  return {
    // ── 语音 ──
    getTtsConfig: () =>
      request<TtsConfig>('/settings/tts'),

    updateTtsConfig: (config: Partial<TtsConfig>) =>
      request<TtsConfig>('/settings/tts', { method: 'PUT', body: JSON.stringify(config) }),

    // ── 子 Agent ──
    getSubAgentConfig: () =>
      request<SubAgentConfig>('/settings/sub-agents'),

    updateSubAgentConfig: (config: Partial<SubAgentConfig>) =>
      request<SubAgentConfig>('/settings/sub-agents', { method: 'PUT', body: JSON.stringify(config) }),

    // ── 扩展自动更新 ──
    getExtensionUpdateConfig: () =>
      request<ExtensionUpdateConfig>('/settings/extension-updates'),

    updateExtensionUpdateConfig: (config: Partial<ExtensionUpdateConfig>) =>
      request<ExtensionUpdateConfig>('/settings/extension-updates', {
        method: 'PUT',
        body: JSON.stringify(config),
      }),
  }
}
