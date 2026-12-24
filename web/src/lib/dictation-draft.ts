/**
 * dictation-draft.ts — 听写草稿合成纯状态机（消灭临时结果重复 append 与跨会话串字）。
 * partial 只替换 interimText；final 落定到 committedFinals 并清空 interim；
 * 用户手动改输入框时以手动文本为最新 baseText 并清空未确认片段（手动编辑优先）。
 */
export interface DictationDraftState {
  baseText: string
  committedFinals: string[]
  interimText: string
}

export type DraftAction =
  | { type: 'reset'; baseText: string }
  | { type: 'partial'; text: string; sessionKey: string }
  | { type: 'final'; text: string; sessionKey: string }
  | { type: 'manual'; text: string }

function joinFinals(finals: string[]): string {
  return finals.reduce((acc, raw) => {
    const seg = raw.trim()
    if (!acc) return seg
    const needSpace = /[A-Za-z0-9一-鿿]$/.test(acc) && /^[A-Za-z]/.test(seg)
    return `${acc}${needSpace ? ' ' : ''}${seg}`
  }, '')
}

export function composeDictationText(s: DictationDraftState): string {
  const joinedFinal = joinFinals(s.committedFinals).trim()
  const preview = s.interimText.trim()
  const tail = [joinedFinal, preview].filter(Boolean).join(joinedFinal && preview ? ' ' : '')
  if (!s.baseText) return tail
  if (!tail) return s.baseText
  return `${s.baseText.replace(/\s+$/, '')} ${tail}`
}

export function initialDictationDraft(baseText = ''): DictationDraftState {
  return { baseText, committedFinals: [], interimText: '' }
}

export function reduceDictationDraft(
  state: DictationDraftState,
  action: DraftAction,
  activeSessionKey: string,
): DictationDraftState {
  switch (action.type) {
    case 'reset':
      return initialDictationDraft(action.baseText)
    case 'manual':
      return { baseText: action.text, committedFinals: [], interimText: '' }
    case 'partial':
      if (!activeSessionKey || action.sessionKey !== activeSessionKey) return state
      return { ...state, interimText: action.text }
    case 'final': {
      if (!activeSessionKey || action.sessionKey !== activeSessionKey) return state
      const text = action.text.trim()
      if (!text) return { ...state, interimText: '' }
      const last = state.committedFinals[state.committedFinals.length - 1]
      if (last && last.trim() === text) return { ...state, interimText: '' }
      return { ...state, committedFinals: [...state.committedFinals, text], interimText: '' }
    }
  }
}
