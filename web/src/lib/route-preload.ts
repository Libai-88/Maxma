/**
 * route-preload.ts — 路由懒加载的单一加载器注册表与意图/空闲预热。
 *
 * 设计原则：
 * 1) React.lazy 与预热共用同一个带缓存的 loader：预取完成的模块与 import() 缓存、
 *    Vite __vitePreload 依赖预载完全复用，点击时不再现场下载/解析/等待 chunk。
 * 2) 预取失败不缓存 rejected Promise（清出缓存允许后续重试），也不弹错打断用户。
 * 3) 首条最高频路由（/providers）在首帧提交后立即开始加载（不等 idle 回调，避免浏览器推迟 idle
 *    导致首屏后 ~120ms 即点仍现场拉 chunk）；其余路由严格串行走空闲槽位，绝不并发轰击主线程。
 *    重负载工作台（/cowork 演示/画布工作台）不进自动空闲队列，只做悬停/聚焦意图预热。
 */

const moduleCache = new Map<string, Promise<unknown>>()

function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const existing = moduleCache.get(key) as Promise<T> | undefined
  if (existing) return existing
  const p = load().catch((err: unknown) => {
    moduleCache.delete(key)
    throw err
  })
  moduleCache.set(key, p)
  return p
}

export const ROUTE_LOADERS = {
  Chat: () => cached('Chat', () => import('@/views/ChatView')),
  Cowork: () => cached('Cowork', () => import('@/views/CoworkView')),
  Memory: () => cached('Memory', () => import('@/views/MemoryView')),
  Evolution: () => cached('Evolution', () => import('@/views/EvolutionView')),
  News: () => cached('News', () => import('@/views/NewsView')),
  Appearance: () => cached('Appearance', () => import('@/views/AppearanceView')),
  Help: () => cached('Help', () => import('@/views/HelpView')),
  GenUiSpike: () => cached('GenUiSpike', () => import('@/views/GenUiSpikeView')),
  Providers: () => cached('Providers', () => import('@/views/ProvidersView')),
  Soul: () => cached('Soul', () => import('@/views/SoulView')),
  User: () => cached('User', () => import('@/views/UserView')),
  MaxmaBlocker: () => cached('MaxmaBlocker', () => import('@/views/MaxmaBlockerView')),
  Privacy: () => cached('Privacy', () => import('@/views/PrivacyView')),
  Metrics: () => cached('Metrics', () => import('@/views/MetricsView')),
  Settings: () => cached('Settings', () => import('@/views/SettingsView')),
  PluginList: () => cached('PluginList', () => import('@/views/PluginListView')),
  PluginDetail: () => cached('PluginDetail', () => import('@/views/PluginDetailView')),
  JetHub: () => cached('JetHub', () => import('@/views/JetHubView')),
  Extension: () => cached('Extension', () => import('@/views/ExtensionView')),
  Capabilities: () => cached('Capabilities', () => import('@/views/CapabilitiesView')),
  Activity: () => cached('Activity', () => import('@/views/ActivityView')),
  Collab: () => cached('Collab', () => import('@/views/CollabView')),
  Share: () => cached('Share', () => import('@/views/ShareView')),
  Rules: () => cached('Rules', () => import('@/views/RulesView')),
  FeatureUnavailable: () => cached('FeatureUnavailable', () => import('@/views/FeatureUnavailableView')),
  NotFound: () => cached('NotFound', () => import('@/views/NotFoundView')),
  Onboarding: () => cached('Onboarding', () => import('@/views/OnboardingView')),
}

const PATH_LOADERS: Record<string, () => Promise<unknown>> = {
  '/': ROUTE_LOADERS.Chat,
  '/cowork': ROUTE_LOADERS.Cowork,
  '/memory': ROUTE_LOADERS.Memory,
  '/evolution': ROUTE_LOADERS.Evolution,
  '/news': ROUTE_LOADERS.News,
  '/appearance': ROUTE_LOADERS.Appearance,
  '/help': ROUTE_LOADERS.Help,
  '/providers': ROUTE_LOADERS.Providers,
  '/soul': ROUTE_LOADERS.Soul,
  '/user': ROUTE_LOADERS.User,
  '/privacy': ROUTE_LOADERS.Privacy,
  '/metrics': ROUTE_LOADERS.Metrics,
  '/settings': ROUTE_LOADERS.Settings,
  '/plugins': ROUTE_LOADERS.PluginList,
  '/extensions': ROUTE_LOADERS.Extension,
  '/capabilities': ROUTE_LOADERS.Capabilities,
  '/activity': ROUTE_LOADERS.Activity,
  '/rules': ROUTE_LOADERS.Rules,
}

