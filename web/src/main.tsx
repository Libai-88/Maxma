import { createRoot } from 'react-dom/client'
import './index.css'
import { App } from './router'
import { request } from '@/api'
import { waitForBackend } from '@/utils/env'
import { restoreTheme } from '@/lib/theme'
import { restoreFrontend } from '@/lib/frontend'
import { restoreDensity } from '@/lib/density'
import { restoreMaterial } from '@/lib/material'
import { restoreTypography } from '@/lib/typography'
import { initPressSpring } from '@/lib/press-spring'
import { useFrontendStore } from '@/stores/frontend'
import { bootHintText, bootStatusText } from '@/lib/bootStatus'
import { showToast } from '@/lib/toast'

/**
 * 前端运行时诊断上报（便携版无 DevTools 时的排查通道）。
 * DIAG-429-001：节流 + 去重，避免 WebView2 异常风暴撞上后端限流。
 */
const DIAG_MIN_INTERVAL_MS = 1000
const DIAG_DEDUPE_WINDOW_MS = 10000
let lastDiagTs = 0
let lastDiagMsg = ''
let lastDiagMsgTs = 0

function reportDiag(kind: string, msg: string, diagnostic: Record<string, unknown> = {}) {
  const now = Date.now()
  if (msg === lastDiagMsg && now - lastDiagMsgTs < DIAG_DEDUPE_WINDOW_MS) return
  if (now - lastDiagTs < DIAG_MIN_INTERVAL_MS) return
  lastDiagTs = now
  lastDiagMsg = msg
  lastDiagMsgTs = now
  try {
    const url = `${location.pathname}${location.hash}`
    const traceId = crypto.randomUUID().replace(/-/g, '')
    void request('/diagnostics/frontend', {
      method: 'POST',
      body: JSON.stringify({
        kind,
        msg: String(msg).slice(0, 12000),
        url,
        ts: Date.now(),
        trace_id: traceId,
        diagnostic: {
          ...diagnostic,
          route: url,
          user_agent: navigator.userAgent,
          viewport: `${window.innerWidth}x${window.innerHeight}`,
        },
      }),
    }).catch(() => { /* 诊断通道失败不阻塞 */ })
  } catch { /* silent */ }
}

window.addEventListener('error', (e) => {
  reportDiag('error', e.error instanceof Error ? e.error.stack || e.message : e.message, {
    filename: e.filename, line: e.lineno, column: e.colno,
    name: e.error instanceof Error ? e.error.name : null,
  })
})
/**
 * 未处理的 Promise 失败：诊断通道一直在记，但**用户看不到**——27 处 `void api.xxx()`
 * 这种即发即忘的调用失败时，界面只会停在旧状态上。这里补一条去重后的提示。
 *
 * 不打扰的两类：AbortError（页面/请求被主动取消）与网络层失败（断网、后端重启），
 * 前者是预期行为，后者已经有各自的连接状态提示。
 */
const REJECTION_TOAST_WINDOW_MS = 10_000
const rejectionSeen = new Map<string, number>()
let appMounted = false

function shouldSurfaceRejection(reason: unknown): string | null {
  const name = reason instanceof Error ? reason.name : ''
  if (name === 'AbortError') return null
  const message = reason instanceof Error ? (reason.message || name) : String(reason)
  if (/failed to fetch|networkerror|load failed|aborted/i.test(message)) return null
  return message.slice(0, 160) || '未知错误'
}

window.addEventListener('unhandledrejection', (e) => {
  reportDiag('rejection', e.reason instanceof Error ? (e.reason.stack || e.reason.message) : String(e.reason), {
    name: e.reason instanceof Error ? e.reason.name : typeof e.reason,
  })
  if (!appMounted) return
  const message = shouldSurfaceRejection(e.reason)
  if (!message) return
  const now = Date.now()
  if (now - (rejectionSeen.get(message) ?? 0) < REJECTION_TOAST_WINDOW_MS) return
  rejectionSeen.set(message, now)
  if (rejectionSeen.size > 50) rejectionSeen.clear()
  showToast(`操作失败：${message}`, 'error')
})

const bootStartedAt = Date.now()

