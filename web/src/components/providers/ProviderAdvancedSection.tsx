import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Disclosure, PageSection } from '@/components/layout/PageFrame'
import { ChevronDown, ChevronRight, Cpu, MemoryStick, MonitorCog, RefreshCw } from 'lucide-react'
import type {
  ModelScopeGroup,
  ModelScopeRow,
} from '@/lib/providerScope'
import type { ModelRouting, SystemHardware } from '@/hooks/useProvidersPage'

export interface ProviderModelScopeProps {
  rows: ModelScopeRow[]
  groups: ModelScopeGroup[]
  filteredGroups: ModelScopeGroup[]
  draft: string[]
  saving: boolean
  query: string
  expandedProviders: Set<string>
  onQueryChange: (value: string) => void
  onToggleProvider: (provider: string) => void
  onToggleAll: () => void
  onToggleModel: (key: string) => void
  onClear: () => void
}

export interface ProviderAdvancedSectionProps {
  hardware: SystemHardware | null
  routing: ModelRouting | null
  probing: boolean
  onRefreshHardware: () => void
  scope: ProviderModelScopeProps
}

export function ProviderAdvancedSection(props: ProviderAdvancedSectionProps) {
  const { hardware, routing, probing, onRefreshHardware, scope } = props
  const allExpanded = scope.groups.every((group) => scope.expandedProviders.has(group.provider))

  return (
    <Disclosure title="高级设置" summary="本机运行能力与模型范围">
      {hardware && (
        <section className="rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-paper)] p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-heading text-section font-medium text-foreground">本机运行能力</h2>
              <p className="mt-1 max-w-[64ch] text-meta leading-relaxed text-muted-foreground">
                {routing?.recommended
                  ? <>建议优先 <span className="text-foreground">{routing.recommended.model}</span>（{routing.recommended.providerLabel}）— {routing.recommended.reason}</>
                  : '还没有足够信息给出本地模型建议；重新探测硬件后再看。'}
              </p>
            </div>
            <Button variant="ghost" size="sm" disabled={probing} onClick={() => onRefreshHardware()}>
              {probing ? <Spinner className="size-3" /> : <RefreshCw className="size-3.5" />} 重新探测
            </Button>
          </div>
          <div className="mt-3 grid gap-px overflow-hidden rounded-md border border-[var(--nd-rule)] bg-[var(--nd-rule)] md:grid-cols-3">
            <div className="flex items-center gap-2 bg-[var(--nd-paper-sunken)] px-3 py-2.5 font-mono text-micro text-muted-foreground"><Cpu className="size-3.5" /> {hardware.cpuModel} · {hardware.cpuCores} 线程</div>
            <div className="flex items-center gap-2 bg-[var(--nd-paper-sunken)] px-3 py-2.5 font-mono text-micro text-muted-foreground"><MemoryStick className="size-3.5" /> {(hardware.memoryTotalBytes / 1024 ** 3).toFixed(1)} GB · 可用 {(hardware.memoryFreeBytes / 1024 ** 3).toFixed(1)} GB</div>
            <div className="flex items-center gap-2 bg-[var(--nd-paper-sunken)] px-3 py-2.5 font-mono text-micro text-muted-foreground"><MonitorCog className="size-3.5" /> {hardware.gpus.length > 0 ? hardware.gpus.map((gpu) => `${gpu.name}${gpu.memoryBytes ? ` ${(gpu.memoryBytes / 1024 ** 3).toFixed(1)}GB` : ''}`).join(' / ') : '未识别到独显'}</div>
          </div>
          {hardware.warnings.length > 0 && <p className="mt-3 font-mono text-micro leading-relaxed text-muted-foreground">{hardware.warnings.join('；')}</p>}
        </section>
      )}

      <PageSection
        title="模型范围"
        description="勾选后，输入框的“下一个模型”只在这个范围内循环；不勾任何模型 = 全部可用。范围对新会话生效，当前会话点旁边的切换按钮也会使用最新范围。"
        actions={<span className="nd-meta">{scope.saving ? '保存中…' : scope.draft.length > 0 ? `已选 ${scope.draft.length} 个` : '全部可用'}</span>}
      >
        {scope.rows.length === 0 ? (
          <p className="rounded-md border border-[var(--nd-rule)] bg-[var(--nd-paper)] px-4 py-5 text-body text-muted-foreground">
            还没有可选模型；先添加渠道或拉取模型后再设置范围。
          </p>
        ) : (
          <div className="overflow-hidden rounded-md border border-[var(--nd-rule)] bg-[var(--nd-paper)]">
            <div className="flex flex-col gap-2 border-b border-[var(--nd-rule)] p-2 sm:flex-row">
              <Input
                value={scope.query}
                onChange={(event) => scope.onQueryChange(event.target.value)}
                placeholder="搜索模型或渠道…"
                aria-label="搜索模型范围"
                className="h-8"
              />
              {scope.query.trim() === '' && (
                <Button
                  variant="ghost"
                  size="xs"
                  className="shrink-0"
                  onClick={() => scope.onToggleAll()}
                >
                  {allExpanded ? '收起全部' : '展开全部'}
                </Button>
              )}
            </div>
            <div className="max-h-80 overflow-y-auto">
              {scope.filteredGroups.length === 0 ? (
                <div className="px-3 py-6 text-center text-meta text-muted-foreground">没有匹配的模型</div>
              ) : scope.filteredGroups.map((group) => {
                // 搜索时强制展开，避免“搜到了却藏在折叠组里”。
                const expanded = scope.query.trim() !== '' || scope.expandedProviders.has(group.provider)
                const selected = group.rows.filter((row) => scope.draft.includes(row.key)).length
                return (
                  <div key={group.provider}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 border-b border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] px-3 py-2 text-left hover:bg-[var(--nd-paper)]"
                      aria-expanded={expanded}
                      onClick={() => scope.onToggleProvider(group.provider)}
                    >
                      {expanded
                        ? <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                        : <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
                      <span className="min-w-0 flex-1 truncate font-mono text-micro text-foreground">{group.label} · {group.provider}</span>
                      <span className="font-mono text-micro text-muted-foreground">
                        {selected > 0 ? `已选 ${selected} / ` : ''}{group.rows.length}
                      </span>
                    </button>
                    {expanded && group.rows.map((row) => {
                      const checked = scope.draft.includes(row.key)
                      return (
                        <label
                          key={row.key}
                          className="flex cursor-pointer items-center gap-3 border-b border-[var(--nd-rule)] px-3 py-2.5 pl-8 last:border-b-0 hover:bg-[var(--nd-paper-sunken)]"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => scope.onToggleModel(row.key)}
                            className="size-3.5 accent-[var(--nd-accent)]"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-ui text-foreground">{row.model}</span>
                            <span className="mt-0.5 block truncate font-mono text-micro text-muted-foreground">{row.provider} · {row.label}</span>
                          </span>
                        </label>
                      )
                    })}
                  </div>
                )
              })}
            </div>
            {scope.draft.length > 0 && (
              <div className="flex items-center justify-between gap-3 border-t border-[var(--nd-rule)] px-3 py-2">
                <span className="font-mono text-micro text-muted-foreground">清空后恢复“全部可用”，不是禁用。</span>
                <Button variant="ghost" size="xs" disabled={scope.saving} onClick={() => scope.onClear()}>清空范围</Button>
              </div>
            )}
          </div>
        )}
      </PageSection>
    </Disclosure>
  )
}
