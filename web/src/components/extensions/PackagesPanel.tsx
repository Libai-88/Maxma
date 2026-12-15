/**
 * components/extensions/PackagesPanel.tsx — R6：pi packages 管理面板。
 *
 * 让用户直接安装 npm / git / 本地目录形式的 pi 包（扩展、技能、提示词、主题），
 * 并查看安装位置、检查更新、更新/移除。安全边界写在表单里：
 *   - 第三方包会在下次会话/重载时执行代码，必须显式勾选确认；
 *   - project scope 需要项目已被信任，未信任时不能选，避免绕过 W0a；
 *   - 移除走全局 ConfirmDialog，不用 window.confirm。
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ArrowUpCircle,
  CheckCircle2,
  FolderGit2,
  Loader2,
  Package,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { PageSection } from '@/components/layout/PageFrame'
import { cn } from '@/lib/utils'
import { api } from '@/api'
import type { PiConfiguredPackage, PiPackageFilters, PiPackageTrust, PiPackageUpdate } from '@/api/packages'

type Scope = 'user' | 'project'

const FILTER_TYPES = ['extensions', 'skills', 'prompts', 'themes'] as const
type FilterType = (typeof FILTER_TYPES)[number]

interface FilterDraft {
  autoload: boolean
  enabled: Record<FilterType, boolean>
  patterns: Record<FilterType, string>
}

const FILTER_LABELS: Record<FilterType, string> = {
  extensions: '扩展',
  skills: '技能',
  prompts: '提示词',
  themes: '主题',
}

function emptyFilterDraft(): FilterDraft {
  return {
    autoload: true,
    enabled: { extensions: true, skills: true, prompts: true, themes: true },
    patterns: { extensions: '', skills: '', prompts: '', themes: '' },
  }
}

/** 从 pi settings 的对象形式还原编辑器状态：缺省=全开，[]=全关。 */
function draftFromPackage(pkg: PiConfiguredPackage): FilterDraft {
  const draft = emptyFilterDraft()
  const filters = pkg.filters
  if (!filters) return draft
  draft.autoload = filters.autoload !== false
  for (const type of FILTER_TYPES) {
    const value = filters[type]
    if (value === undefined) continue
    draft.enabled[type] = value.length > 0
    draft.patterns[type] = value.join('\n')
  }
  return draft
}

/** 编辑器状态 → pi 对象形式；全部默认时返回 null，恢复字符串形式。 */
function filtersFromDraft(draft: FilterDraft, scope: Scope): PiPackageFilters | null {
  const out: PiPackageFilters = {}
  if (scope === 'project' && !draft.autoload) out.autoload = false
  for (const type of FILTER_TYPES) {
    if (!draft.enabled[type]) {
      out[type] = []
      continue
    }
    const patterns = draft.patterns[type]
      .split(/[\n,]/)
      .map((item) => item.trim())
      .filter(Boolean)
    if (patterns.length > 0) out[type] = patterns
  }
  return Object.keys(out).length > 0 ? out : null
}

function shortPath(value: string | undefined): string {
  if (!value) return '未安装到磁盘'
  const normalized = value.replace(/\\/g, '/')
  return normalized.length > 72 ? `…${normalized.slice(-69)}` : normalized
}

