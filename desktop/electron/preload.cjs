/**
 * desktop/electron/preload.cjs — 桌面壳窄接口。
 *
 * 只暴露用户明确需要的能力；渲染层拿不到 ipcRenderer、fs、child_process，
 * 也没有任意 channel 的 invoke 入口。P0 先提供原生文件选择和在资源管理器显示。
 */

const { contextBridge, ipcRenderer } = require("electron");

function invoke(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args);
}

const VOICE_EVENT_CHANNEL = "maxma:voice-event";
const COMPANION_STATE_CHANNEL = "maxma:companion-state";
const COMPANION_SESSION_CHANNEL = "maxma:companion-session-sync";
const COMPANION_NOTICE_CHANNEL = "maxma:companion-notice";

function makeBridgeListeners(channel, transform) {
  const callbacks = new Set();
  const ipcListener = (_event, payload) => {
    const value = transform ? transform(payload) : payload;
    for (const cb of [...callbacks]) { try { cb(value); } catch { /* listener isolation */ } }
  };
  return {
    on(cb) {
      if (typeof cb !== "function") return;
      if (callbacks.size === 0) ipcRenderer.on(channel, ipcListener);
      callbacks.add(cb);
    },
    off(cb) {
      if (cb) callbacks.delete(cb); else callbacks.clear();
      if (callbacks.size === 0) ipcRenderer.removeListener(channel, ipcListener);
    },
  };
}

const voiceListeners = makeBridgeListeners(VOICE_EVENT_CHANNEL);
const asrModelListeners = makeBridgeListeners("maxma:voice-asr-model-event");
const companionStateListeners = makeBridgeListeners(COMPANION_STATE_CHANNEL);
const companionSessionListeners = makeBridgeListeners(COMPANION_SESSION_CHANNEL, (payload) => payload?.sessionId || "");
const companionNoticeListeners = makeBridgeListeners(COMPANION_NOTICE_CHANNEL);
const coworkNotificationListeners = makeBridgeListeners("maxma:cowork-notification");

