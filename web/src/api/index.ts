import { createWorkspaceApi } from './workspace'
import { createDeckApi } from './decks'
import { createMaterialsApi } from './materials'
import { createProvidersApi } from './providers'
import { createCoworkApi } from './cowork'
import { createSettingsPanelsApi } from './settings-panels'
import { createSessionsApi } from './sessions'
import { createMcpApi } from './mcp'
import { createModelAuthApi } from './modelAuth'
import { createPackagesApi } from './packages'
import { createSystemApi } from './system'
import { createPluginsApi } from './plugins'
import { createRulesApi } from './rules'
import { createPersonaApi } from './persona'
import { createDocsApi } from './docs'
import { createRuntimeApi } from './runtime'
export type { TtsConfig, SubAgentConfig, ExtensionUpdateConfig } from './settings-panels'
import { getApiBase } from '@/utils/env'
import { createLogger } from '@/utils/logger'

const log = createLogger('api')

// ── Panel Config 类型 ──

// GAP-A2-001：TTS 提供商收敛为 system（WebView2 speechSynthesis 系统语音，
// 零 API 成本）。edge-tts/openai-tts 为历史假配置（从未接线），后端读取时
// 会规范化为 system（见 settings_panels.py）。


// getApiBase() 返回同源相对路径（/api），运行期恒定，模块加载时算一次即可。
const BASE = getApiBase()

/** 运行时从后端获取的 Token。桌面端与浏览器端都以这份为准。 */
let token = ''

/** Token 是否已从运行时接口获取 */
let tokenFetchedAtRuntime = false
let tokenLoadPromise: Promise<void> | null = null
/** 版本号计数器，防止 resetToken() 与 ensureTokenLoaded() 的 finally 块竞态 */
let tokenLoadVersion = 0

export function getToken(): string {
  return token
}

/**
 * 运行时获取 Token（桌面应用模式）。
 * 当构建时未注入 Token 时，首次 API 调用会触发此函数。
 * 导出为 ensureTokenLoaded 供 WebSocket 连接前调用。
 * 失败后自动重试最多 3 次（间隔 1s 递增），全部失败则抛出错误，
 * 防止静默失败导致未认证请求发出。
 */
