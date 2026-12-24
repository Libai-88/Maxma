/** 实时链路性能记录类型（与 sidecar / 主进程写入的 JSONL 字段一一对应）。 */
export interface RealtimePerfEntry {
  at: number
  kind: 'llm' | 'voice' | string
  sessionId?: string
  source?: string
  outcome?: string
  promptTokens?: number | null
  cachedTokens?: number | null
  completionTokens?: number | null
  ttftMs?: number | null
  firstToolCallMs?: number | null
  toolRoundtrips?: number | null
  toolSearchCount?: number | null
  asrMs?: number | null
  vadPauseMs?: number | null
  firstTtsChunkMs?: number | null
  bargeCancelMs?: number | null
  localExecMs?: number | null
}

export interface RealtimePerfResponse {
  ok: boolean
  count: number
  items: RealtimePerfEntry[]
  latestVoice: RealtimePerfEntry | null
  latestLlm: RealtimePerfEntry | null
}
