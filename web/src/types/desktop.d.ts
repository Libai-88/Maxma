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
  kind: 'state' | 'partial' | 'final' | 'error' | 'tts'
  state?: 'idle' | 'starting' | 'listening' | 'transcribing' | 'speaking' | 'paused' | string
  text?: string
  code?: VoiceErrorCode | string
  message?: string
  tag?: string
}

export interface MaxmaDesktopVoiceBridge {
  startDictation: (opts: { sessionKey: string; lang?: string; sampleRate?: number; pushToTalk?: boolean; injectTestWav?: boolean }) => Promise<{ ok: boolean; sessionKey?: string; message?: string; code?: string }>
  pushAudio: (sessionKey: string, pcmChunk: ArrayBuffer) => void
  stopDictation: (sessionKey: string) => Promise<{ ok: boolean }>
  cancelDictation: (sessionKey: string) => Promise<{ ok: boolean }>
  startLiveVoice?: (opts: { sessionKey: string; lang?: string; sampleRate?: number }) => Promise<{ ok: boolean; message?: string; code?: string }>
  stopLiveVoice?: (sessionKey: string) => Promise<{ ok: boolean }> | void
  setLiveBusy?: (sessionKey: string, busy: 'thinking' | 'speaking' | 'idle') => void
  speak: (text: string, opts?: { rate?: number }) => Promise<{ ok: boolean; message?: string; code?: string }>
  stopSpeaking: () => Promise<{ ok: boolean }>
  onEvent: (callback: (event: VoiceTranscribeEvent) => void) => void
  offEvent: () => void
}

export interface MaxmaDesktopBridge {
  platform?: string
  pickPath: (kind: 'file' | 'folder') => Promise<DesktopPickResult>
  revealPath: (path: string) => Promise<void>
  openPath: (path: string) => Promise<void>
  notify?: (payload: DesktopNotifyPayload) => Promise<{ shown: boolean; reason?: string }>
  openPopout?: (payload: DesktopPopoutPayload) => Promise<{ ok: boolean }>
  browser?: MaxmaBrowserBridge
  supervisor?: DesktopSupervisorBridge
  voice?: MaxmaDesktopVoiceBridge
}

declare global {
  interface Window {
    maxmaDesktop?: MaxmaDesktopBridge
  }
}

export {}