export async function ensureTokenLoaded(): Promise<void> {
  if (tokenFetchedAtRuntime) return
  if (!tokenLoadPromise) {
    const capturedVersion = tokenLoadVersion
    tokenLoadPromise = (async () => {
      let lastError: unknown
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const res = await fetch(`${BASE}/auth/token`)
          // 版本已变化 — resetToken() 在此期间被调用，此次 fetch 结果已过时，静默丢弃
          if (tokenLoadVersion !== capturedVersion) {
            log.debug('Token fetch result discarded due to resetToken()')
            return
          }
          if (res.ok) {
            const data = await res.json()
            token = data.token || ''
            tokenFetchedAtRuntime = true
            log.debug('Token acquired at runtime')
            return
          } else {
            lastError = new Error(`Token fetch returned ${res.status}`)
          }
        } catch (e) {
          lastError = e
          console.warn(`[api] Failed to fetch token at runtime (attempt ${attempt}/3):`, e)
        }
        if (attempt < 3) {
          await new Promise(resolve => setTimeout(resolve, 1000 * attempt))
        }
      }
      // 版本检查：resetToken() 期间发生的最终失败也无需抛错（新 promise 会处理）
      if (tokenLoadVersion !== capturedVersion) return
      // 所有重试失败，抛出错误而非静默失败
      throw new Error(
        `获取认证 Token 失败: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
      )
    })()
  }
  const capturedPromise = tokenLoadPromise
  try {
    await capturedPromise
  } finally {
    // 仅当当前 promise 仍是本调用创建的 promise 时才清除，防止 resetToken()
    // 或并发 ensureTokenLoaded() 误清洗新创建的 promise。
    if (tokenLoadPromise === capturedPromise) {
      tokenLoadPromise = null
    }
  }
}

/** 强制清除 Token 缓存，下次请求时重新获取（用于 auth 失败后刷新） */
export function resetToken(): void {
  tokenFetchedAtRuntime = false
  token = ''
  tokenLoadVersion++  // 递增版本号，使 in-flight finally 跳过清除 tokenLoadPromise
  tokenLoadPromise = null
}

/** 普通请求超时（ms）。修复 TIMEOUT-001：此前 request 无任何超时，
 *  后端挂起（sidecar 死锁等）时 saving/loading 状态永久卡死无法恢复。 */
const REQUEST_TIMEOUT_MS = 30000
/** 长任务超时：recap/compact 走模型生成、workspace run 后端允许 60–120s、
 *  git push/pr 需要等待远端或 gh；统一 30s 会先 abort 但后端继续跑。 */
const LONG_REQUEST_TIMEOUT_MS = 130000
/** OAuth 登录要等用户在浏览器授权/输入设备码；后端扩展对话框本身 10 分钟超时，HTTP 层不能先 abort。 */
const AUTH_REQUEST_TIMEOUT_MS = 610000
/** pi 包安装/更新走 npm/git，冷缓存下可能超过 2 分钟；给与 OAuth 同级的窗口。 */
const PACKAGE_REQUEST_TIMEOUT_MS = 610000
export function timeoutForUrl(url: string): number {
  if (/\/model-auth\/login(\?|$)/.test(url)) return AUTH_REQUEST_TIMEOUT_MS
  if (/\/packages\/(install|update)(\?|$)/.test(url)) return PACKAGE_REQUEST_TIMEOUT_MS
  // 用户 shell 可能跑构建/测试；30s 会先 abort 但后端命令继续跑。
  if (/\/sessions\/[^/]+\/shell(\?|$)/.test(url)) return AUTH_REQUEST_TIMEOUT_MS
  if (/\/workspace\/run(\?|$)|\/git\/(?:push|pr)(\?|$)/.test(url)) return LONG_REQUEST_TIMEOUT_MS
  return /\/(recap|compact)(\?|$)/.test(url)
    ? LONG_REQUEST_TIMEOUT_MS
    : REQUEST_TIMEOUT_MS
}
/** 后端错误码 → 用户可读文案；未知码不直接上屏（避免 COMMAND_FAILED 这种内部字样）。 */
const ERROR_CODE_LABELS: Record<string, string> = {
  PATH_OUTSIDE_ROOT: '路径不能跳出工作区',
  PATH_INVALID: '路径不合法',
  COMMAND_FAILED: '命令执行失败，请查看诊断日志',
}

async function request<T>(
  url: string,
  options?: RequestInit,
  isExpectedError?: (status: number, body: unknown) => boolean,
  parseResponse: (response: Response) => Promise<T> = (response) => response.json(),
): Promise<T> {
  // 桌面端始终以运行时 Token 为准，避免构建期 token 过期或串台。
  if (!tokenFetchedAtRuntime) {
    await ensureTokenLoaded()
  }

  // STICKER-AUTH-001：FormData 上传（贴纸上传）不能强制 JSON Content-Type，
  // 否则浏览器不会自动生成 multipart boundary，后端解析失败。
  const isFormBody = typeof FormData !== 'undefined' && options?.body instanceof FormData
  const headers: Record<string, string> = {}
  if (!isFormBody) {
    headers['Content-Type'] = 'application/json'
  }
  if (token) {
    headers['X-Maxma-Token'] = token
  }
  // COMPAT-ABORT-001：AbortSignal.timeout 需 Chrome/Edge≥103、Safari≥16、
  // Firefox≥100——旧环境直接调用会 ReferenceError 导致所有请求崩溃。
  // 不支持时用 AbortController + setTimeout 手动实现相同语义。
  function timeoutSignal(ms: number): AbortSignal {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return AbortSignal.timeout(ms)
    }
    const controller = new AbortController()
    setTimeout(() => controller.abort(), ms)
    return controller.signal
  }
  const doFetch = () => fetch(`${BASE}${url}`, {
    headers,
    ...options,
    // 调用方自带 signal 时优先（如取消语义），否则使用统一超时
    signal: options?.signal ?? timeoutSignal(timeoutForUrl(url)),
  })

  let res = await doFetch()
  // 修复 AUTH-001：401（token 轮换/失效）→ 刷新 Token 后重试一次。
  // 与 WS 关闭码 4001 的处理对齐；此前仅 WS 路径有刷新，无 WS 连接时
  // 所有 HTTP 请求持续 401，用户只能整页重启。
  if (res.status === 401) {
    console.warn(`[api] ${url} 401，刷新 Token 后重试一次`)
    resetToken()
    await ensureTokenLoaded()
    if (token) headers['X-Maxma-Token'] = token
    else delete headers['X-Maxma-Token']
    res = await doFetch()
  }
  if (!res.ok) {
    // 修复 RATE-LIMIT-HINT-001：429（限流）给出可理解的提示，
    // 其余状态保持通用文案（detail 只进 console 不暴露内部细节）
    // UX-API-DETAIL-001：4xx 业务错误（如 409 冲突）的 detail 是后端编写
    // 的用户可读中文文案（如"当前正在使用的人格不可删除"），应直接展示；
    // 5xx 内部错误 detail 可能含路径/堆栈，只进 console。
    let userMsg = res.status === 429
      ? '操作过于频繁，请稍后再试'
      : `API 请求失败 (${res.status})`
    let parsedBody: unknown = null
    try {
      const body = await res.json()
      parsedBody = body
      if (body.detail) {
        if (!isExpectedError?.(res.status, body)) console.warn(`[api] ${url} detail:`, body.detail)
        if (res.status >= 400 && res.status < 500) {
          userMsg = typeof body.detail === 'string' ? body.detail : userMsg
        }
      }
      // Workbench 文件接口使用 {error:{code,message}}；4xx 的 message 是
      // 面向本机用户的明确原因（如“路径不能跳出工作区”），可以展示。
      const structured = body as { error?: unknown }
      if (res.status >= 400 && res.status < 500 && typeof structured.error === 'string') {
        userMsg = ERROR_CODE_LABELS[structured.error] ?? `操作失败 (${res.status})`
      }
      if (
        res.status >= 400 && res.status < 500 &&
        structured.error && typeof structured.error === 'object' &&
        typeof (structured.error as { message?: unknown }).message === 'string'
      ) {
        userMsg = (structured.error as { message: string }).message
      }
    } catch { /* ignore parse errors */ }
    // 状态码与响应体挂到错误上：调用方需要据此分支（例如分享页要分辨
    // 「这个链接要密码」和「这个链接坏了」——把它们压成同一句文案就只能等用户猜）。
    const errorBody = parsedBody as { error?: { currentRevision?: unknown } } | null
    const currentRevision = errorBody?.error?.currentRevision
    throw Object.assign(new Error(userMsg), {
      status: res.status,
      body: parsedBody,
      ...(res.status === 409 && typeof currentRevision === 'number' && Number.isSafeInteger(currentRevision) && currentRevision >= 0
        ? { currentRevision }
        : {}),
    })
  }
  return parseResponse(res)
}

/** 上传图片文件（multipart/form-data），返回服务端路径 */
async function uploadImage(file: File): Promise<{ file_id: string; filename: string; path: string }> {
  if (!tokenFetchedAtRuntime) {
    await ensureTokenLoaded()
  }
  const form = new FormData()
  form.append('file', file)
  const headers: Record<string, string> = {}
  if (token) {
    headers['X-Maxma-Token'] = token
  }
  // UX-UPLOAD-TIMEOUT-001：上传显式 60s 超时——此前无 AbortSignal/超时，
  // 后端处理挂起（如磁盘满）时前端无限等待，预览图一直显示"上传中"
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 60_000)
  let res: Response
  try {
    res = await fetch(`${BASE}/upload`, {
      method: 'POST',
      headers,
      body: form,
      signal: controller.signal,
    })
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') {
      throw new Error('图片上传超时（60s），请检查网络或文件大小后重试', { cause: e })
    }
    throw e
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) {
    // 修复 LEAK-DETAIL-001：与 request() 的策略对齐——后端 detail 只进
    // console 便于调试，不拼进用户可见错误（可能暴露内部路径/服务名）。
    const detailMsg = `图片上传失败: ${res.status}`
    try {
      const body = await res.json()
      if (body.detail) console.warn(`[api] /upload detail:`, body.detail)
    } catch { /* ignore */ }
    throw new Error(detailMsg)
  }
  return res.json()
}

export const api = {
  request,

  uploadImage,

  ...createSessionsApi(request),
  ...createMcpApi(request),
  ...createSystemApi({ request, getToken, ensureTokenLoaded, baseUrl: BASE }),
  ...createPluginsApi(request),
  ...createRulesApi(request),
  ...createPersonaApi(request),
  ...createProvidersApi(request),
  ...createModelAuthApi(request),
  ...createPackagesApi(request),
  ...createWorkspaceApi({ request, getToken, ensureTokenLoaded }),
  ...createDeckApi(request),
  ...createMaterialsApi(request),
  ...createSettingsPanelsApi({ request }),
  ...createCoworkApi({ request, getToken, ensureTokenLoaded }),
  ...createDocsApi(request),
  ...createRuntimeApi(request),
}

export { request }

// ── Jet Hub（插件管理面，PLUGIN-001 / P2）──

/**
 * 插件管理 RPC 的错误。`code` 逐字来自插件（如 `bad-request`、`jet-hub/handler-failed`、
 * `gateway/bad-request`），界面据此分流提示。
 */
export class JetHubError extends Error {
  readonly code: string
  readonly details: unknown

  constructor(code: string, message: string, details?: unknown) {
    super(message)
    this.name = 'JetHubError'
    this.code = code
    this.details = details
  }
}

/** 插件端点的响应信封（与 DSH 客户端 `connection.rpc.call` 完全同形）。 */
interface JetHubEnvelope<T> {
  type: string
  rpcId: string
  result: { ok: true; value: T } | { ok: false; error: { code?: string; message?: string; details?: unknown } }
}

function newRpcId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  } catch {
    /* 旧环境回退 */
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

/**
 * 调一次插件管理 RPC。
 *
 * ⚠️ 契约要点：插件把失败包在 `result.ok === false` 里（HTTP 仍是 200），
 * 所以**必须判 `ok`**；直接 `return result` 会把失败显示成成功 —— 这正是插件
 * 客户端 `unwrapRpcResult` 的语义，逐字保留。
 *
 * 端点是插件通过 `connection.fetch.register` 注册进来的（`POST /api/jet-hub`），
 * 由后端请求插件分派器；前端只认这一层信封，与插件的 React bundle 无关。
 */
export async function callJetHub<T = unknown>(
  method: string,
  payload: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<T> {
  const envelope = await request<JetHubEnvelope<T>>('/jet-hub', {
    method: 'POST',
    body: JSON.stringify({
      type: 'client-request',
      rpcId: newRpcId(),
      method: 'jet-hub',
      payload: { method, payload },
    }),
    ...(signal ? { signal } : {}),
  })

  const result = envelope?.result
  if (!result || typeof result !== 'object') {
    throw new JetHubError('gateway/bad-response', '插件返回了无法识别的响应')
  }
  if (result.ok === true) return result.value

  const error = (result as { error?: { code?: string; message?: string; details?: unknown } }).error
  throw new JetHubError(error?.code ?? 'jet-hub/unknown', error?.message ?? '插件调用失败', error?.details)
}
