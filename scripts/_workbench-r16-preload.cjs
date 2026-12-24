/* 加载生产 preload 全部能力（含 maxmaDesktop.supervisor），并暴露测试专用子进程崩溃注入钩子。 */
const path = require("node:path");
require(path.resolve(__dirname, "..", "desktop", "electron", "preload.cjs"));
const { contextBridge, ipcRenderer, webFrame } = require("electron");

contextBridge.exposeInMainWorld("__r16Test", {
  killBackend: () => ipcRenderer.invoke("r16:test-kill-backend"),
  backendInfo: () => ipcRenderer.invoke("r16:test-backend-info"),
});

const install = `(() => {
  window.__r16WinLoadCount = (window.__r16WinLoadCount || 0) + 1;
  if (!window.__allWs) {
    window.__allWs = [];
    const Orig = window.WebSocket;
    class TrackedWebSocket extends Orig {
      constructor(url, protocols) {
        super(url, protocols);
        window.__allWs.push(this);
      }
    }
    window.WebSocket = TrackedWebSocket;
  }
})();`;

webFrame.executeJavaScript(install).catch(() => {});
