import { lazy, Suspense, useEffect } from 'react'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { useCapabilitiesStore } from '@/stores/capabilities'
import { useOnboardingStore } from '@/stores/onboarding'
import { Skeleton } from '@/components/ui/skeleton'
import { AppShell } from '@/components/layout/AppShell'
import { QuickChatView } from '@/views/QuickChatView'
import { useAppInit } from '@/hooks/useAppInit'
const V = {
  Chat: lazy(() => import('@/views/ChatView')),
  Cowork: lazy(() => import('@/views/CoworkView')),
  Memory: lazy(() => import('@/views/MemoryView')),
  Evolution: lazy(() => import('@/views/EvolutionView')),
  News: lazy(() => import('@/views/NewsView')),
  Appearance: lazy(() => import('@/views/AppearanceView')),
  Help: lazy(() => import('@/views/HelpView')),
  GenUiSpike: lazy(() => import('@/views/GenUiSpikeView')),
  Providers: lazy(() => import('@/views/ProvidersView')),
  Soul: lazy(() => import('@/views/SoulView')),
  User: lazy(() => import('@/views/UserView')),
  MaxmaBlocker: lazy(() => import('@/views/MaxmaBlockerView')),
  Privacy: lazy(() => import('@/views/PrivacyView')),
  Metrics: lazy(() => import('@/views/MetricsView')),
  Settings: lazy(() => import('@/views/SettingsView')),
  PluginList: lazy(() => import('@/views/PluginListView')),
  PluginDetail: lazy(() => import('@/views/PluginDetailView')),
  JetHub: lazy(() => import('@/views/JetHubView')),
  Extension: lazy(() => import('@/views/ExtensionView')),
  Capabilities: lazy(() => import('@/views/CapabilitiesView')),
  Activity: lazy(() => import('@/views/ActivityView')),
  Collab: lazy(() => import('@/views/CollabView')),
  Share: lazy(() => import('@/views/ShareView')),
  Rules: lazy(() => import('@/views/RulesView')),
  FeatureUnavailable: lazy(() => import('@/views/FeatureUnavailableView')),
  NotFound: lazy(() => import('@/views/NotFoundView')),
  Onboarding: lazy(() => import('@/views/OnboardingView')),
}

interface RouteDef {
  path: string
  el: React.ReactNode
  title: string
  feature?: string
}

const ROUTES: RouteDef[] = [
  { path: '/', el: <V.Chat />, title: '对话' },
  { path: '/cowork', el: <V.Cowork />, title: '任务', feature: 'cowork' },
  { path: '/memory', el: <V.Memory />, title: '记忆', feature: 'memory' },
  { path: '/evolution', el: <V.Evolution />, title: '行为偏好', feature: 'memory' },
  { path: '/kb', el: <Navigate to="/memory" replace />, title: '记忆' },
  { path: '/news', el: <V.News />, title: '动态' },
  { path: '/appearance', el: <V.Appearance />, title: '外观' },
  { path: '/help', el: <V.Help />, title: '帮助' },
  { path: '/genui-spike', el: <V.GenUiSpike />, title: '生成式 UI 验证' },
  { path: '/providers', el: <V.Providers />, title: '模型提供商' },
  { path: '/soul', el: <V.Soul />, title: '角色设定' },
  { path: '/mcp', el: <Navigate to="/extensions?tab=mcp" replace />, title: 'MCP 服务' },
  { path: '/user', el: <V.User />, title: '用户' },
  { path: '/maxma-blocker', el: <V.MaxmaBlocker />, title: 'Maxma 阻止' },
  { path: '/privacy', el: <V.Privacy />, title: '隐私' },
  { path: '/metrics', el: <V.Metrics />, title: '指标' },
  { path: '/settings', el: <V.Settings />, title: '设置' },
  { path: '/plugins', el: <V.PluginList />, title: '插件', feature: 'plugins' },
  { path: '/plugins/:name/jet-hub', el: <V.JetHub />, title: 'Jet Hub', feature: 'plugins' },
  { path: '/plugins/:name', el: <V.PluginDetail />, title: '插件详情', feature: 'plugins' },
  { path: '/extensions', el: <V.Extension />, title: '工具与扩展' },
  { path: '/audit-log', el: <Navigate to="/privacy" replace />, title: '隐私' },
  { path: '/capabilities', el: <V.Capabilities />, title: '能力仪表盘' },
  { path: '/activity', el: <V.Activity />, title: '活动' },
  { path: '/collab', el: <V.Collab />, title: '协作', feature: 'collab' },
  { path: '/share/:id', el: <V.Share />, title: '分享的会话' },
  { path: '/rules', el: <V.Rules />, title: '质量规则', feature: 'rules' },
  { path: '/feature-unavailable', el: <V.FeatureUnavailable />, title: '功能不可用' },
]

