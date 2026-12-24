import { getModelSelection } from './modelSelection'
import { safeGetItem, safeSetItem } from './storage'

export const LIVE_FAST_MODEL_KEY = 'maxma_live_fast_model'
export const LIVE_DEDICATED_KEY = 'maxma_live_dedicated_session'

export interface FastModelPair {
  providerId: string
  modelName: string
}

export function getLiveFastModel(): FastModelPair | null {
  const raw = safeGetItem(LIVE_FAST_MODEL_KEY)
  return parseLiveFastModel(raw)
}

export function parseLiveFastModel(raw: string | null): FastModelPair | null {
  if (!raw || typeof raw !== 'string') return null
  try {
    const j = JSON.parse(raw) as Partial<FastModelPair> | null
    if (j && typeof j.providerId === 'string' && j.providerId.trim() && typeof j.modelName === 'string' && j.modelName.trim()) {
      return { providerId: j.providerId.trim(), modelName: j.modelName.trim() }
    }
  } catch { /* 损坏 JSON 视为未配置 */ }
  return null
}

export function setLiveFastModel(sel: FastModelPair | null): void {
  if (sel && sel.providerId && sel.modelName) safeSetItem(LIVE_FAST_MODEL_KEY, JSON.stringify({ providerId: sel.providerId, modelName: sel.modelName }))
  else safeSetItem(LIVE_FAST_MODEL_KEY, '')
}

export function isLiveDedicatedEnabled(): boolean {
  return safeGetItem(LIVE_DEDICATED_KEY) !== '0'
}

export function setLiveDedicatedEnabled(on: boolean): void {
  safeSetItem(LIVE_DEDICATED_KEY, on ? '1' : '0')
}

/** 纯函数：解析语音发送用模型选择（快模型配置优先，缺失/损坏回退当前界面选中模型）。 */
export function resolveLiveSendSelection(rawFast: string | null, current: FastModelPair): FastModelPair {
  const fast = parseLiveFastModel(rawFast)
  return fast ? fast : { providerId: current.providerId, modelName: current.modelName }
}

/** 纯函数：直接生成 chat.send(text, undefined, providerId, modelName) 参数元组，方便断言真实传参。 */
export function resolveLiveSendArgs(text: string, rawFast: string | null, current: FastModelPair): [string, undefined, string | undefined, string | undefined] {
  const sel = resolveLiveSendSelection(rawFast, current)
  return [text, undefined, sel.providerId || undefined, sel.modelName || undefined]
}

export function currentLiveSendArgs(text: string): [string, undefined, string | undefined, string | undefined] {
  return resolveLiveSendArgs(text, safeGetItem(LIVE_FAST_MODEL_KEY), getModelSelection())
}
