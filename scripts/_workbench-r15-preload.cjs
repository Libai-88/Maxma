/* 加载桌面 preload 的全部能力，并在页面脚本执行前在主世界安装 WS 追踪钩子。 */
const path = require("node:path");
require(path.resolve(__dirname, "..", "desktop", "electron", "preload.cjs"));
const { webFrame } = require("electron");

const install = `(() => {
  if (window.__wsWrapped) return;
  window.__wsWrapped = true;
  window.__allWs = [];
  window.__wsSentLog = [];
  const Orig = window.WebSocket;
  const origSend = Orig.prototype.send;
  Orig.prototype.send = function(data) {
    try {
      const msg = JSON.parse(String(data));
      window.__wsSentLog.push({ type: msg && msg.type ? String(msg.type) : 'unknown', at: Date.now(), isTest: Boolean(this.__isTestSender), url: String(this.url) });
      if (window.__wsSentLog.length > 600) window.__wsSentLog.shift();
    } catch { /* non-json */ }
    return origSend.apply(this, arguments);
  };
  class TrackedWebSocket extends Orig {
    constructor(url, protocols) {
      super(url, protocols);
      window.__allWs.push(this);
    }
  }
  window.WebSocket = TrackedWebSocket;
})();`;

webFrame.executeJavaScript(install).catch(() => {});
