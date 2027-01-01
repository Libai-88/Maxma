import { useEffect, useState, type ReactNode } from 'react'
import { Loader2, RefreshCw, Search } from 'lucide-react'
import { api } from '@/api'
import { Button } from '@/components/ui/button'
import type { CapabilitiesResponse, ToolItem } from '@/types'
import { Disclosure, PageFrame, PageHeader, PageSection } from '@/components/layout/PageFrame'
import { surfaceCard } from '@/components/ui/surface'
import { useSessionStore } from '@/stores/session'

interface McpServerItem {
  server_id?: string
  name?: string
  transport?: string
  enabled?: boolean
  status?: string
  [key: string]: unknown
}

function formatValue(v: unknown): string {
  if (typeof v === 'boolean') return v ? '开启' : '关闭'
  if (v === null || v === undefined) return '-'
  return String(v)
}

function formatPlatform(platform?: string): string {
  if (!platform) return '未知'
  if (platform === 'win32' || platform === 'win64') return 'Windows'
  if (platform === 'darwin') return 'macOS'
  if (platform === 'linux') return 'Linux'
  return platform
}

const categoryLabels: Record<string, string> = {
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
  agent: '子 Agent',
  other: '其他',
}

const MCP_STATUS_LABELS: Record<string, string> = {
  connected: '已连接',
  online: '在线',
  ok: '正常',
  ready: '就绪',
  pending: '连接中',
  connecting: '连接中',
  error: '异常',
  failed: '失败',
  disconnected: '未连接',
}

function mcpStatusLabel(status?: string): string {
  if (!status) return '-'
  return MCP_STATUS_LABELS[status] ?? status
}

const extensionLabels: Record<string, string> = {
  'maxma-approval': '工具审批',
  'maxma-blocker': '路径拒止锚',
  'maxma-path-policy': 'Agent 路径策略',
  'maxma-audit': '工具审计与快照',
  'request-telemetry': '请求观测',
}

function CapStat({ value, label, className }: { value: number | string; label: string; className?: string }) {
  return (
    <div className={['cap-stat', className].filter(Boolean).join(' ')}>
      <div className="cap-stat-label">{label}</div>
      <div className="cap-stat-value tabular-nums">{value}</div>
    </div>
  )
}

function CompactRow({ name, meta, status }: { name: ReactNode; meta?: ReactNode; status?: ReactNode }) {
  return (
    <div className="flex items-baseline gap-3 border-b border-[var(--nd-rule)] py-2 last:border-0">
      <span className="min-w-0 flex-1 truncate text-ui text-foreground">{name}</span>
      {meta ? <span className="shrink-0 font-mono text-micro text-muted-foreground">{meta}</span> : null}
      {status}
    </div>
  )
}