async function boot() {
  const backup = window.maxmaDesktop?.backup
  const page = new URLSearchParams(window.location.search)
  if (backup && !page.has('companion') && !page.has('popout') && !page.has('quick-chat')) {
    let receipt = ''
    try {
      const pending = await backup.restoredBrowser()
      if (pending) {
        const { restorePortableBrowserState } = await import('@/lib/portableBackupStorage')
        await restorePortableBrowserState(pending.state)
        await backup.acknowledgeBrowser(pending.id)
        receipt = '备份已恢复。请检查工作区路径和定时任务。'
      }
    } catch (error) {
      receipt = `本地文档恢复未完成：${error instanceof Error ? error.message : String(error)}`
    }
    if (receipt) try { sessionStorage.setItem('maxma.backup.restore-receipt', receipt) } catch { /* storage unavailable */ }
  }
  // 先把上次保存的主题与密度贴上再等后端：否则选了浅色/紧凑的人每次启动
  // 都会先看到一屏默认外观（等后端就绪的这段时间不短，闪烁很明显）。
  restoreTheme()
  restoreFrontend()
  restoreDensity()
  restoreMaterial()
  restoreTypography()
  initPressSpring()
  const splash = document.getElementById('app-loading')
  const setBootStatus = (text: string) => {
    const el = document.getElementById('boot-status-text')
    if (el) el.textContent = text
  }

  const elapsedEl = document.getElementById('boot-elapsed')
  const hintEl = document.getElementById('boot-hint')
  let backendReady = false
  let backendError = ''
  try {
    backendReady = await waitForBackend(undefined, undefined, (attempt, maxAttempts, elapsedMs) => {
      setBootStatus(bootStatusText(attempt, maxAttempts, elapsedMs))
      const hint = bootHintText(elapsedMs)
      if (hintEl && hint && hintEl.textContent !== hint) hintEl.textContent = hint
      else if (hintEl && !hint) hintEl.textContent = ''
      if (elapsedEl) elapsedEl.hidden = true
    })
  } catch (err) {
    backendError = err instanceof Error ? err.message : String(err)
  }

  if (!backendReady) {
    if (splash) splash.remove()
    const el = document.getElementById('app')
    if (el) {
      const detail = backendError ? ` (${backendError})` : ''
      const waited = Math.round((Date.now() - bootStartedAt) / 1000)
      // 颜色只来自 index.html 的 --boot-* 变量（主题守卫不允许在 TS 里写字面色值）。
      const tone = 'var(--boot-fg)'
      el.innerHTML = `<div role="alert" style="display:flex;align-items:center;justify-content:center;height:100vh;padding:24px;font-family:sans-serif;color:${tone};text-align:center"><p>后端服务启动失败（等待 ${waited} 秒后放弃），请重启应用后重试。${detail}<br /><span style="opacity:.7">排查：确认没有第二个 Maxma 实例占用端口，或查看数据目录下的 logs/diagnostics.jsonl。</span></p></div>`
    }
    return
  }

  // 后端保存的壳层选择是跨端口/重启的权威值；渲染前恢复可避免先闪错界面。
  await useFrontendStore.getState().hydrate()

  // 诊断句柄在挂载后异步补齐，不让仅供调试的 store 动态导入阻塞首帧渲染。
  void Promise.all([import('@/stores/chat'), import('@/stores/session')])
    .then(([{ useChatStore }, { useSessionStore }]) => {
      ;(window as unknown as Record<string, unknown>).__maxma = { chat: useChatStore, session: useSessionStore }
    })
    .catch(() => { /* 调试句柄加载失败不影响正常使用 */ })
  setBootStatus('后端服务已就绪')
  if (splash) splash.remove()
  const root = document.getElementById('app')
  if (root) {
    const params = new URLSearchParams(window.location.search)
    const isPopout = params.has('popout')
    const companionSurface = params.get('companion')
    if (companionSurface) {
      document.title = 'Maxma 悬浮球'
      if (companionSurface === 'orb') {
        void import('@/views/companion/OrbRoot').then(({ OrbRoot }) => {
          if (root) createRoot(root).render(<OrbRoot />)
        })
      } else {
        void import('@/views/companion/CompanionRoot').then(({ CompanionRoot }) => {
          if (root) createRoot(root).render(<CompanionRoot />)
        })
      }
    } else if (isPopout) {
      void import('@/views/PopoutView').then(({ PopoutView }) => {
        if (root) createRoot(root).render(<PopoutView />)
      })
    } else {
      createRoot(root).render(<App />)
    }
    // Toaster 随 AppShell 挂载；在此之前派发的 toast 会丢，所以先立标志。
    appMounted = true
  }
}

void boot()
