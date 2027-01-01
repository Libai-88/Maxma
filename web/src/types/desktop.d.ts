/** Electron preload 暴露的桌面能力类型。 */

export interface DesktopPickResult {
  path?: string
  canceled?: boolean
}

export interface BrowserBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface BrowserState {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  visible: boolean
  error?: { code: number; description: string; url: string }
  tabs: BrowserTabState[]
  activeTabId: string | null
  downloads: BrowserDownload[]
  network: BrowserNetworkState
}

export interface BrowserTabState {
  id: string
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  active: boolean
  error?: { code: number; description: string; url: string }
}

export type BrowserDownloadState = 'progressing' | 'completed' | 'cancelled' | 'interrupted'

export interface BrowserDownload {
  id: string
  filename: string
  path: string
  state: BrowserDownloadState
  receivedBytes: number
  totalBytes: number
  tabId?: string
  url: string
  startedAt: number
  error?: string
}

export interface BrowserNetworkBlock {
  host: string
  url: string
  tabId?: string
  at: number
}

export interface BrowserNetworkState {
  mode: 'all' | 'allowlist'
  domains: string[]
  allowAll: boolean
  blocked: BrowserNetworkBlock[]
}

export interface BrowserNetworkPolicy {
  mode: 'all' | 'allowlist'
  domains: string[]
}

export interface BrowserCapture {
  dataUrl: string
  width: number
  height: number
}

export interface BrowserPageIdentity {
  tabId: string
  url: string
}

export type BrowserPageCapture = BrowserCapture & BrowserPageIdentity & { title: string }
export type BrowserPageSelection = BrowserPageIdentity & { title: string; text: string }

export interface BrowserPickedElement {
  selector: string
  tag: string
  text: string
  href: string
}

export interface BrowserNetworkRequest {
  id: string
  method: string
  url: string
  startedAt: number
  status: number | null
  statusText: string
  mimeType: string
  type: string
  fromCache: boolean
  fromServiceWorker: boolean
  durationMs: number | null
  size: number | null
  failed: boolean
  error: string
  blockedReason: string
}

export interface BrowserConsoleEntry {
  at: number
  level: string
  text: string
  url?: string
  line?: number
  column?: number
}

export interface BrowserPerformanceNavigation {
  domContentLoadedMs: number | null
  loadEventMs: number | null
  domInteractiveMs: number | null
  durationMs: number | null
  transferSize: number | null
  encodedBodySize: number | null
  decodedBodySize: number | null
  resourceCount: number
}

export interface BrowserPerformanceSnapshot {
  metrics: Record<string, number>
  navigation: BrowserPerformanceNavigation | null
}

export interface BrowserDialogInfo {
  type: string
  message: string
  defaultPrompt: string
  url?: string
  openedAt: number
}

export interface BrowserDialogRecord {
  at: number
  type: string
  message: string
  defaultPrompt: string
  url?: string
  action: string
}

export interface BrowserDiagnostics {
  tabId: string
  url: string
  title: string
  capturedAt: number
  network: {
    requests: BrowserNetworkRequest[]
    pending: number
    blocked: BrowserNetworkBlock[]
  }
  console: {
    logs: BrowserConsoleEntry[]
    error?: string
  }
  performance: BrowserPerformanceSnapshot
  dialog: BrowserDialogInfo | null
  recentDialogs: BrowserDialogRecord[]
}