/**
 * 能力清单 / 懒加载 chunk 还没到时的占位。
 *
 * 原来这里是一个居中 Spinner：整片画布空着，只有一个小圈在转，慢一点就像
 * "页面死了"。骨架沿用页面自己的节奏（眉标 → 标题 → 说明 → 内容块），
 * 首帧就有结构，等的时间也读得出"这页是什么"。
 */
function RouteSkeleton() {
  return (
    <div className="density-page" aria-busy="true" aria-label="正在加载页面">
      <Skeleton className="h-2.5 w-14" />
      <Skeleton className="mt-3 h-5 w-36" />
      <Skeleton className="mt-2.5 h-3 w-72 max-w-full" />
      <div className="mt-7 space-y-2.5">
        {[0, 1, 2, 3].map((row) => <Skeleton key={row} className="h-4 w-full" />)}
      </div>
    </div>
  )
}

/** 能力守卫：清单未加载先等一次 fetch；后端不可达时乐观放行，不阻塞页面。 */
function FeatureGate({ feature, children }: { feature?: string; children: React.ReactNode }) {
  const capabilities = useCapabilitiesStore((s) => s.capabilities)
  const fetchCapabilities = useCapabilitiesStore((s) => s.fetchCapabilities)

  useEffect(() => {
    if (!capabilities) void fetchCapabilities().catch(() => {})
  }, [capabilities, fetchCapabilities])

  if (!feature) return <>{children}</>
  if (!capabilities) return <RouteSkeleton />

  const cfg = capabilities.features?.[feature]
  const unavailable = cfg && (cfg.enabled === false || cfg.engine_supported === false)
  if (unavailable) {
    return <Navigate to={`/feature-unavailable?feature=${encodeURIComponent(feature)}&reason=${encodeURIComponent(String(cfg.reason ?? ''))}`} replace />
  }
  return <>{children}</>
}

function RouteFrame({ def }: { def: RouteDef }) {
  const location = useLocation()
  useEffect(() => {
    document.title = def.title ? `${def.title} - Maxma` : 'Maxma'
  }, [def.title, location.pathname])
  return (
    <div className="app-scroll route-enter">
      <FeatureGate feature={def.feature}>{def.el}</FeatureGate>
    </div>
  )
}

function AppRoutes() {
  return (
    <Suspense fallback={<RouteSkeleton />}>
      <Routes>
        {ROUTES.map((def) => (
          <Route key={def.path} path={def.path} element={<RouteFrame def={def} />} />
        ))}
        <Route path="*" element={<V.NotFound />} />
      </Routes>
    </Suspense>
  )
}

/** 不带 Router 外壳的完整应用内容，供已包 BrowserRouter 的悬浮球三态共享同一路由上下文。 */
export function AppContent() {
  useAppInit()
  return (
    <>
      <AppShell>
        <AppRoutes />
      </AppShell>
      <OnboardingOverlay />
    </>
  )
}

export function App() {
  return (
    <BrowserRouter>
      <AppContent />
    </BrowserRouter>
  )
}

function OnboardingOverlay() {
  const initialized = useOnboardingStore((s) => s.initialized)
  const completed = useOnboardingStore((s) => s.snapshot?.completed)
  if (!initialized || completed) return null
  return <Suspense fallback={null}><V.Onboarding /></Suspense>
}

/** Quick Chat 独立入口，与主应用共享 store/主题/API。 */
export function QuickChatApp() {
  useAppInit()
  return <QuickChatView />
}
