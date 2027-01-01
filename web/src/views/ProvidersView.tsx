import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { RefreshCw } from 'lucide-react'
import { PageFrame, PageHeader, PageSection } from '@/components/layout/PageFrame'
import { ProviderEditDialog } from '@/components/providers/ProviderEditDialog'
import { ProviderRunwayRow } from '@/components/providers/ProviderRunwayRow'
import { ProviderAddSources } from '@/components/providers/ProviderAddSources'
import { ProviderCreateForm } from '@/components/providers/ProviderCreateForm'
import { ProviderAuthSection } from '@/components/providers/ProviderAuthSection'
import { ProviderAdvancedSection } from '@/components/providers/ProviderAdvancedSection'
import { useChatStore } from '@/stores/chat'
import { useProvidersPage } from '@/hooks/useProvidersPage'
import { getModelSelection } from '@/lib/modelSelection'
import { shortModelName } from '@/lib/modelOptions'
import type { ProviderRunwayEntry } from '@/lib/providerRunway'

export default function ProvidersView() {
  const availableModels = useChatStore((s) => s.availableModels)
  const page = useProvidersPage()

  const selection = getModelSelection()
  const providerId = selection.providerId || availableModels[0]?.provider
  const modelName = selection.modelName || availableModels[0]?.name
  const selected = page.modelScopeRows.find((row) => row.provider === providerId && row.model === modelName)
  const current = availableModels.find((item) => item.provider === providerId && item.name === modelName)
  const currentName = current?.displayName || shortModelName(modelName ?? '')
  const loggedInCount = page.modelAuthProviders.filter((provider) => provider.using_oauth).length

  return (
    <PageFrame>
      <PageHeader
        title="模型"
        description={current || selected ? '当前模型 · ' + currentName + '（' + (current?.providerLabel || selected?.label || providerId) + '）' : '想换个模型？在输入框下面就能选。'}
        actions={
          <>
            {!page.loading ? <span className="nd-meta">{page.providers.length} 个渠道 · {page.pluginModels.length} 个插件模型</span> : null}
            <Button variant="ghost" size="sm" onClick={() => void page.load()}><RefreshCw /> 刷新</Button>
          </>
        }
      />

      {page.loading ? (
        <div role="status" className="flex items-center justify-center gap-2 py-16 text-meta text-muted-foreground"><Spinner />正在读取模型…</div>
      ) : (
        <>
          <PageSection
            title="已接入渠道"
            description="有多个渠道时，排在前面的先尝试。临时关掉一个，设置会留着。"
            actions={<span className="nd-meta">{page.providers.filter((p) => p.enabled !== false).length} 个启用</span>}
          >
            {page.loadError ? (
              <div className="provider-state-panel">
                <p className="font-heading text-section text-foreground">读取渠道失败</p>
                <p className="mt-2 text-body text-muted-foreground">{page.loadError}</p>
                <Button className="mt-3" variant="outline" onClick={() => void page.load()}>重试</Button>
              </div>
            ) : page.providers.length === 0 ? (
              <div className="provider-state-panel provider-state-panel--empty">
                <span className="nd-eyebrow">从第一条路线开始</span>
                <p className="mt-2 font-heading text-section text-foreground">尚未配置任何渠道。</p>
                <p className="mt-2 max-w-[64ch] text-body leading-relaxed text-muted-foreground">
                  可以填写云端 API Key、使用 OAuth 登录，也可以探测本机 Ollama、LM Studio 或同步 Magpie。
                </p>
                <Button
                  className="mt-4"
                  size="sm"
                  onClick={() => document.getElementById('add-model')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                >
                  查看接入方式
                </Button>
              </div>
            ) : (
              <>
                <div className="provider-route-strip" aria-label="渠道优先顺序">
                  <div className="provider-route-strip__head">
                    <span className="nd-eyebrow">渠道优先顺序</span>
                    <p>
                      列表顺序同时决定本地模型故障时的回退遍历顺序。Maxma 会先尝试有凭据的云端渠道，再尝试其他本机服务。
                    </p>
                  </div>
                  {page.enabledRunway.length > 0 ? (
                    <div className="provider-route-strip__track">
                      {page.enabledRunway.slice(0, 5).map((entry, index) => {
                        const provider = entry.provider
                        const isCurrent = provider.id === providerId
                        return (
                          <div key={provider.id ?? provider.label} className="provider-route-stop" data-current={isCurrent || undefined}>
                            <span className="provider-route-stop__node" aria-hidden>{index + 1}</span>
                            <span className="provider-route-stop__copy">
                              <strong>{provider.label}</strong>
                              <small>{isCurrent ? '当前模型' : entry.isLocal ? '本机后备' : '云端后备'}</small>
                            </span>
                          </div>
                        )
                      })}
                      {page.enabledRunway.length > 5 && (
                        <span className="provider-route-strip__more">+{page.enabledRunway.length - 5}</span>
                      )}
                    </div>
                  ) : (
                    <p className="provider-route-strip__none">所有渠道均已停用，启用后才会形成路由顺序。</p>
                  )}
                </div>

                <div className="provider-runway" role="list" aria-label="模型渠道">
                  {page.runway.map((entry: ProviderRunwayEntry) => {
                    const p = entry.provider
                    const pid = p.id ?? p.label
                    return (
                      <ProviderRunwayRow
                        key={pid}
                        entry={entry}
                        health={page.health[pid]}
                        expanded={Boolean(page.openActions[pid])}
                        isCurrent={p.id === providerId}
                        testing={page.testing === pid}
                        discovering={page.discovering === pid}
                        rechecking={page.rechecking === pid}
                        canMoveUp={entry.rank > 1 && !page.reordering}
                        canMoveDown={entry.rank < page.runway.length && !page.reordering}
                        onMove={(direction) => void page.moveProvider(p, direction)}
                        onToggleEnabled={() => void page.toggleProvider(p)}
                        onTest={() => void page.testProvider(pid)}
                        onToggleExpanded={() => page.toggleActions(pid)}
                        onRecheck={() => void page.recheckHealth(p)}
                        onEdit={() => page.setEditingProvider(p)}
                        onDiscover={() => void page.discoverForExisting(p)}
                        onDelete={() => void page.removeProvider(pid)}
                      />
                    )
                  })}
                </div>
              </>
            )}
          </PageSection>

          <PageSection id="add-model" title="添加模型">
            <div className="flex flex-col gap-2.5">
              <ProviderAddSources
                magpieRunning={page.magpieRunning}
                magpieBusy={page.magpieBusy}
                onSyncMagpie={() => void page.syncMagpie()}
                localPreset={page.localPreset}
                onLocalPresetChange={page.setLocalPreset}
                localSetupBusy={page.localSetupBusy}
                onSetupLocalModel={() => void page.setupLocalModel()}
                pluginModels={page.pluginModels}
              />
              <ProviderCreateForm
                form={page.form}
                onFormChange={page.setForm}
                creating={page.creating}
                formBusy={page.formBusy}
                formModels={page.formModels}
                pickedModels={page.pickedModels}
                onTogglePickedModel={page.togglePickedModel}
                onTestConnection={() => void page.testFormConnection()}
                onDiscoverModels={() => void page.discoverForForm()}
                onCreate={() => void page.createProvider()}
              />
            </div>
          </PageSection>

          {page.modelAuthProviders.length > 0 && (
            <ProviderAuthSection
              providers={page.modelAuthProviders}
              sessionId={page.sessionId}
              busyId={page.modelAuthBusy}
              loggedInCount={loggedInCount}
              onLogin={(provider) => void page.loginModelAuth(provider)}
              onLogout={(provider) => void page.logoutModelAuth(provider)}
            />
          )}

          <ProviderAdvancedSection
            hardware={page.hardware}
            routing={page.routing}
            probing={page.probing}
            onRefreshHardware={() => void page.refreshHardware()}
            scope={{
              rows: page.modelScopeRows,
              groups: page.modelScopeGroups,
              filteredGroups: page.filteredModelScopeGroups,
              draft: page.enabledModelsDraft,
              saving: page.scopeSaving,
              query: page.modelScopeQuery,
              expandedProviders: page.expandedModelProviders,
              onQueryChange: page.setModelScopeQuery,
              onToggleProvider: page.toggleModelProvider,
              onToggleAll: page.toggleAllModelProviders,
              onToggleModel: page.toggleModelScope,
              onClear: page.clearModelScope,
            }}
          />

          <p className="mt-8 font-mono text-micro text-muted-foreground">
            模型不可用？<Link to="/help" className="text-foreground underline underline-offset-4">查看帮助</Link>
          </p>
          <ProviderEditDialog
            provider={page.editingProvider}
            onOpenChange={(open) => { if (!open) page.setEditingProvider(null) }}
            onSaved={() => page.load(false)}
          />
        </>
      )}
    </PageFrame>
  )
}