export interface MaxmaBrowserBridge {
  show: (bounds: BrowserBounds) => Promise<BrowserState>
  hide: () => Promise<void>
  setBounds: (bounds: BrowserBounds) => Promise<void>
  getState: () => Promise<BrowserState>
  navigate: (url: string) => Promise<BrowserState>
  newTab: (url?: string) => Promise<BrowserState>
  selectTab: (tabId: string) => Promise<BrowserState>
  closeTab: (tabId: string) => Promise<BrowserState>
  back: () => Promise<void>
  forward: () => Promise<void>
  reload: () => Promise<void>
  stop: () => Promise<void>
  external: () => Promise<void>
  capture(): Promise<BrowserCapture>
  capture(expected: BrowserPageIdentity): Promise<BrowserPageCapture>
  readSelection?: (expected: BrowserPageIdentity) => Promise<BrowserPageSelection>
  pickElement: () => Promise<BrowserPickedElement | null>
  diagnostics: () => Promise<BrowserDiagnostics>
  handleDialog: (payload: { accept: boolean; promptText?: string }) => Promise<BrowserDiagnostics>
  setPolicy: (policy: BrowserNetworkPolicy) => Promise<BrowserState>
  revealDownload: (id: string) => Promise<void>
  clearData: () => Promise<BrowserState>
  onState: (callback: (state: BrowserState) => void) => void
  offState: () => void
}

export interface DesktopNotifyPayload {
  title: string
  body: string
  coworkTaskId?: string
  silent?: boolean
}

export interface DesktopPopoutPayload {
  pane: string
  sessionId: string
  title?: string
}

export interface DesktopProcessHealth {
  name: 'backend' | 'sidecar' | 'browser' | 'worker'
  pid?: number
  status: 'starting' | 'ready' | 'stopped' | 'failed' | 'restarting'
  startedAt?: number
  restartCount: number
  lastExitCode?: number
  lastError?: string
}

export interface DesktopSupervisorBridge {
  getHealth: () => Promise<{ processes: DesktopProcessHealth[] }>
  restart: (name: DesktopProcessHealth['name']) => Promise<{ ok: boolean; processes: DesktopProcessHealth[] }>
  onEvent?: (callback: (health: DesktopProcessHealth[]) => void) => void
  offEvent?: () => void
}

export type VoiceErrorCode =
  | 'mic_denied' | 'mic_not_found' | 'mic_in_use' | 'model_missing'
  | 'whisper_start_failed' | 'asr_failed' | 'asr_timeout' | 'tts_unavailable' | 'unsupported'

export interface VoiceTranscribeEvent {
  sessionKey?: string
  kind: 'state' | 'partial' | 'final' | 'error' | 'tts' | 'level'
  state?: 'idle' | 'starting' | 'listening' | 'transcribing' | 'speaking' | 'paused' | string
  /** kind === 'level' 时的归一化输入电平（0..1），只用于输入条，不参与判停。 */
  rms?: number
  text?: string
  code?: VoiceErrorCode | string
  message?: string
  tag?: string
  live?: boolean
  liveAction?: 'send' | 'stop' | 'ignore' | 'local-start' | 'local-handled'
  actionLabel?: string
  actionOk?: boolean
  confirmText?: string
  liveInterrupt?: boolean
  reason?: string
}