function sourceKind(source: string): string {
  if (source.startsWith('npm:')) return 'npm'
  if (source.startsWith('git:') || /^https?:\/\//.test(source) || /^git@/.test(source)) return 'git'
  if (source.startsWith('local:') || source.startsWith('.') || /^[A-Za-z]:[\\/]/.test(source)) return 'local'
  return 'npm'
}

export function PackagesPanel() {
  const [packages, setPackages] = useState<PiConfiguredPackage[]>([])
  const [trust, setTrust] = useState<PiPackageTrust | null>(null)
  const [updates, setUpdates] = useState<PiPackageUpdate[]>([])
  const [loading, setLoading] = useState(true)
  const [checking, setChecking] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [source, setSource] = useState('')
  const [scope, setScope] = useState<Scope>('user')
  const [confirmed, setConfirmed] = useState(false)
  const [editingFilters, setEditingFilters] = useState<string | null>(null)
  const [filterDraft, setFilterDraft] = useState<FilterDraft>(emptyFilterDraft)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const result = await api.listPiPackages()
      setPackages(result.packages ?? [])
      setTrust(result.trust ?? null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const updateBySource = useMemo(() => {
    const map = new Map<string, PiPackageUpdate>()
    for (const update of updates) map.set(update.source, update)
    return map
  }, [updates])

  async function checkUpdates() {
    setChecking(true)
    setError('')
    setNotice('')
    try {
      const result = await api.checkPiPackageUpdates()
      setUpdates(result.updates ?? [])
      setNotice(result.updates?.length ? `有 ${result.updates.length} 个包可更新` : '所有包都是最新版本')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setChecking(false)
    }
  }

  async function install() {
    const trimmed = source.trim()
    if (!trimmed) {
      setError('请填写 npm 包名、git 地址或本地目录')
      return
    }
    if (scope === 'project' && !trust?.trusted) {
      setError('当前项目尚未信任，不能安装到项目 scope；请先在项目设置里信任该项目')
      return
    }
    if (!confirmed) {
      setError('请先确认：第三方包会在后续会话中执行代码')
      return
    }
    setBusy('install')
    setError('')
    setNotice('')
    try {
      const result = await api.installPiPackage(trimmed, scope === 'project')
      setPackages(result.packages ?? [])
      setTrust(result.trust ?? trust)
      setSource('')
      setConfirmed(false)
      setNotice(`已安装 ${trimmed}；新建会话或重载资源后生效`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy('')
    }
  }

  async function update(pkg: PiConfiguredPackage) {
    setBusy(`update:${pkg.source}`)
    setError('')
    setNotice('')
    try {
      const result = await api.updatePiPackage(pkg.source)
      setPackages(result.packages ?? [])
      setTrust(result.trust ?? trust)
      setUpdates((prev) => prev.filter((item) => item.source !== pkg.source))
      setNotice(`已更新 ${pkg.source}`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy('')
    }
  }

  function toggleFilters(pkg: PiConfiguredPackage) {
    const key = `${pkg.scope}:${pkg.source}`
    if (editingFilters === key) {
      setEditingFilters(null)
      return
    }
    setEditingFilters(key)
    setFilterDraft(draftFromPackage(pkg))
    setError('')
    setNotice('')
  }

  async function saveFilters(pkg: PiConfiguredPackage) {
    const filters = filtersFromDraft(filterDraft, pkg.scope)
    setBusy(`filters:${pkg.source}`)
    setError('')
    setNotice('')
    try {
      const result = await api.setPiPackageFilters(pkg.source, pkg.scope, filters)
      setPackages(result.packages ?? [])
      setTrust(result.trust ?? trust)
      setEditingFilters(null)
      setNotice(filters
        ? `已更新 ${pkg.source} 的资源过滤；新建会话或重载资源后生效`
        : `已恢复 ${pkg.source} 的全部资源；新建会话或重载资源后生效`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy('')
    }
  }

  async function remove(pkg: PiConfiguredPackage) {
    const ok = await confirmAction({
      title: '移除 pi 包',
      message: `确定从 ${pkg.scope === 'project' ? '项目' : '用户'} settings 移除「${pkg.source}」吗？已安装的文件会按 pi 的规则清理；依赖该包的扩展/技能会立即消失。`,
      confirmText: '移除',
      danger: true,
    })
    if (!ok) return
    setBusy(`remove:${pkg.source}`)
    setError('')
    setNotice('')
    try {
      await api.removePiPackage(pkg.source, pkg.scope === 'project')
      setPackages((prev) => prev.filter((item) => item.source !== pkg.source))
      setUpdates((prev) => prev.filter((item) => item.source !== pkg.source))
      setNotice(`已移除 ${pkg.source}`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="grid gap-6">
      <PageSection
        title="安装 pi 包"
        description="支持 npm（org/pkg、@scope/pkg@1.2.3）、git（git:https://…）和本地目录。安装后扩展/技能/提示词/主题由 pi 的包管理器解析。"
        actions={
          <Button variant="ghost" size="sm" onClick={() => void load()} disabled={loading || Boolean(busy)}>
            <RefreshCw className={cn('mr-1 size-3.5', loading && 'animate-spin')} />
            刷新
          </Button>
        }
      >
        <div className="border-y border-[var(--nd-rule)] py-4">
          <div className="grid gap-3 md:grid-cols-[1fr_auto_auto] md:items-end">
            <label className="grid gap-1.5">
              <span className="font-mono text-micro text-muted-foreground">包来源</span>
              <Input
                value={source}
                onChange={(e) => setSource(e.target.value)}
                placeholder={'npm:@scope/pi-package@1.2.3 / git:https://github.com/… / D:\\packages\\my-pi-pack'}
                aria-label="pi 包来源"
                disabled={Boolean(busy)}
              />
            </label>
            <div className="flex h-9 items-center border border-[var(--nd-rule)] px-2 py-1.5" role="radiogroup" aria-label="安装范围">
              {(['user', 'project'] as Scope[]).map((value) => {
                const disabled = value === 'project' && !trust?.trusted
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={scope === value}
                    disabled={disabled || Boolean(busy)}
                    title={disabled ? '项目尚未信任，先信任项目才能安装 project scope' : undefined}
                    onClick={() => setScope(value)}
                    className={cn(
                      'h-full px-3 font-mono text-micro transition-colors',
                      scope === value ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground',
                      disabled && 'cursor-not-allowed opacity-40',
                    )}
                  >
                    {value === 'user' ? '用户' : '项目'}
                  </button>
                )
              })}
            </div>
            <Button onClick={() => void install()} disabled={Boolean(busy) || !source.trim() || !confirmed}>
              {busy === 'install' ? <Loader2 className="mr-1 size-3.5 animate-spin" /> : <Package className="mr-1 size-3.5" />}
              {busy === 'install' ? '安装中…' : '安装'}
            </Button>
          </div>

          <label className="mt-3 flex items-start gap-2 text-meta leading-relaxed text-muted-foreground">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              disabled={Boolean(busy)}
              className="mt-0.5 size-3.5 accent-[var(--nd-accent)]"
            />
            <span>
              我了解第三方 pi 包的安装脚本可能立即执行，包代码也会在新建会话或重载资源时运行，并可能读写工作区文件；只安装可信来源。
            </span>
          </label>

          {trust && (
            <div className={cn(
              'mt-3 flex items-start gap-2 border-l-2 py-2 pl-3 text-meta leading-relaxed',
              trust.trusted ? 'border-[var(--nd-rule)] text-muted-foreground' : 'border-status-warn/60 text-muted-foreground',
            )}>
              {trust.trusted ? <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-status-done" /> : <ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-status-warn" />}
              <span>
                {trust.trusted
                  ? `项目已信任（${trust.source}）；project scope 可安装到 ${trust.reason}。`
                  : `项目未信任（${trust.source}）：project scope 已禁用。${trust.defaultProjectTrust === 'never' ? '全局默认是 never。' : '先在项目设置里信任当前项目。'}`}
              </span>
            </div>
          )}
        </div>
      </PageSection>

      {error && (
        <div className="border-l-2 border-destructive py-2 pl-3 text-meta leading-relaxed text-destructive">{error}</div>
      )}
      {notice && (
        <div className="flex items-center gap-2 border-l-2 border-status-done/60 py-2 pl-3 text-meta text-muted-foreground">
          <CheckCircle2 className="size-3.5 text-status-done" /> {notice}
        </div>
      )}

      <PageSection
        title={`已配置包${packages.length ? ` · ${packages.length}` : ''}`}
        description="来源、scope 与安装位置都来自 pi 的真实 settings；移除会同时清理 settings 条目。"
        actions={
          <Button variant="outline" size="sm" onClick={() => void checkUpdates()} disabled={checking || Boolean(busy)}>
            {checking ? <Loader2 className="mr-1 size-3.5 animate-spin" /> : <RefreshCw className="mr-1 size-3.5" />}
            {checking ? '检查中…' : '检查更新'}
          </Button>
        }
      >
        {loading ? (
          <div className="flex items-center gap-2 border-y border-[var(--nd-rule)] py-6 font-mono text-micro text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> 正在读取 pi packages…
          </div>
        ) : packages.length === 0 ? (
          <div className="border-y border-[var(--nd-rule)] py-6">
            <div className="font-mono text-micro text-foreground">还没有安装 pi 包</div>
            <div className="mt-1 text-meta text-muted-foreground">
              pi 生态里的扩展、技能、提示词和主题可以打包成一个 npm/git 包；装好后新建会话即可加载。
            </div>
          </div>
        ) : (
          <div className="divide-y divide-[var(--nd-rule)] border-y border-[var(--nd-rule)]">
            {packages.map((pkg) => {
              const availableUpdate = updateBySource.get(pkg.source)
              const filterKey = `${pkg.scope}:${pkg.source}`
              const isBusy = busy === `update:${pkg.source}` || busy === `remove:${pkg.source}` || busy === `filters:${pkg.source}`
              return (
                <div key={filterKey} className="py-4">
                  <div className="grid gap-2 md:grid-cols-[1fr_auto] md:items-start">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <FolderGit2 className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="break-all font-mono text-micro text-foreground">{pkg.source}</span>
                      <span className="border border-[var(--nd-rule)] px-2 py-1.5 font-mono text-micro uppercase tracking-wide text-muted-foreground">
                        {sourceKind(pkg.source)}
                      </span>
                      <span className="font-mono text-micro text-muted-foreground">
                        {pkg.scope === 'project' ? '项目' : '用户'}
                      </span>
                      {pkg.filtered && (
                        <span className="font-mono text-micro text-muted-foreground" title="settings 里是对象形式，带 autoload/extensions/skills 等过滤">
                          已过滤资源
                        </span>
                      )}
                      {availableUpdate && (
                        <span className="inline-flex items-center gap-1 font-mono text-micro text-status-warn">
                          <ArrowUpCircle className="size-3" /> 可更新
                        </span>
                      )}
                    </div>
                    <p className="mt-1 break-all font-mono text-micro leading-relaxed text-muted-foreground">
                      {shortPath(pkg.installedPath)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={isBusy || Boolean(busy)}
                      onClick={() => toggleFilters(pkg)}
                    >
                      过滤
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={isBusy || Boolean(busy)}
                      onClick={() => void update(pkg)}
                    >
                      {busy === `update:${pkg.source}` ? '更新中…' : '更新'}
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={isBusy || Boolean(busy)}
                      onClick={() => void remove(pkg)}
                      className="text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 className="size-3.5" />
                      <span className="sr-only">移除 {pkg.source}</span>
                    </Button>
                  </div>
                  </div>

                  {editingFilters === filterKey && (
                    <div className="mt-3 border-l-2 border-[var(--nd-rule)] pl-3">
                      <div className="mb-2 text-meta leading-relaxed text-muted-foreground">
                        省略 = 加载该包声明过的全部同名资源；关闭 = <code className="font-mono">[]</code> 全不加载；
                        自定义支持 glob、<code className="font-mono">!排除</code>、<code className="font-mono">+精确包含</code>、
                        <code className="font-mono">-精确排除</code>。过滤只能收窄包的 manifest，不能凭空暴露资源。
                      </div>
                      {pkg.scope === 'project' && (
                        <label className="mb-2 flex items-start gap-2 text-meta text-muted-foreground">
                          <input
                            type="checkbox"
                            checked={filterDraft.autoload}
                            onChange={(e) => setFilterDraft((draft) => ({ ...draft, autoload: e.target.checked }))}
                            className="mt-0.5 size-3.5 accent-[var(--nd-accent)]"
                          />
                          <span>项目条目整体替换用户条目（默认）；取消勾选则写入 autoload=false，作为用户包的过滤增量。</span>
                        </label>
                      )}
                      <div className="grid gap-2 md:grid-cols-2">
                        {FILTER_TYPES.map((type) => (
                          <label key={type} className="grid gap-1">
                            <span className="flex items-center gap-2 font-mono text-micro text-muted-foreground">
                              <input
                                type="checkbox"
                                checked={filterDraft.enabled[type]}
                                onChange={(e) => setFilterDraft((draft) => ({
                                  ...draft,
                                  enabled: { ...draft.enabled, [type]: e.target.checked },
                                }))}
                                className="size-3.5 accent-[var(--nd-accent)]"
                              />
                              {FILTER_LABELS[type]}
                            </span>
                            <textarea
                              value={filterDraft.patterns[type]}
                              onChange={(e) => setFilterDraft((draft) => ({
                                ...draft,
                                patterns: { ...draft.patterns, [type]: e.target.value },
                              }))}
                              disabled={!filterDraft.enabled[type]}
                              rows={2}
                              spellCheck={false}
                              placeholder={filterDraft.enabled[type] ? '留空 = 全部；每行/逗号一个 pattern' : '该类型全部禁用'}
                              className="w-full resize-y border border-[var(--nd-rule)] bg-transparent px-2 py-1.5 font-mono text-micro text-foreground outline-none focus:border-foreground disabled:opacity-40"
                            />
                          </label>
                        ))}
                      </div>
                      <div className="mt-3 flex items-center gap-2">
                        <Button
                          size="xs"
                          disabled={Boolean(busy)}
                          onClick={() => void saveFilters(pkg)}
                        >
                          {busy === `filters:${pkg.source}` ? '保存中…' : '保存过滤'}
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={Boolean(busy)}
                          onClick={() => {
                            setFilterDraft(emptyFilterDraft())
                            setNotice('已重置为加载全部资源，点「保存过滤」后生效')
                          }}
                        >
                          重置为全部
                        </Button>
                        <Button variant="ghost" size="xs" disabled={Boolean(busy)} onClick={() => setEditingFilters(null)}>
                          取消
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </PageSection>
    </div>
  )
}

