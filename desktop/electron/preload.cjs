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
let voiceEventListener = null;
let companionStateListener = null;

contextBridge.exposeInMainWorld("maxmaDesktop", {
  platform: process.platform,
  pickPath: (kind) => invoke("maxma:pick-path", kind),
  revealPath: (pathValue) => invoke("maxma:reveal-path", pathValue),
  openPath: (pathValue) => invoke("maxma:open-path", pathValue),
  notify: (payload) => invoke("maxma:notify", payload),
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
    onEvent: (callback) => {
      if (voiceEventListener) ipcRenderer.removeListener(VOICE_EVENT_CHANNEL, voiceEventListener);
      voiceEventListener = (_event, payload) => callback(payload);
      ipcRenderer.on(VOICE_EVENT_CHANNEL, voiceEventListener);
    },
    offEvent: () => {
      if (voiceEventListener) { ipcRenderer.removeListener(VOICE_EVENT_CHANNEL, voiceEventListener); voiceEventListener = null; }
    },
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