export interface MaxmaDesktopVoiceBridge {
  startDictation: (opts: { sessionKey: string; lang?: string; sampleRate?: number; pushToTalk?: boolean; injectTestWav?: boolean }) => Promise<{ ok: boolean; sessionKey?: string; message?: string; code?: string }>
  pushAudio: (sessionKey: string, pcmChunk: ArrayBuffer) => void
  stopDictation: (sessionKey: string) => Promise<{ ok: boolean }>
  cancelDictation: (sessionKey: string) => Promise<{ ok: boolean }>
  startLiveVoice?: (opts: { sessionKey: string; lang?: string; sampleRate?: number }) => Promise<{ ok: boolean; message?: string; code?: string }>
  openNativeCapture?: (sessionKey: string) => Promise<{ ok: boolean; message?: string; code?: string }>
  stopLiveVoice?: (sessionKey: string) => Promise<{ ok: boolean }> | void
  flushLiveVoice?: (sessionKey: string) => Promise<{ ok: boolean; code?: string; finished?: boolean; durationMs?: number }> | void
  getHotkey?: () => Promise<{ ok: boolean; combo?: string; hooksActive?: boolean; message?: string }>
  setHotkey?: (cfg: { enabled?: boolean; vk?: number; ctrl?: boolean; alt?: boolean; shift?: boolean; win?: boolean }) => Promise<{ ok: boolean; combo?: string; hooksActive?: boolean; message?: string }>
  setLiveBusy?: (sessionKey: string, busy: 'thinking' | 'speaking' | 'idle') => void
  getLiveState?: (sessionKey?: string) => Promise<{ ok: boolean; active: boolean; envEnabled?: boolean; sessionKey?: string; state?: string; paused?: boolean; ttsInHelper?: number; lastSpokenText?: string; stats?: { sentCount: number; echoIgnoredCount: number; bargeInCount: number; ttsSpokenCount: number; ttsDoneCount: number; lastBargeCancelMs: number; stopWordCount: number; localFastPathCount?: number; lastLocalExecMs?: number } | null }>
  resumeLiveVoice?: (sessionKey: string) => Promise<{ ok: boolean; message?: string }>
  injectLiveTestWav?: (sessionKey: string, wavPath: string) => Promise<{ ok: boolean; approxMs?: number; code?: string; message?: string }>
  injectLiveTestTranscript?: (sessionKey: string, text: string) => Promise<{ ok: boolean; action?: string; reason?: string; code?: string }>
  speak: (text: string, opts?: { rate?: number; live?: boolean; sessionKey?: string }) => Promise<{ ok: boolean; message?: string; code?: string; tag?: string }>
  stopSpeaking: () => Promise<{ ok: boolean }>
  onEvent: (callback: (event: VoiceTranscribeEvent) => void) => void
  offEvent: (callback?: (event: VoiceTranscribeEvent) => void) => void
  getAsrConfig?: () => Promise<AsrConfigResponse>
  downloadAsrModel?: (modelId: string) => Promise<{ ok: boolean; modelId?: string; code?: string; message?: string }>
  cancelAsrModelDownload?: (modelId: string) => Promise<{ ok: boolean }>
  setAsrEngine?: (opts: { engine: 'whisper' | 'sherpa-stream' | 'sherpa-sensevoice'; modelId?: string }) => Promise<{ ok: boolean; engine?: string; message?: string }>
  onAsrModelEvent?: (callback: (event: AsrModelEvent) => void) => void
  offAsrModelEvent?: (callback?: (event: AsrModelEvent) => void) => void
  getRealtimeApiConfig?: () => Promise<RealtimeApiConfigResponse>
  setRealtimeApiConfig?: (opts: {
    enabled: boolean
    providerKind: 'openai-realtime' | 'dashscope-omni'
    baseUrl?: string
    model?: string
    apiKey?: string
    dataBoundaryAck: boolean
  }) => Promise<{ ok: boolean; enabled?: boolean; message?: string; code?: string; restartHint?: string }>
}

export interface RealtimeApiConfigResponse {
  ok: boolean
  enabled: boolean
  envOff?: boolean
  config: {
    providerKind: 'openai-realtime' | 'dashscope-omni'
    baseUrl: string
    model: string
    enabled: boolean
    dataBoundaryAck: boolean
    hasApiKey: boolean
  }
}

export interface AsrModelStatusItem {
  id: string; kind: string; title: string; note?: string; license?: string; sourceUrl?: string; domesticSourceUrl?: string
  recommended?: boolean; totalBytes: number; installed: boolean; verifiedBytes: number; progressBytes: number; downloading?: boolean
}

export interface AsrConfigResponse {
  ok: boolean
  models: AsrModelStatusItem[]
  savedEngine: string
  savedEngineRaw?: string
  effectiveEngine: string
  activeModelId: string
  fallbackReason?: string
  envOverride?: string
  modelsRoot?: string
}

export interface AsrModelEvent {
  type: 'started' | 'progress' | 'done' | 'error'
  modelId: string
  percent?: number
  fileName?: string
  mirrorUrl?: string
  message?: string
}

export type CompanionMode = 'orb' | 'compact' | 'full'

export interface CompanionRect { x: number; y: number; width: number; height: number }

