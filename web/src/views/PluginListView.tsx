import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { X, Settings, Search } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { focusRing } from '@/lib/ui'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { PluginRestartNotice } from '@/components/common/PluginRestartNotice'
import { PageFrame, PageHeader } from '@/components/layout/PageFrame'
import { LoadingState } from '@/components/ui/surface'
import { usePluginStore } from '@/stores/plugin'
import { useCapabilitiesStore } from '@/stores/capabilities'
import type { Plugin, PluginCategory } from '@/types/plugin'

/**
 * 「插件」管理页（等价移植自 PluginListView.vue）。
 *
 * 能力诚实（CAP-HONESTY-001）：`capabilities.features.plugins.marketplace`
 * 为 false（当前发布状态）时，POST /api/plugins/install 对任何未随包分发的
 * spec 一律回 501。因此这里按 marketplace 标志分支：
 *   - 开：网络安装（npm 包名 / GitHub URL / git URL），未来安全评审落地后启用
 *   - 关：只暴露「启用随包分发的插件」，不渲染网络安装入口，并拒绝网络来源的写入
 */

// 本地契约：store 由另一个 agent 同时产出，这里只声明本视图消费的成员，
// 保证在 store 精确类型落地前本文件也能独立通过 tsc。
const CATEGORY_OPTIONS: { value: PluginCategory | ''; label: string }[] = [
  { value: '', label: '所有分类' },
  { value: 'productivity', label: '生产力' },
  { value: 'development', label: '开发工具' },
  { value: 'ai-assistant', label: 'AI 助手' },
  { value: 'integration', label: '集成' },
  { value: 'utility', label: '实用工具' },
  { value: 'other', label: '其他' },
]

/** 网络来源（URL / git / GitHub）判定：marketplace 关闭时这些来源一律拒绝写入。 */
function looksLikeNetworkSpec(spec: string): boolean {
  const s = spec.trim().toLowerCase()
  return (
    s.includes('://') ||
    s.startsWith('git+') ||
    s.startsWith('github:') ||
    s.includes('github.com/') ||
    s.includes('gitlab.com/') ||
    s.includes('bitbucket.org/')
  )
}

