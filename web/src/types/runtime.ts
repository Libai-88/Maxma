export type SessionRuntimeStatus =
  | 'starting'
  | 'ready'
  | 'busy'
  | 'waiting_user'
  | 'recovering'
  | 'failed'
  | 'stopped'

export interface RuntimeError {
  code: string
  message: string
  retryable: boolean
}

export interface SessionRuntimeSnapshot {
  sessionId: string
  status: SessionRuntimeStatus
  workerId: string
  cwd: string
  protocolVersion: number
  revision: number
  eventEpoch: string
  eventSeq: number
  oldestEventSeq: number
  activeRunIds: string[]
  lastHeartbeatAt: number
  lastError?: RuntimeError
}

export interface RuntimeEventEnvelope<T = unknown> {
  protocolVersion: number
  eventEpoch: string
  eventId: string
  sessionId: string
  runId?: string
  seq: number
  type: string
  emittedAt: number
  payload: T
}

/** 文档与材料在统一存储中的同步状态（deckSync 的 idle/pending/conflict 是其子集）。 */
export type SyncStatus = 'idle' | 'pending' | 'syncing' | 'conflict' | 'offline' | 'error'

export interface SessionSyncStatus {
  deck?: SyncStatus
  canvas?: SyncStatus
  materials?: SyncStatus
}

/** 与 bun-sidecar `contracts/agent-run.ts` 对齐的持久化运行记录。 */
export interface AgentRun {
  id: string
  runId?: string
  sessionId: string
  kind: string
  state: string
  status?: string
  title: string
  summary: string
  inputRef?: string | null
  outputRef?: string | null
  error?: string | null
  materialIds: string[]
  objectIds: string[]
  receipt: Record<string, unknown> | null
  createdAt: number
  updatedAt: number
  startedAt?: number | null
  finishedAt?: number | null
}

export interface RuntimeDiagnosticsMetrics {
  lastTurnMs?: number
  lastToolMs?: number
  toolResultChars?: number
  contextUsage?: number
}

/** 运行诊断抽屉/调试视图使用的只读快照结构；不进入模型 prompt 或工作台持久化状态。 */
export interface RuntimeDiagnostics {
  sessionId: string
  runtime: SessionRuntimeSnapshot
  runs: AgentRun[]
  recentEvents: Array<{
    type: string
    at: number
    ok: boolean
  }>
  sync: {
    deck?: SyncStatus
    canvas?: SyncStatus
    materials?: SyncStatus
  }
  metrics?: RuntimeDiagnosticsMetrics
}