/** 用户悬停、键盘聚焦或触屏接触导航项时预热目标路由；立即返回 Promise 供测试等待。 */
export function preloadRoute(to: string): Promise<unknown> {
  const path = (to.split('?')[0] || '/').replace(/\/+$/, '') || '/'
  const loader = PATH_LOADERS[path]
  if (!loader) return Promise.resolve()
  return loader().catch(() => { /* 预热失败静默忽略，真实点击仍走正常加载与错误边界 */ })
}

/** 高频轻量页面优先入队；设置页含独立 CSS 放稍后，/cowork 仅悬停预热。 */
const IDLE_PRELOAD_PATHS: readonly string[] = [
  '/providers',
  '/extensions',
  '/memory',
  '/metrics',
  '/appearance',
  '/news',
  '/help',
  '/soul',
  '/privacy',
  '/settings',
]

let idleStarted = false

// 常用汉字样本：空闲时用 FontFaceSet.load 提前把覆盖这些字的 Noto Sans SC unicode 子集拉入缓存，
// 避免首次进入新页面时新汉字触发字体 swap 二次重排（实测仅 ~30ms 即可本地拉完所需子集）。
const COMMON_FONT_SAMPLE = '的一是不了在人有我他这为之大来以个中上们到说国和地也子时道出而要于就下得可你年生自会那后能对着事其里所去行过家十用发天如然作方成者多日都三小军二无同么经法当起与好看学进种将还分此心前面又定见只主没公从己动实工合现最体开机把间量因知些思点电样面做被外门化头理长明起名高部新管女件展教老结已特线变代质程问场平种手度信单照七第给养题书员境品值后级美安友乐景器术刻款思铁磨剪灯客瓶食衣床窗风雪花鸟山海云雨石金玉木竹火土水光影声色味香软温暖凉清亮暗快慢轻重强弱软硬增减升降温调测验算绘图画写读写听音字词篇段句标志签栏侧顶底框卡钮键弹窗层浮板模态抽屉滑块开关选框输入输出错误警告成功提示加载空态暂无数据配置参数权限账号密码密钥接口模型渠道工具插件记忆偏好消息流对话会话历史归档删除编辑复制粘贴撤销重做保存取消确认提交搜索过滤排序分组展开收起折叠拖动缩放移动键盘鼠标触控手势动画过渡弹簧阻尼延迟响应渲染帧率性能内存占用显存核心线程进程网络请求超时重试取消队列缓存同步异步并发锁阻塞释放连接断线重连认证授权令牌刷新过期失效重置默认主题浅色深色外观界面设置系统通用辅助功能关于版本更新日志反馈帮助我们提供商优先级回退本地云端凭据登录退出密钥地址探测同步网关运行状态离线启用停用排序新增自定义能力内置扩展技能包详情介绍描述用量统计成功率耗时趋势区间筛选全部角色用户隐私安全规则敏感拦截脱敏导出导入备份恢复重置默认语言简体中文英文外观主题家族浅色深色毛玻璃纸面材质对比度字号缩放紧凑标准宽屏密度布局导航侧栏悬浮快捷指令面板'

function preloadCommonFonts(): void {
  try {
    if (typeof document === 'undefined' || !document.fonts || typeof document.fonts.load !== 'function') return
    void Promise.allSettled([
      document.fonts.load('14px "Noto Sans SC Variable"', COMMON_FONT_SAMPLE),
      document.fonts.load('600 14px "Noto Sans SC Variable"', COMMON_FONT_SAMPLE),
    ])
  } catch { /* 字体预载失败不影响任何页面功能 */ }
}

type IdleWindow = Window & {
  requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
}

function inIdle(cb: () => void, timeoutMs: number): void {
  const w = window as IdleWindow
  if (typeof w.requestIdleCallback === 'function') {
    w.requestIdleCallback(cb, { timeout: timeoutMs })
  } else {
    window.setTimeout(cb, 40)
  }
}

/** 首屏挂载后由 AppRoutes 调用一次：利用浏览器真正空闲时段把常用路由提前解析进模块缓存。 */
export function scheduleRoutePreload(): void {
  if (idleStarted || typeof window === 'undefined') return
  const nav = navigator as Navigator & { connection?: { saveData?: boolean } }
  if (nav.connection?.saveData) return
  idleStarted = true

  const queue = [...IDLE_PRELOAD_PATHS]
  const first = queue.shift()
  const pump = () => {
    const next = queue.shift()
    if (!next) return
    void preloadRoute(next).then(() => {
      window.setTimeout(() => inIdle(pump, 900), 20)
    })
  }
  // 首帧提交后立刻预载第一条高频路由；完成后再在 idle 槽位里串行预热其余路由与常用字体子集。
  void (first ? preloadRoute(first) : Promise.resolve()).then(() => {
    inIdle(preloadCommonFonts, 400)
    inIdle(pump, 500)
  })
}