export default function PluginListView() {
  const navigate = useNavigate()
  const store = usePluginStore()
  const caps = useCapabilitiesStore()

  const [installSpec, setInstallSpec] = useState('')
  const [localError, setLocalError] = useState('')

  // 搜索 / 过滤：纯本地 state + useMemo，store 不再参与派生。
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<PluginCategory | ''>('')
  const [enabled, setEnabled] = useState<'' | 'true' | 'false'>('')

  const marketplaceEnabled = caps.capabilities?.features?.plugins?.marketplace === true

  const installBoxTitle = marketplaceEnabled ? '安装插件' : '启用随包分发的插件'
  const installPlaceholder = marketplaceEnabled
    ? 'npm 包名 / GitHub URL / git URL...'
    : '插件标识，例如 codearts-auth'
  const installActionLabel = marketplaceEnabled ? '安装' : '启用'
  const installNote = marketplaceEnabled
    ? '安装来源需先通过安全评审（下载校验、体积与条目上限、路径穿越防护）。'
    : '当前仅支持启用随 Maxma 分发的插件；从网络安装第三方插件需要先通过安全评审，' +
      '该能力位（plugins.marketplace）开启后此输入框才会接受 npm / GitHub 来源。'
  const emptyListDesc = marketplaceEnabled
    ? '在上方输入 npm 包名或 GitHub URL 安装插件。'
    : '在上方输入插件标识（如 codearts-auth）即可启用随包分发的插件。'

  useEffect(() => {
    void caps.fetchCapabilities()
    // loadPlugins 失败会 throw，错误已写进 store.error；这里必须接住，
    // 否则成为未处理的 Promise 拒绝。
    void store.loadPlugins().catch(() => {})
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const filteredPlugins = useMemo(() => {
    let result = store.plugins
    if (query) {
      const q = query.toLowerCase()
      result = result.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.description?.toLowerCase().includes(q) ||
          p.tags?.some((t) => t.toLowerCase().includes(q)),
      )
    }
    if (category) result = result.filter((p) => p.category === category)
    if (enabled !== '') result = result.filter((p) => p.enabled === (enabled === 'true'))
    return result
  }, [store.plugins, query, category, enabled])

  function emitFilter(nextQuery: string, nextCategory: PluginCategory | '', nextEnabled: '' | 'true' | 'false') {
    setQuery(nextQuery)
    setCategory(nextCategory)
    setEnabled(nextEnabled)
  }

  async function handleInstall() {
    const spec = installSpec.trim()
    if (!spec || store.installing) return
    setLocalError('')
    // marketplace=false：隐藏了网络安装入口，也拒绝把网络来源写进安装接口
    if (!marketplaceEnabled && looksLikeNetworkSpec(spec)) {
      setLocalError('当前未开启第三方插件网络安装，仅支持启用随包分发的插件标识。')
      return
    }
    try {
      await store.installPlugin({ spec })
      setInstallSpec('')
    } catch {
      // Error handled by store
    }
  }

  async function handleToggle(name: string) {
    const plugin = store.plugins.find((p) => p.name === name)
    if (!plugin) return
    try {
      await store.togglePlugin(name, !plugin.enabled)
    } catch {
      // Error handled by store
    }
  }

  function handleConfigure(name: string) {
    void navigate(`/plugins/${encodeURIComponent(name)}`)
  }

  async function handleUninstall(name: string) {
    if (!(await confirmAction({ message: `确定要卸载插件 "${name}"？此操作不可撤销。`, danger: true, confirmText: '卸载' }))) return
    try {
      await store.uninstallPlugin(name)
    } catch {
      // Error handled by store
    }
  }

  return (
    <PageFrame>
      <PageHeader
        title="插件"
        description="想多装点本领，或收起暂时用不到的插件？来这里。"
      />

      <PluginRestartNotice restartRequired={store.restartRequired} />

      {/* 安装 / 启用框 */}
      <div className="mb-4 border-y border-[var(--nd-rule)] py-3">
        <div className="flex flex-col gap-2">
          <label htmlFor="plugin-install-spec" className="font-mono text-micro text-muted-foreground">
            {installBoxTitle}
          </label>
          <div className="flex items-end gap-2">
            <Input
              id="plugin-install-spec"
              value={installSpec}
              type="text"
              placeholder={installPlaceholder}
              disabled={store.installing}
              onChange={(e) => setInstallSpec(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleInstall()
              }}
            />
            <Button
              variant="outline"
              onClick={() => void handleInstall()}
              disabled={store.installing || !installSpec.trim()}
              className="shrink-0"
            >
              {store.installing ? '处理中...' : installActionLabel}
            </Button>
          </div>
          <p className="m-0 text-meta leading-relaxed text-muted-foreground">{installNote}</p>
          {localError && <p className="m-0 font-mono text-micro text-destructive">{localError}</p>}
        </div>
        {store.installProgress && (
          <div className="mt-3 border-l-2 border-[var(--nd-rule-strong)] py-1 pl-3 font-mono text-micro text-muted-foreground">
            {store.installProgress.spec} —{' '}
            {store.installProgress.status === 'success'
              ? '已启用'
              : store.installProgress.status === 'error'
                ? '启用失败'
                : '正在处理...'}
          </div>
        )}
      </div>

      {/* 搜索与过滤 */}
      <div className="mb-4 flex flex-col gap-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            placeholder="搜索插件名称、描述、标签..."
            aria-label="搜索插件"
            className="pl-8"
            onChange={(e) => emitFilter(e.target.value, category, enabled)}
          />
          {query && (
            <button
              type="button"
              aria-label="清除搜索"
              className={cn('absolute right-2 top-1/2 -translate-y-1/2 rounded-sm text-muted-foreground transition-colors duration-fast ease-standard hover:text-foreground', focusRing)}
              onClick={() => emitFilter('', category, enabled)}
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-2 border-b border-[var(--nd-rule)] pb-2">
          <select
            aria-label="插件分类"
            className="h-8 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 font-mono text-micro text-foreground outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-ring/35"
            value={category}
            onChange={(e) => emitFilter(query, e.target.value as PluginCategory | '', enabled)}
          >
            {CATEGORY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <select
            aria-label="启用状态"
            className="h-8 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 font-mono text-micro text-foreground outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-ring/35"
            value={enabled}
            onChange={(e) => emitFilter(query, category, e.target.value as '' | 'true' | 'false')}
          >
            <option value="">全部状态</option>
            <option value="true">已启用</option>
            <option value="false">已禁用</option>
          </select>
        </div>
      </div>

      {/* 错误提示 */}
      {store.error && (
        <div className="mb-4 flex items-center justify-between border-l-2 border-destructive py-1.5 pl-3 font-mono text-micro text-destructive">
          <span>{store.error}</span>
          <button type="button" aria-label="关闭错误" onClick={() => store.clearError()} className={cn('rounded-sm leading-none', focusRing)}>
            ✕
          </button>
        </div>
      )}

      {/* 加载状态 */}
      {store.loading ? (
        <LoadingState label="加载中…" className="justify-center py-12" />
      ) : store.error && store.plugins.length === 0 ? (
        <div className="border-y border-[var(--nd-rule)] py-10" role="alert">
          <span className="nd-eyebrow">插件</span>
          <div className="nd-title-sm mt-1 text-destructive">读取插件列表失败</div>
          <div className="mt-1.5 max-w-[60ch] text-meta text-muted-foreground">{store.error}</div>
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => void store.loadPlugins().catch(() => {})}
          >
            重试
          </Button>
        </div>
      ) : filteredPlugins.length === 0 ? (
        <div className="border-y border-[var(--nd-rule)] py-10">
          <span className="nd-eyebrow">插件</span>
          <div className="nd-title-sm mt-1">
            {store.plugins.length === 0 ? '没有可启用的插件' : '没有匹配的插件'}
          </div>
          <div className="mt-1.5 max-w-[60ch] text-meta text-muted-foreground">
            {store.plugins.length === 0 ? emptyListDesc : '尝试调整搜索条件或过滤器。'}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(320px,1fr))] border-t border-l border-[var(--nd-rule)] max-md:grid-cols-1">
          {filteredPlugins.map((plugin) => (
            <PluginCardView
              key={plugin.name}
              plugin={plugin}
              onToggle={() => void handleToggle(plugin.name)}
              onConfigure={() => handleConfigure(plugin.name)}
              onUninstall={() => void handleUninstall(plugin.name)}
              onOpen={() => handleConfigure(plugin.name)}
            />
          ))}
        </div>
      )}
    </PageFrame>
  )
}

/** 等价移植自 PluginCard.vue 的卡片（内联，避免新增文件）。 */
function PluginCardView({
  plugin,
  onToggle,
  onConfigure,
  onUninstall,
  onOpen,
}: {
  plugin: Plugin
  onToggle: () => void
  onConfigure: () => void
  onUninstall: () => void
  onOpen: () => void
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`打开插件详情：${plugin.name}`}
      className={cn(
        'flex cursor-pointer flex-col gap-2 border-b border-r border-[var(--nd-rule)] py-3 pl-3 pr-3 text-foreground transition-colors duration-fast ease-standard hover:bg-[var(--nd-paper-sunken)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1',
        !plugin.enabled && 'opacity-60',
      )}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen()
        }
      }}
    >
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-ui font-medium">{plugin.name}</div>
          {plugin.version && <div className="font-mono text-micro text-muted-foreground">v{plugin.version}</div>}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            size="xs"
            variant={plugin.enabled ? 'ghost' : 'outline'}
            title={plugin.enabled ? '禁用' : '启用'}
            onClick={(e) => {
              e.stopPropagation()
              onToggle()
            }}
          >
            {plugin.enabled ? '禁用' : '启用'}
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            title="配置"
            aria-label="配置插件"
            onClick={(e) => {
              e.stopPropagation()
              onConfigure()
            }}
          >
            <Settings className="size-3.5" />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            title="卸载"
            aria-label="卸载插件"
            onClick={(e) => {
              e.stopPropagation()
              onUninstall()
            }}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </div>
      {plugin.description && <div className="text-meta leading-relaxed text-muted-foreground">{plugin.description}</div>}
      {plugin.tags && plugin.tags.length > 0 && (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5">
          {plugin.tags.map((tag) => (
            <span key={tag} className="font-mono text-micro text-muted-foreground">
              {tag}
            </span>
          ))}
        </div>
      )}
      {plugin.features && plugin.features.length > 0 && (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5">
          {plugin.features.map((feature) => (
            <span key={feature} className="font-mono text-micro text-muted-foreground">
              {feature}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