export interface CompanionState {
  mode: CompanionMode
  visible: boolean
  pinned: boolean
  alwaysOnTopEffective: boolean
  workArea: CompanionRect
  nativeBounds?: CompanionRect
  morph?: { seq: number; at?: number; fromMode?: CompanionMode; fromScreen: CompanionRect; toScreen: CompanionRect; toMode: CompanionMode } | null
  stageBounds: CompanionRect
  stagePad: number
  scaleFactor?: number
  orbAnchor: { x: number; y: number }
  compactBounds: CompanionRect
  featureEnabled: boolean
  transitionSeq?: number
  transitionId?: string
}

export interface MaxmaDesktopCompanionBridge {
  getState: () => Promise<CompanionState>
  open: (mode?: CompanionMode) => Promise<CompanionState>
  setMode: (mode: CompanionMode, opts?: { fromAnchor?: { x: number; y: number }; orbAnchor?: { x: number; y: number } }) => Promise<{ ok: boolean; state?: CompanionState } | CompanionState>
  setPinned: (pinned: boolean) => Promise<CompanionState>
  setOrbAnchor: (anchor: { x: number; y: number }) => Promise<CompanionState>
  hideToTray: () => Promise<CompanionState>
  setInteractiveRegion: (rect: CompanionRect | null) => Promise<{ ok: boolean }>
  setTransitionActive: (active: boolean) => Promise<{ ok: boolean }>
  setBackgroundColor?: (color: string) => Promise<{ ok: boolean }>
  showOrbMenu?: () => Promise<{ ok: boolean }>
  /** 长按悬浮球直达：展开小窗并通知渲染层开麦（已开着则忽略）。 */
  startLive?: () => Promise<{ ok: boolean }>
  setBackgroundColor?: (color: string) => Promise<{ ok: boolean }>
  setEnabled: (flag: boolean) => Promise<{ featureEnabled: boolean }>
  captureFrame: () => Promise<{ bgra: Uint8Array; width: number; height: number; previewUrl?: string } | null>
  broadcastSession: (sessionId: string) => Promise<{ ok: boolean }>
  onState: (callback: (state: CompanionState) => void) => void
  offState: (callback?: (state: CompanionState) => void) => void
  onSessionSync: (callback: (sessionId: string) => void) => void
  offSessionSync: (callback?: (sessionId: string) => void) => void
  onNotice: (callback: (payload: { type: string; message?: string }) => void) => void
  offNotice: (callback?: (payload: { type: string; message?: string }) => void) => void
}

export interface PortableBackupPreview {
  id: string
  version: string
  createdAt: string
  files: number
  credentials: boolean
}

export interface PortableBackupBridge {
  export(options: { includeCredentials: boolean; browserState: string }): Promise<{ path: string; files: number } | null>
  inspect(): Promise<PortableBackupPreview | null>
  discard(id: string): Promise<void>
  restore(id: string, previousBrowserState: string): Promise<void>
  restoredBrowser(): Promise<{ id: string; state: string } | null>
  acknowledgeBrowser(id: string): Promise<void>
}

export interface MaxmaDesktopBridge {
  platform?: string
  pickPath: (kind: 'file' | 'folder') => Promise<DesktopPickResult>
  revealPath: (path: string) => Promise<void>
  openPath: (path: string) => Promise<void>
  notify?: (payload: DesktopNotifyPayload) => Promise<{ shown: boolean; reason?: string }>
  onCoworkNotification?: (callback: (taskId: string) => void) => void
  offCoworkNotification?: (callback: (taskId: string) => void) => void
  backup?: PortableBackupBridge
  openPopout?: (payload: DesktopPopoutPayload) => Promise<{ ok: boolean }>
  browser?: MaxmaBrowserBridge
  supervisor?: DesktopSupervisorBridge
  voice?: MaxmaDesktopVoiceBridge
  companion?: MaxmaDesktopCompanionBridge
}

declare global {
  interface Window {
    maxmaDesktop?: MaxmaDesktopBridge
  }
}

export {}