contextBridge.exposeInMainWorld("maxmaDesktop", {
  platform: process.platform,
  pickPath: (kind) => invoke("maxma:pick-path", kind),
  revealPath: (pathValue) => invoke("maxma:reveal-path", pathValue),
  openPath: (pathValue) => invoke("maxma:open-path", pathValue),
  notify: (payload) => invoke("maxma:notify", payload),
  onCoworkNotification: coworkNotificationListeners.on,
  offCoworkNotification: coworkNotificationListeners.off,
  backup: {
    export: (options) => invoke("maxma:backup:export", options),
    inspect: () => invoke("maxma:backup:inspect"),
    discard: (id) => invoke("maxma:backup:discard", id),
    restore: (id, previousBrowserState) => invoke("maxma:backup:restore", { id, previousBrowserState }),
    restoredBrowser: () => invoke("maxma:backup:restored-browser"),
    acknowledgeBrowser: (id) => invoke("maxma:backup:ack-browser", id),
  },
  openPopout: (payload) => invoke("maxma:open-popout", payload),
  voice: {
    startDictation: (opts) => invoke("maxma:voice:start-dictation", opts),
    pushAudio: (sessionKey, pcmChunk) => {
      let bytes = null;
      if (pcmChunk instanceof ArrayBuffer) bytes = new Uint8Array(pcmChunk);
      else if (ArrayBuffer.isView(pcmChunk)) bytes = new Uint8Array(pcmChunk.buffer, pcmChunk.byteOffset, pcmChunk.byteLength);
      if (!bytes || bytes.byteLength > 8192) return;
      ipcRenderer.send("maxma:voice:push-audio", sessionKey, bytes);
    },
    stopDictation: (sessionKey) => invoke("maxma:voice:stop-dictation", sessionKey),
    cancelDictation: (sessionKey) => invoke("maxma:voice:cancel-dictation", sessionKey),
    speak: (text, opts) => invoke("maxma:voice:speak", text, opts),
    stopSpeaking: () => invoke("maxma:voice:stop-speaking"),
    startLiveVoice: (opts) => invoke("maxma:voice:start-live-voice", opts),
    ...(process.platform === "win32" ? {
      openNativeCapture: (sessionKey) => invoke("maxma:voice:open-native-capture", sessionKey),
    } : {}),
    stopLiveVoice: (sessionKey) => invoke("maxma:voice:stop-live-voice", sessionKey),
    flushLiveVoice: (sessionKey) => invoke("maxma:voice:flush-live", sessionKey),
    getHotkey: () => invoke("maxma:voice:get-hotkey"),
    setHotkey: (cfg) => invoke("maxma:voice:set-hotkey", cfg),
    setLiveBusy: (sessionKey, busy) => { ipcRenderer.send("maxma:voice:set-live-busy", sessionKey, busy); },
    getLiveState: (sessionKey) => invoke("maxma:voice:get-live-state", sessionKey),
    resumeLiveVoice: (sessionKey) => invoke("maxma:voice:resume-live-voice", sessionKey),
    injectLiveTestWav: (sessionKey, wavPath) => invoke("maxma:voice:inject-live-test-wav", sessionKey, wavPath),
    injectLiveTestTranscript: (sessionKey, text) => invoke("maxma:voice:inject-live-test-transcript", sessionKey, text),
    onEvent: (callback) => voiceListeners.on(callback),
    offEvent: (callback) => voiceListeners.off(callback),
    getAsrConfig: () => invoke("maxma:voice:get-asr-config"),
    downloadAsrModel: (modelId) => invoke("maxma:voice:download-asr-model", modelId),
    cancelAsrModelDownload: (modelId) => invoke("maxma:voice:cancel-asr-model-download", modelId),
    setAsrEngine: (opts) => invoke("maxma:voice:set-asr-engine", opts),
    getRealtimeApiConfig: () => invoke("maxma:voice:get-realtime-api-config"),
    setRealtimeApiConfig: (opts) => invoke("maxma:voice:set-realtime-api-config", opts),
    onAsrModelEvent: (callback) => asrModelListeners.on(callback),
    offAsrModelEvent: (callback) => asrModelListeners.off(callback),
  },
  companion: {
    getState: () => invoke("maxma:companion:get-state"),
    open: (mode) => invoke("maxma:companion:open", mode || "orb"),
    setMode: (mode, opts) => invoke("maxma:companion:set-mode", mode, opts || {}),
    setPinned: (pinned) => invoke("maxma:companion:set-pinned", Boolean(pinned)),
    setOrbAnchor: (anchor) => invoke("maxma:companion:set-orb-anchor", anchor),
    hideToTray: () => invoke("maxma:companion:hide-to-tray"),
    showOrbMenu: () => invoke("maxma:companion:show-orb-menu"),
    startLive: () => invoke("maxma:companion:start-live"),
    setInteractiveRegion: (rect) => invoke("maxma:companion:set-interactive-region", rect || null),
    setTransitionActive: (active) => invoke("maxma:companion:set-transition-active", Boolean(active)),
    setBackgroundColor: (color) => invoke("maxma:companion:set-bg-color", color),
    setEnabled: (flag) => invoke("maxma:companion:set-enabled", Boolean(flag)),
    captureFrame: () => invoke("maxma:companion:capture-frame"),
    broadcastSession: (sessionId) => invoke("maxma:companion:broadcast-session", sessionId),
    onState: (callback) => companionStateListeners.on(callback),
    offState: (callback) => companionStateListeners.off(callback),
    onSessionSync: (callback) => companionSessionListeners.on(callback),
    offSessionSync: (callback) => companionSessionListeners.off(callback),
    onNotice: (callback) => companionNoticeListeners.on(callback),
    offNotice: (callback) => companionNoticeListeners.off(callback),
  },
  supervisor: {
    getHealth: () => invoke("maxma:supervisor:get-health"),
    restart: (name, sessionId) => invoke("maxma:supervisor:restart", name, sessionId ? { sessionId } : undefined),
    onEvent: (callback) => {
      ipcRenderer.on("maxma:supervisor-event", (_event, health) => callback(health));
    },
    offEvent: () => {
      ipcRenderer.removeAllListeners("maxma:supervisor-event");
    },
  },
  browser: {
    show: (bounds) => invoke("maxma:browser:show", bounds),
    hide: () => invoke("maxma:browser:hide"),
    setBounds: (bounds) => invoke("maxma:browser:set-bounds", bounds),
    getState: () => invoke("maxma:browser:get-state"),
    navigate: (url) => invoke("maxma:browser:navigate", url),
    newTab: (url) => invoke("maxma:browser:new-tab", url),
    selectTab: (tabId) => invoke("maxma:browser:select-tab", tabId),
    closeTab: (tabId) => invoke("maxma:browser:close-tab", tabId),
    back: () => invoke("maxma:browser:back"),
    forward: () => invoke("maxma:browser:forward"),
    reload: () => invoke("maxma:browser:reload"),
    stop: () => invoke("maxma:browser:stop"),
    external: () => invoke("maxma:browser:external"),
    capture: (expected) => invoke("maxma:browser:capture", expected),
    readSelection: (expected) => invoke("maxma:browser:read-selection", expected),
    pickElement: () => invoke("maxma:browser:pick-element"),
    diagnostics: () => invoke("maxma:browser:diagnostics"),
    handleDialog: (payload) => invoke("maxma:browser:handle-dialog", payload),
    setPolicy: (policy) => invoke("maxma:browser:set-policy", policy),
    revealDownload: (id) => invoke("maxma:browser:reveal-download", id),
    clearData: () => invoke("maxma:browser:clear-data"),
    onState: (callback) => {
      ipcRenderer.on("maxma:browser-event", (_event, state) => callback(state));
    },
    offState: () => {
      ipcRenderer.removeAllListeners("maxma:browser-event");
    },
  },
});