export default function CapabilitiesView() {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [data, setData] = useState<CapabilitiesResponse | null>(null)
  const [toolQuery, setToolQuery] = useState('')
  const [trustBusy, setTrustBusy] = useState(false)

  async function load() {
    setLoading(true)
    setError('')
    try {
      const res = await api.getCapabilities()
      setData(res)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  async function toggleProjectTrust() {
    const trust = data?.config_sources?.project_trust
    if (!trust || trustBusy) return
    setTrustBusy(true)
    setError('')
    try {
      const nextTrusted = !trust.trusted
      await api.setProjectTrust(trust.cwd, nextTrusted)
      // M4：信任后立即让当前会话追加项目技能路径并 reload，不要求用户新建会话。
      // 取消信任是 append-only loader 的已知边界：项目技能不会从当前会话移除，
      // 要彻底卸载请新建会话；文案见下方。
      const sid = useSessionStore.getState().sessionId
      if (sid && nextTrusted) {
        await api.reloadSessionResources(sid)
      }
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setTrustBusy(false)
    }
  }

  const settings = data?.settings ?? {}
  const tools: ToolItem[] = data?.tools ?? []
  const toolCategories = data?.tool_categories ?? {}
  const toolAvailability = data?.tool_availability ?? {}
  const providers = data?.providers ?? []
  const mcpServers = (data?.mcp_servers ?? []) as McpServerItem[]
  const discoveredMcp = (data?.discovered_mcp ?? null) as McpServerItem[] | null
  const env = data?.env ?? {}
  const system = data?.system ?? {}
  const memory = data?.memory ?? null
  const configSources = data?.config_sources ?? null
  const features = data?.features
  const extensionsEnabled = features?.extensions?.enabled === true
  const extRaw = features?.extensions as Record<string, unknown> | undefined
  const bundledExtensions: string[] = Array.isArray(extRaw?.bundled)
    ? (extRaw?.bundled as unknown[]).filter((n): n is string => typeof n === 'string')
    : []
  const normalizedQuery = toolQuery.trim().toLowerCase()
  const categoryEntries = Object.entries(toolCategories).filter(([cat, catTools]) => {
    if (!normalizedQuery) return true
    if ((categoryLabels[cat] ?? cat).toLowerCase().includes(normalizedQuery)) return true
    return catTools.some((tool) => `${tool.label ?? ''} ${tool.name} ${tool.description ?? ''}`.toLowerCase().includes(normalizedQuery))
  })
  const filteredToolCount = categoryEntries.reduce((sum, [, catTools]) => sum + catTools.length, 0)

  return (
    <PageFrame>
      <PageHeader
        title="能力清单"
        description="看看 Maxma 现在能用哪些工具、模型、MCP 和扩展。"
        actions={
          <>
            {data ? <span className="nd-meta">{tools.length} 个工具 · {providers.length} 个提供商 · {mcpServers.length} 个 MCP</span> : null}
            <Button variant="ghost" size="sm" disabled={loading} onClick={() => void load()}>
              {loading ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
              刷新
            </Button>
          </>
        }
      />

      {loading ? (
        <div className={`flex items-center gap-2 ${surfaceCard} px-4 py-6 font-mono text-micro text-muted-foreground`}>
          <Loader2 className="size-3.5 animate-spin" />
          <span>正在读取能力清单…</span>
        </div>
      ) : error ? (
        <div className={`${surfaceCard} px-5 py-6`}>
          <p className="text-ui text-destructive">加载失败：{error}</p>
          <Button variant="ghost" size="sm" className="mt-3" onClick={() => void load()}>重试</Button>
        </div>
      ) : (
        <>
          <div className="cap-stat-strip">
            <CapStat value={Number(system.session_count) || 0} label="活跃会话" />
            <CapStat value={tools.length} label="可用工具" />
            <CapStat value={providers.length} label="模型提供商" />
            <CapStat value={mcpServers.length + (discoveredMcp?.length ?? 0)} label="MCP 服务器" />
            <CapStat value={memory?.total ?? 0} label="记忆条数" className="cap-stat--wide" />
          </div>

          {toolAvailability.bash?.status === 'fallback' && (
            <p className="mt-2 font-mono text-micro text-muted-foreground">
              本机没有 bash，会话工具已降级为 {toolAvailability.bash.fallback ?? 'powershell'}；下方 bash 标为“降级”。
            </p>
          )}
          {toolAvailability.bash?.status === 'unavailable' && (
            <p className="mt-2 font-mono text-micro text-destructive">
              本机没有 bash，也没有可用的 powershell；下方 bash 标为“不可用”。
            </p>
          )}

          <PageSection
            title={`工具能力${normalizedQuery ? ` · 匹配 ${filteredToolCount}` : ''}`}
            description="找不到就搜个关键词。想看某项的细节，把鼠标停在上面。"
            actions={
              <label className="relative block">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <input
                  value={toolQuery}
                  onChange={(event) => setToolQuery(event.target.value)}
                  placeholder="搜索工具…"
                  aria-label="搜索工具"
                  className="h-8 w-52 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] pl-8 pr-2 font-mono text-caption text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-brand"
                />
              </label>
            }
          >
            {categoryEntries.length === 0 ? (
              <div className={`${surfaceCard} px-5 py-8 text-body text-muted-foreground`}>
                没有匹配「{toolQuery.trim()}」的工具。换一个关键词，或清空搜索。
              </div>
            ) : (
              <div className={`cap-tool-grid${categoryEntries.length <= 2 ? ' is-sparse' : ''}`}>
                {categoryEntries.map(([cat, catTools]) => (
                  <section key={cat} className="cap-tool-card">
                    <div className="cap-tool-head">
                      <h3 className="cap-tool-name">{categoryLabels[cat] ?? cat}</h3>
                      <span className="cap-tool-count">{catTools.length} 个</span>
                    </div>
                    <div className="cap-tool-chips">
                      {catTools.map((tool) => {
                        const availability = toolAvailability[tool.name]
                        const badge = availability?.status === 'fallback'
                          ? `降级→${availability.fallback ?? 'powershell'}`
                          : availability?.status === 'unavailable'
                            ? '不可用'
                            : null
                        return (
                          <span key={tool.name} className="cap-tool-chip" title={availability?.reason ?? tool.description}>
                            {tool.label ?? tool.name}
                            {badge && (
                              <span className="ml-1 font-mono text-micro text-muted-foreground">· {badge}</span>
                            )}
                          </span>
                        )
                      })}
                    </div>
                  </section>
                ))}
              </div>
            )}
          </PageSection>

          {(providers.length > 0 || extensionsEnabled || mcpServers.length > 0 || (discoveredMcp?.length ?? 0) > 0) && (
            <PageSection title="接入与扩展" description="模型渠道、MCP 服务器和随包扩展的当前状态。">
              <Disclosure
                title="连接清单"
                summary={`${providers.length} 个提供商 · ${mcpServers.length + (discoveredMcp?.length ?? 0)} 个 MCP${extensionsEnabled ? ` · ${bundledExtensions.length} 个扩展` : ''}`}
              >
                <div className="grid gap-3 lg:grid-cols-2">
                {providers.length > 0 && (
                  <div className={`${surfaceCard} px-4 py-3`}>
                    <div className="mb-1 flex items-baseline justify-between gap-3">
                      <h3 className="font-heading text-section font-medium text-foreground">模型提供商</h3>
                      <span className="font-mono text-micro text-muted-foreground">{providers.length} 个</span>
                    </div>
                    {providers.map((p) => (
                      <CompactRow
                        key={p.id}
                        name={p.name ?? p.id}
                        meta={<>{p.model} · {p.provider}</>}
                        status={
                          <span className={'shrink-0 font-mono text-micro ' + (p.enabled ? 'text-link' : 'text-muted-foreground')}>
                            {p.enabled ? '启用' : '禁用'}
                          </span>
                        }
                      />
                    ))}
                  </div>
                )}

                {extensionsEnabled && (
                  <div className={`${surfaceCard} px-4 py-3`}>
                    <div className="mb-1 flex items-baseline justify-between gap-3">
                      <h3 className="font-heading text-section font-medium text-foreground">内置扩展</h3>
                      <span className="font-mono text-micro text-muted-foreground">已启用</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5 pt-2">
                      {bundledExtensions.map((name) => (
                        <span key={name} className="cap-tool-chip">{extensionLabels[name] ?? name}</span>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {(mcpServers.length > 0 || (discoveredMcp?.length ?? 0) > 0) && (
                <div className="mt-3">
                  <Disclosure title="MCP 服务器" summary={`${mcpServers.length} 个已配置 · ${discoveredMcp?.length ?? 0} 个自动发现`}>
                    {mcpServers.length > 0 && (
                      <>
                        <h4 className="mb-1 font-mono text-micro text-muted-foreground">已配置</h4>
                        {mcpServers.map((s, idx) => (
                          <CompactRow
                            key={s.server_id ?? idx}
                            name={s.name ?? s.server_id}
                            meta={s.transport ?? 'stdio'}
                            status={<span className={'shrink-0 font-mono text-micro ' + (s.enabled !== false ? 'text-link' : 'text-muted-foreground')}>{s.enabled !== false ? '启用' : '禁用'}</span>}
                          />
                        ))}
                      </>
                    )}
                    {discoveredMcp && discoveredMcp.length > 0 && (
                      <>
                        <h4 className="mb-1 mt-4 font-mono text-micro text-muted-foreground">自动发现</h4>
                        {discoveredMcp.map((s, idx) => (
                          <CompactRow key={s.name ?? idx} name={s.name} meta={s.transport} status={<span className="shrink-0 font-mono text-micro text-muted-foreground">{mcpStatusLabel(s.status)}</span>} />
                        ))}
                      </>
                    )}
                  </Disclosure>
                </div>
              )}
              </Disclosure>
            </PageSection>
          )}

          <PageSection title="运行配置" description="排查环境、路径或配置来源时展开。">
            <div className="flex flex-col gap-2.5">
              {(env.cwd || env.platform) && (
                <Disclosure
                  title="运行环境"
                  summary={[formatPlatform(env.platform), env.cwd ? '会话工作目录' : ''].filter(Boolean).join(' · ')}
                >
                  <dl className="border-t border-[var(--nd-rule)] text-caption">
                    {env.platform && (
                      <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-3 border-b border-[var(--nd-rule)] py-2">
                        <dt className="text-muted-foreground">运行平台</dt>
                        <dd className="text-foreground">{formatPlatform(env.platform)}</dd>
                      </div>
                    )}
                    {env.cwd && (
                      <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-3 border-b border-[var(--nd-rule)] py-2">
                        <dt className="shrink-0 text-muted-foreground">会话工作目录</dt>
                        <dd className="break-all font-mono text-micro text-foreground">{env.cwd}</dd>
                      </div>
                    )}
                  </dl>
                </Disclosure>
              )}

              <Disclosure title="运行时设置" summary={`${Object.keys(settings).length} 个配置项`}>
                {Object.keys(settings).length === 0 ? (
                  <p className="text-caption text-muted-foreground">后端没有上报运行时设置项，通常是刚启动还没读到配置。</p>
                ) : (
                  <div className="grid grid-cols-1 gap-x-8 border-t border-[var(--nd-rule)] sm:grid-cols-2">
                    {Object.entries(settings).map(([key, value]) => (
                      <div key={key} className="flex items-center justify-between gap-3 border-b border-[var(--nd-rule)] py-2 font-mono text-caption">
                        <span className="max-w-[55%] truncate text-muted-foreground" title={key}>{key}</span>
                        <span className="max-w-[42%] truncate text-foreground" title={formatValue(value)}>{formatValue(value)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </Disclosure>

              {configSources && (
                <Disclosure title="配置来源" summary={`${configSources.active_count}/${configSources.total_count} 活跃 · 只列真的有读取方的位置`}>
                  <p className="mb-3 max-w-[72ch] font-mono text-micro leading-relaxed text-muted-foreground">「存在」指文件或目录在磁盘上；「读取方」是消费它的模块。</p>
                  {configSources.project_trust ? (
                    <div className="mb-4 border-y border-[var(--nd-rule)] py-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-ui font-medium text-foreground">
                            项目信任 · {configSources.project_trust.trusted ? '已信任' : '未信任'}
                          </div>
                          <div className="mt-0.5 break-words font-mono text-micro text-muted-foreground">
                            {configSources.project_trust.cwd}
                          </div>
                          <div className="mt-0.5 text-meta text-muted-foreground">
                            默认 {configSources.project_trust.default_project_trust} · 来源 {configSources.project_trust.source}
                            {configSources.project_trust.default_project_trust === 'ask'
                              ? ' · 非交互下未登记即拒绝'
                              : ''}
                          </div>
                          {configSources.project_trust.trusted && (
                            <div className="mt-0.5 text-meta text-muted-foreground">
                              信任后项目技能会热追加到当前会话；取消信任后需新建会话才能彻底移除。
                            </div>
                          )}
                        </div>
                        {configSources.project_trust.default_project_trust === 'ask' ? (
                          <Button
                            type="button"
                            size="sm"
                            variant={configSources.project_trust.trusted ? 'outline' : 'default'}
                            disabled={trustBusy}
                            onClick={() => void toggleProjectTrust()}
                          >
                            {trustBusy ? <Loader2 className="size-3.5 animate-spin" /> : null}
                            {configSources.project_trust.trusted ? '取消信任' : '信任此项目'}
                          </Button>
                        ) : null}
                      </div>
                      {configSources.project_trust.default_project_trust !== 'ask' ? (
                        <p className="mt-2 text-meta text-muted-foreground">
                          当前由 pi 全局设置 {configSources.project_trust.default_project_trust} 决定；改默认值请到运行设置，项目级开关只在 ask 下生效。
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  {configSources.sources.map((s) => (
                    <div key={s.name} className={'flex items-baseline gap-3 border-b border-[var(--nd-rule)] py-2.5 text-meta ' + (s.exists ? '' : 'opacity-45')}>
                      <span className="min-w-6 shrink-0 font-mono text-micro text-muted-foreground">#{s.priority}</span>
                      <div className="min-w-0 flex-1">
                        <span className="block truncate text-ui font-medium text-foreground">{s.name}</span>
                        <span className="mt-0.5 block truncate text-meta text-muted-foreground">{s.description}</span>
                        <span className="mt-0.5 block truncate font-mono text-micro text-muted-foreground/80" title={s.path}>{s.path}</span>
                        {s.reader ? <span className="block truncate font-mono text-micro text-muted-foreground/60">读取方：{s.reader}</span> : null}
                      </div>
                      <span className="shrink-0 font-mono text-micro text-muted-foreground">{s.scope}</span>
                      <span className={'shrink-0 font-mono text-micro ' + (s.exists ? 'text-link' : 'text-muted-foreground')}>{s.exists ? '存在' : '未发现'}</span>
                    </div>
                  ))}
                  {configSources.conflicts && configSources.conflicts.length > 0 ? (
                    <div className="mt-4">
                      <h4 className="mb-1 font-mono text-micro text-muted-foreground">配置覆盖与叠加</h4>
                      {configSources.conflicts.map((c) => (
                        <div key={c.scope} className="border-l-2 border-[var(--nd-rule-strong)] py-1.5 pl-3">
                          <div className="font-mono text-micro text-foreground">
                            {c.severity === 'warning' ? '注意 · ' : ''}{c.scope}
                          </div>
                          <div className="mt-1 break-words text-ui text-muted-foreground">{c.sources.join(' ↔ ')}</div>
                          <div className="mt-1 text-meta text-muted-foreground">{c.note}</div>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </Disclosure>
              )}
            </div>
          </PageSection>
        </>
      )}
    </PageFrame>
  )
}
