import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Disclosure, PageSection } from '@/components/layout/PageFrame'
import type { ModelAuthProvider } from '@/api/modelAuth'

export interface ProviderAuthSectionProps {
  providers: ModelAuthProvider[]
  sessionId: string
  busyId: string | null
  loggedInCount: number
  onLogin: (provider: ModelAuthProvider) => void
  onLogout: (provider: ModelAuthProvider) => void
}

export function ProviderAuthSection(props: ProviderAuthSectionProps) {
  const { providers, sessionId, busyId, loggedInCount, onLogin, onLogout } = props

  return (
    <Disclosure title="OAuth 登录" summary={loggedInCount + ' 个已登录'}>
      <PageSection
        title="授权渠道"
        description="直接走 pi 官方 ModelRuntime 登录与凭据存储；授权过程会使用当前会话的对话框。"
        actions={<span className="nd-meta">{loggedInCount} 个已登录</span>}
      >
        <div className="grid gap-px overflow-hidden rounded-md border border-[var(--nd-rule)] bg-[var(--nd-rule)]">
          {providers.map((provider) => (
            <div key={provider.id} className="flex flex-wrap items-center gap-3 bg-[var(--nd-paper)] px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-ui font-medium text-foreground">{provider.name}</span>
                  <span className="font-mono text-micro text-muted-foreground">{provider.id}</span>
                  {provider.subscription && <span className="nd-badge">订阅</span>}
                </div>
                <p className="mt-0.5 font-mono text-micro text-muted-foreground">{provider.oauth_name}</p>
              </div>
              <span className={`nd-badge ${provider.configured ? 'text-success' : 'text-muted-foreground'}`}>
                {provider.configured ? (provider.using_oauth ? 'OAuth 已登录' : '已配置') : '未登录'}
              </span>
              {provider.using_oauth ? (
                <Button size="xs" variant="ghost" disabled={busyId === provider.id} onClick={() => onLogout(provider)}>
                  {busyId === provider.id ? <Spinner className="size-3" /> : null} 退出
                </Button>
              ) : (
                <Button size="xs" variant="outline" disabled={busyId === provider.id || !sessionId} onClick={() => onLogin(provider)}>
                  {busyId === provider.id ? <Spinner className="size-3" /> : null} {provider.configured ? '改用 OAuth 登录' : provider.login_label}
                </Button>
              )}
            </div>
          ))}
        </div>
        {!sessionId && <p className="mt-2 font-mono text-micro text-muted-foreground">先打开一个会话，才能驱动该会话的 ModelRuntime 登录。</p>}
      </PageSection>
    </Disclosure>
  )
}
