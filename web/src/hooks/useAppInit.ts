import { useEffect } from 'react'
import { toast } from 'sonner'
import { useSessionStore } from '@/stores/session'
import { useOnboardingStore } from '@/stores/onboarding'
import { useCapabilitiesStore } from '@/stores/capabilities'
import { useHealthStore } from '@/stores/health'
import { flushAllTurnsOnPageLeave } from '@/hooks/chat/turnStore'
import { CAPABILITIES_REFRESH_INTERVAL_MS } from '@/stores/capabilities'
import { createLogger } from '@/utils/logger'

const log = createLogger('appInit')

/** 应用启动编排：会话初始化 / 引导 / 能力发现 / 健康轮询 / 全局事件与快捷键。 */
export function useAppInit() {
  useEffect(() => {
    let cancelled = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined

    const session = useSessionStore.getState()
    const onboarding = useOnboardingStore.getState()
    const caps = useCapabilitiesStore.getState()
    const health = useHealthStore.getState()

    void session.initIfNeeded().then((ok) => {
      if (!ok && !cancelled) {
        toast.error('会话初始化失败，请检查后端服务后重试')
        // SESSION-INIT-001：10s 后自动恢复，避免卡在「空会话 + 不可发送」。
        retryTimer = setTimeout(() => {
          void session.initIfNeeded().then((ok2) => {
            if (ok2) toast.success('会话已恢复')
            else toast.error('会话初始化失败，正在自动重试…')
          })
        }, 10000)
      }
    })
    void onboarding.initialize()
    void caps.fetchCapabilities().catch(() => {})
    health.startPolling()

    const capTimer = setInterval(() => {
      void useCapabilitiesStore.getState().refreshCapabilities().catch(() => {})
    }, CAPABILITIES_REFRESH_INTERVAL_MS)

    // 全局 toast 通道（旧 maxma:toast / maxma:error）
    // 同一句话连点两次时用同一个 id 替换，而不是在右下角叠两条一样的：
    // 重复往往说明「上一次没反应」的错觉，再盖一条只会让人更以为没生效。
    const onToast = (e: Event) => {
      const detail = (e as CustomEvent<{ message?: string; level?: string }>).detail ?? {}
      const message = detail.message || '发生了意外错误'
      const level = detail.level || 'info'
      const id = `maxma:${message}`
      if (level === 'error') toast.error(message, { id })
      else if (level === 'success') toast.success(message, { id })
      else if (level === 'warning') toast.warning(message, { id })
      else toast(message, { id })
    }
    const onError = (e: Event) => {
      const detail = (e as CustomEvent<{ message?: string }>).detail ?? {}
      const message = detail.message || '发生了意外错误'
      toast.error(message, { id: `maxma:${message}` })
    }
    window.addEventListener('maxma:toast', onToast)
    window.addEventListener('maxma:error', onError)

    // 页面切后台暂停装饰动画
    const onVisibility = () => document.documentElement.classList.toggle('animations-paused', document.hidden)
    document.addEventListener('visibilitychange', onVisibility)

    // 刷新/关闭窗口前把进行中的轮次落盘
    window.addEventListener('pagehide', flushAllTurnsOnPageLeave)

    // 全局快捷键（Ctrl+K / Ctrl+N / Ctrl+L）统一由 AppShell 接管：
    // 那三个键都要导航，而导航要在 Router 里才有 useNavigate。这里只管启动期的事。

    // 健康恢复后补刷会话列表
    let hadHealth = !!useHealthStore.getState().health
    const unsubHealth = useHealthStore.subscribe((state) => {
      const has = !!state.health
      if (!hadHealth && has) void useSessionStore.getState().refreshSessions().catch((err) => log.warn('refreshSessions failed:', err))
      hadHealth = has
    })

    return () => {
      cancelled = true
      clearTimeout(retryTimer)
      clearInterval(capTimer)
      window.removeEventListener('maxma:toast', onToast)
      window.removeEventListener('maxma:error', onError)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', flushAllTurnsOnPageLeave)
      unsubHealth()
      useHealthStore.getState().stopPolling()
    }
  }, [])
}
