import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { RefreshCw } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { focusRingInset } from '@/lib/ui'
import { EmptyState } from '@/components/common/EmptyState'
import { api } from '@/api'
import { ExtCard } from '@/components/extensions/ExtCard'
import { McpSection } from '@/components/extensions/McpSection'
import { SkillMarket } from '@/components/extensions/SkillMarket'
import { useSkillMarket } from '@/components/extensions/useSkillMarket'
import {
  TOOL_CATEGORY_LABELS,
  TOOL_CATEGORY_ORDER,
  type CapabilitiesData,
  type DiscoveredSkill,
  type McpServerInfo,
  type ToolInfo,
} from '@/components/extensions/types'
import { ExtensionsPanel } from '@/components/extensions/ExtensionsPanel'
import { PackagesPanel } from '@/components/extensions/PackagesPanel'
import { Disclosure, PageFrame, PageHeader, PageSection } from '@/components/layout/PageFrame'

/** 工具与扩展:MCP 服务器 CRUD、已加载 Skills 与工具清单。 */

const VALID_TABS = ['tools', 'skills', 'mcp', 'extensions', 'packages'] as const
type ExtensionTab = (typeof VALID_TABS)[number]

export default function ExtensionView() {
  const location = useLocation()
  const navigate = useNavigate()
  const [toolQuery, setToolQuery] = useState('')

  const tabParam = new URLSearchParams(location.search).get('tab')
  const activeTab: ExtensionTab = VALID_TABS.includes(tabParam as ExtensionTab)
    ? (tabParam as ExtensionTab)
    : 'tools'

  function setTab(tab: ExtensionTab) {
    void navigate(
      { pathname: location.pathname, search: tab === 'tools' ? '' : `?tab=${tab}` },
      { replace: true },
    )
  }

  // ── 通用加载 / 错误 ──
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  // ── 工具 / Skills / MCP 概览数据 ──
  const [tools, setTools] = useState<ToolInfo[]>([])
  const [mcpServers, setMcpServers] = useState<McpServerInfo[]>([])
  const [skills, setSkills] = useState<DiscoveredSkill[]>([])
  /** Skills 发现失败单独记：此前 catch 成空数组，页面显示「未发现 Skills」。 */
  const [skillsError, setSkillsError] = useState('')
  const [systemStatus, setSystemStatus] = useState<{ sidecar_available: boolean }>({ sidecar_available: false })


  const builtinTools = useMemo(() => tools.filter((t) => t.source !== 'custom'), [tools])
  const customTools = useMemo(() => tools.filter((t) => t.source === 'custom'), [tools])

  const visibleCustomTools = useMemo(() => {
    const q = toolQuery.trim().toLowerCase()
    if (!q) return customTools
    return customTools.filter((t) =>
      [t.name, t.label, t.description, t.category].filter(Boolean).some((v) => String(v).toLowerCase().includes(q)),
    )
  }, [customTools, toolQuery])

  const customToolGroups = useMemo(() => {
    const groups = new Map<string, ToolInfo[]>()
    for (const tool of visibleCustomTools) {
      const key = tool.category || 'other'
      const list = groups.get(key) ?? []
      list.push(tool)
      groups.set(key, list)
    }
    return Array.from(groups.entries())
      .sort(([a], [b]) => {
        const ai = TOOL_CATEGORY_ORDER.indexOf(a)
        const bi = TOOL_CATEGORY_ORDER.indexOf(b)
        return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi)
      })
      .map(([category, items]) => ({
        category,
        label: TOOL_CATEGORY_LABELS[category] ?? category,
        items,
      }))
  }, [visibleCustomTools])

  // 已安装技能名（name / base_dir 末段 / file_path 倒数第二段）——运行时构建的集合
  const installedSkillNames = useMemo(() => {
    const set = new Set<string>()
    for (const skill of skills) {
      for (const cand of [
        skill.name,
        skill.base_dir?.split(/[\\/]/).filter(Boolean).pop(),
        skill.file_path?.split(/[\\/]/).slice(-2, -1)[0],
      ]) {
        if (cand) set.add(cand)
      }
    }
    return set
  }, [skills])


  // ── 数据加载 ──
  // Skills 自动发现扫描慢（实测 ~115ms），且默认「工具」页并不依赖它：
  // 与 /capabilities 并行发起、用独立 skillsLoading 跟踪，不再把整页骨架屏拖到扫描结束。
  const [skillsLoading, setSkillsLoading] = useState(true)

  const loadSkills = useCallback(async () => {
    setSkillsLoading(true)
    try {
      const discovered = await api.request<{ name: string; description: string; source: string }[]>('/skills/discovered')
      setSkills(Array.isArray(discovered) ? discovered : [])
      setSkillsError('')
    } catch (e) {
      setSkills([])
      setSkillsError(e instanceof Error ? e.message : String(e))
    } finally {
      setSkillsLoading(false)
    }
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    void loadSkills()
    try {
      const caps = await api.request<CapabilitiesData>('/capabilities')
      setTools(caps.tools || [])
      setMcpServers(caps.mcp_servers || [])
      setSystemStatus({ sidecar_available: caps.system?.sidecar_available ?? false })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [loadSkills])

  useEffect(() => {
    void load()
  }, [load])

  // 技能市场的状态留在页面层(hook 持有),切 tab 回来搜索结果还在。
  const market = useSkillMarket(load)

  return (
    <PageFrame>
      <PageHeader
        title="工具与扩展"
        description="在这里看看装了哪些工具和技能，也能管理 MCP 服务和你加的扩展。"
        actions={<Button variant="ghost" size="sm" onClick={() => void load()} disabled={loading}>{loading ? <RefreshCw className="size-3.5" /> : <RefreshCw className="size-3.5" />} {loading ? '刷新中…' : '刷新'}</Button>}
      />

      <div role="tablist" aria-label="工具类别" className="mb-5 flex flex-wrap gap-1 border-b border-[var(--nd-rule)]">
        {([
          { id: 'tools', label: '工具' },
          { id: 'skills', label: 'Skills' },
          { id: 'mcp', label: 'MCP 服务' },
          { id: 'extensions', label: '用户扩展' },
          { id: 'packages', label: 'pi 包' },
        ] as { id: ExtensionTab; label: string }[]).map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={activeTab === t.id}
            className={cn(
              'min-h-9 border-b-2 px-4 font-mono text-micro transition-colors duration-fast ease-standard first:pl-0',
              focusRingInset,
              activeTab === t.id ? 'border-brand text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* MCP 服务（独立 CRUD 子视图，内嵌） */}
      {activeTab === 'extensions' ? (
        <ExtensionsPanel />
      ) : activeTab === 'mcp' ? (
        <McpSection />
      ) : activeTab === 'packages' ? (
        <PackagesPanel />
      ) : loading || (activeTab === 'skills' && skillsLoading) ? (
        <div role="status" aria-live="polite" className="py-3">
          <span className="sr-only">正在扫描插件与 Skills…</span>
          <div className="grid grid-cols-2 gap-3 max-md:grid-cols-1" aria-hidden="true">
            {Array.from({ length: 6 }).map((_, n) => (
              <div key={n} className="grid gap-2 border-b border-[var(--nd-rule)] py-4">
                <span className="block h-2.5 w-[88%] bg-muted" />
                <span className="block h-2.5 w-[78%] bg-muted" />
                <span className="block h-2.5 w-[46%] bg-muted" />
              </div>
            ))}
          </div>
        </div>
      ) : error ? (
        <div className="border-l-2 border-destructive py-3 pl-4 text-left">
          <div className="mb-1 font-mono text-micro text-destructive">插件列表暂时不可用</div>
          <p className="mb-3 max-w-[60ch] text-meta leading-relaxed text-muted-foreground">
            {error.includes('操作过于频繁') ? '请求过于频繁，稍后重试即可；页面上的其它功能不受影响。' : error}
          </p>
          <Button variant="outline" onClick={() => void load()}>重试</Button>
        </div>
      ) : (
        <>
          {activeTab === 'tools' && (
            <div className="cap-stat-strip mb-6">
              <div className="cap-stat">
                <div className="cap-stat-label">Pi Agent</div>
                <div className="cap-stat-value flex items-center gap-2">
                  <span className={cn('size-1.5', systemStatus.sidecar_available ? 'bg-status-done' : 'bg-muted-foreground')} />
                  {systemStatus.sidecar_available ? '运行中' : '离线'}
                </div>
              </div>
              <div className="cap-stat">
                <div className="cap-stat-label">可用工具</div>
                <div className="cap-stat-value">{tools.length}</div>
              </div>
              <div className="cap-stat">
                <div className="cap-stat-label">已配置 MCP</div>
                <div className="cap-stat-value">{mcpServers.length}</div>
              </div>
              <div className="cap-stat">
                <div className="cap-stat-label">自定义工具</div>
                <div className="cap-stat-value">{customTools.length}</div>
              </div>
            </div>
          )}

          {activeTab === 'tools' && customTools.length > 0 && (
            <PageSection
              title="自定义工具"
              description="记不住全名也没关系，搜用途或分类就行。"
              actions={<Input value={toolQuery} onChange={(e) => setToolQuery(e.target.value)} placeholder="搜索工具…" className="w-[220px] max-sm:w-full" aria-label="搜索自定义工具" />}
            >
              {customToolGroups.length === 0 ? (
                <p className="border-y border-[var(--nd-rule)] py-6 font-mono text-micro text-muted-foreground">没有匹配「{toolQuery}」的工具。</p>
              ) : (
                <div className="ext-tool-groups">
                  {customToolGroups.map((group) => (
                    <section key={group.category} className="ext-tool-group">
                      <div className="ext-tool-group-head">
                        <h3>{group.label}</h3>
                        <span>{group.items.length}</span>
                      </div>
                      <div className="ext-tool-group-list">
                        {group.items.map((t) => (
                          <ExtCard key={t.name} name={t.label || t.name} description={t.description} />
                        ))}
                      </div>
                    </section>
                  ))}
                </div>
              )}
            </PageSection>
          )}

          {activeTab === 'tools' && builtinTools.length > 0 && (
            <Disclosure title="Pi 默认工具" summary={`${builtinTools.length} 个内置工具；按名称扫描，详情在能力清单`} className="mt-4">
              <div className="flex flex-wrap gap-2">
                {builtinTools.map((t) => (
                  <span key={t.name} className="cap-tool-chip" title={t.description}>{t.label || t.name}</span>
                ))}
              </div>
            </Disclosure>
          )}

          {/* Skills tab */}
          {activeTab === 'skills' && (
            <div className="mb-6">
              <SkillMarket state={market} installedSkillNames={installedSkillNames} />

              <PageSection title={`已发现的 Skills`} description={`${skills.length} 个技能已加载；来源会标注在每项右侧。`}>
                <div className="flex flex-col gap-2">
                  {skills.map((sk) => (
                    <ExtCard
                      key={sk.name}
                      name={sk.name}
                      source={sk.source}
                      sourceWarn={sk.source === 'auto'}
                      description={sk.description}
                    />
                  ))}
                </div>
                {skills.length === 0 && skillsError && (
                  <div className="border-y border-[var(--nd-rule)] py-6" role="alert">
                    <div className="font-mono text-micro text-destructive">读取已发现的 Skills 失败</div>
                    <div className="mt-1 max-w-[60ch] text-meta text-muted-foreground">{skillsError}</div>
                    <Button variant="outline" size="sm" className="mt-3" onClick={() => void load()}>重试</Button>
                  </div>
                )}
                {skills.length === 0 && !skillsError && (
                  <div className="border-y border-[var(--nd-rule)] py-6">
                    <div className="font-mono text-micro text-foreground">未发现 Skills</div>
                    <div className="mt-1 text-meta text-muted-foreground">Pi 会从当前配置的技能目录自动加载可用技能。</div>
                  </div>
                )}
              </PageSection>
            </div>
          )}

          {activeTab === 'tools' && builtinTools.length === 0 && customTools.length === 0 && (
            <EmptyState
              title="还没有可用的工具"
              hint="内置工具随版本发布；自己写的工具放进扩展目录后，刷新这一页就会出现。"
            />
          )}
        </>
      )}
    </PageFrame>
  )
}
