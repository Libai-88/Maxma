/**
 * lib/modelSelection.ts — 当前选用模型的单一写入点。
 *
 * 之前"用户选了什么模型"只存在 ChatInput 的 useState 里，回退卡想替用户
 * 换到可用渠道就必须把 setter 一层层传下去。这里改成极小的订阅模型：
 * 谁都能写（输入框、回退卡、斜杠 /model），输入框订阅后立刻跟着变。
 */
import { safeGetItem, safeSetItem } from './storage'

export const SELECTED_PROVIDER_KEY = 'maxma_selected_provider'
export const SELECTED_MODEL_KEY = 'maxma_selected_model'

export interface ModelSelection {
  providerId: string
  modelName: string
}

type Listener = (next: ModelSelection) => void

const listeners = new Set<Listener>()

/** 读当前选择；还没选过（首次进入）时返回空串，由调用方回退到默认模型。 */
export function getModelSelection(): ModelSelection {
  return {
    providerId: safeGetItem(SELECTED_PROVIDER_KEY) || '',
    modelName: safeGetItem(SELECTED_MODEL_KEY) || '',
  }
}

/** 写选择并通知订阅者；两个字段都非空才写，避免把半截状态落到 localStorage。 */
export function setModelSelection(providerId: string, modelName: string): void {
  if (!providerId || !modelName) return
  safeSetItem(SELECTED_PROVIDER_KEY, providerId)
  safeSetItem(SELECTED_MODEL_KEY, modelName)
  const next = { providerId, modelName }
  for (const fn of listeners) fn(next)
}

export function subscribeModelSelection(fn: Listener): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}