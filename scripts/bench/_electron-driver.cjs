/*
 * 基准 Electron 驱动：真实窗口 + 真实桌面 preload + 后端同源页面。
 * 页面内的距离测量都在渲染进程主线程上跑（executeJavaScript），
 * 由控制服务器下发的命令驱动，结果回传 run-bench.mjs。
 *
 * 命令：eval / send_prompt / pane_switch / patch_apply /
 *       stream_arm / stream_begin / stream_wait / stream_collect / stats / finish
 */
delete process.env.ELECTRON_RUN_AS_NODE;
delete process.env.ELECTRON_NO_ATTACH_CONSOLE;

const { app, BrowserWindow, ipcMain } = require("electron");
const path = require("node:path");

const BASE = String(process.env.DRIVE_BASE || "").replace(/\/$/, "");
const SESSION_ID = process.env.DRIVE_SESSION_ID || "";
const PROVIDER_ID = process.env.DRIVE_PROVIDER || "";
const MODEL_NAME = process.env.DRIVE_MODEL || "";
const DATA_DIR = String(process.env.DRIVE_DATA_DIR || "");
const CTRL_URL = String(process.env.DRIVE_CTRL_URL || "");
const CTRL_KEY = String(process.env.DRIVE_CTRL_KEY || "");
const PRELOAD = path.join(__dirname, "_electron-preload.cjs");

app.setPath("userData", path.join(DATA_DIR, "electron-bench"));

ipcMain.handle("maxma:pick-path", async () => null);
ipcMain.handle("maxma:reveal-path", async () => undefined);
ipcMain.handle("maxma:notify", async () => undefined);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const js = (win, code) => win.webContents.executeJavaScript(code, true);
const page = (win, fn, arg) => js(win, `(${fn.toString()})(${JSON.stringify(arg === undefined ? null : arg)})`);

async function ctrl(pathname, init) {
  const response = await fetch(CTRL_URL + pathname, {
    ...init,
    headers: { "content-type": "application/json", "x-drive-key": CTRL_KEY, ...(init?.headers || {}) },
  });
  if (!response.ok) throw new Error(`control HTTP ${response.status}`);
  return response.json();
}

/** 走真实输入框与发送按钮，不绕任何测试后门。 */
async function sendPrompt(win, text) {
  const readyDeadline = Date.now() + 60_000;
  while (Date.now() < readyDeadline) {
    const ready = await js(win, `Boolean(document.querySelector('[data-slot="composer"] textarea'))`).catch(() => false);
    if (ready) break;
    await sleep(300);
  }
  await js(win, `(() => {
    const ta = document.querySelector('[data-slot="composer"] textarea');
    ta.focus();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(text)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  const sendDeadline = Date.now() + 60_000;
  while (Date.now() < sendDeadline) {
    const state = await js(win, `(() => {
      const btn = document.querySelector('[data-slot="composer"] button[aria-label="发送消息"], [data-slot="composer"] button[aria-label="Send"]');
      const stop = document.querySelector('[data-slot="composer"] button[aria-label="停止生成"], [data-slot="composer"] button[aria-label="停止命令"]');
      return { hasBtn: !!btn, disabled: btn ? btn.disabled : null, streaming: !!stop };
    })()`);
    if (state.hasBtn && !state.disabled && !state.streaming) {
      return js(win, `(() => {
        const btn = document.querySelector('[data-slot="composer"] button[aria-label="发送消息"], [data-slot="composer"] button[aria-label="Send"]');
        btn.click();
        return { clicked: true, at: Date.now() };
      })()`);
    }
    await sleep(250);
  }
  throw new Error("composer send button stayed disabled");
}

/** 已加载 Pane 之间的本地切换：点击面板按钮 → 活动 chip 与面板可见。 */
function paneSwitchInPage(rounds) {
  return (async () => {
    const tabs = ["deck", "tasks", "materials", "reasoning"];
    const times = [];
    for (let i = 0; i < rounds; i += 1) {
      const next = tabs[i % tabs.length];
      const btn = document.querySelector(`button[data-pane-chip="${next}"]`);
      if (!btn) return { error: `缺少面板按钮 ${next}` };
      const startedAt = performance.now();
      btn.click();
      while (true) {
        const activeChip = document.querySelector('[data-workbench-pane-switcher="true"]')?.getAttribute("data-pane-chip");
        const shell = document.querySelector(`[data-workbench-pane="${next}"]`);
        if (activeChip === next && shell && getComputedStyle(shell).display !== "none") break;
        await new Promise((resolve) => setTimeout(resolve, 2));
        if (performance.now() - startedAt > 3000) return { error: `切换超时 ${next}` };
      }
      times.push(Number((performance.now() - startedAt).toFixed(2)));
    }
    return { times };
  })();
}

/** 从第二条 WS 连发 deck_project_patch，量「发送 → 面板 revision 更新」的耗时。 */
function patchApplyInPage(args) {
  return (async () => {
    const { sid, count } = args;
    const authToken = (await (await fetch("/api/auth/token")).json()).token;
    const ws = new WebSocket(location.origin.replace(/^http/, "ws") + "/ws/chat/" + encodeURIComponent(sid), [authToken]);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("patch 发送 WS 打开超时")), 15_000);
      ws.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("patch 发送 WS 失败")); }, { once: true });
    });
    const readRevision = () => Number(document.querySelector('[data-deck-pane="true"]')?.getAttribute("data-deck-revision"));
    const wsFrames = [];
    ws.addEventListener("message", (event) => {
      try {
        const frame = JSON.parse(String(event.data));
        if (frame.type === "deck_sync_conflict" || frame.type === "error") wsFrames.push(frame);
      } catch { /* 非 JSON 帧忽略 */ }
    });
    const getDoc = async () => {
      const res = await fetch("/api/docs/deck?session_id=" + encodeURIComponent(sid), { headers: { "x-maxma-token": authToken } });
      return (await res.json()).document;
    };
    const times = [];
    for (let i = 0; i < count; i += 1) {
      const doc = await getDoc();
      const target = doc.revision + 1;
      const next = JSON.parse(JSON.stringify(doc.payload));
      next.revision = target;
      next.updatedAt = Math.max(Date.now(), doc.updatedAt + 10);
      const startedAt = performance.now();
      ws.send(JSON.stringify({
        type: "deck_project_patch",
        payload: { request_id: crypto.randomUUID().replace(/-/g, ""), deck: next, revision: target, base_updated_at: doc.updatedAt },
      }));
      while (readRevision() !== target) {
        await new Promise((resolve) => setTimeout(resolve, 2));
        if (performance.now() - startedAt > 5000) {
          ws.close();
          const frames = wsFrames.length ? ` 服务端帧：${JSON.stringify(wsFrames).slice(0, 300)}` : "";
          return { error: `patch 应用超时 target=${target} current=${readRevision()}${frames}` };
        }
      }
      times.push(Number((performance.now() - startedAt).toFixed(2)));
    }
    ws.close(1000);
    return { times };
  })();
}

/** 装 PerformanceObserver(longtask) + rAF 帧间隔采样器（只在流式窗口内累计）。 */
function streamArmInPage() {
  window.__benchLongTasks = [];
  window.__benchFrameGaps = [];
  window.__benchStreaming = false;
  window.__benchRafActive = true;
  try {
    window.__benchObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.duration > 50) window.__benchLongTasks.push(Math.round(entry.duration));
      }
    });
    window.__benchObserver.observe({ type: "longtask", buffered: false });
  } catch { /* 不支持 longtask 的环境：数量记 0 */ }
  let last = performance.now();
  const tick = (now) => {
    if (!window.__benchRafActive) return;
    if (window.__benchStreaming) window.__benchFrameGaps.push(Number((now - last).toFixed(2)));
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return true;
}

function streamBeginInPage() {
  window.__benchStreaming = true;
  window.__benchWindowStart = performance.now();
  return true;
}

/** 等到「已经看到流式/运行中状态，且已回到空闲」为止。 */
async function streamWaitInPage(timeoutMs) {
  const readState = () => ({
    stop: Boolean(document.querySelector('[data-slot="composer"] button[aria-label="停止生成"], [data-slot="composer"] button[aria-label="停止命令"]')),
    status: document.querySelector("[data-runtime-status]")?.getAttribute("data-runtime-status") || "",
  });
  const startedAt = performance.now();
  let sawStreaming = false;
  while (performance.now() - startedAt < timeoutMs) {
    const state = readState();
    if (state.stop || state.status === "运行中") sawStreaming = true;
    if (sawStreaming && !state.stop) break;
    if (!sawStreaming && performance.now() - startedAt > 30_000) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  await new Promise((resolve) => setTimeout(resolve, 400));
  return { sawStreaming, windowMs: Math.round(performance.now() - (window.__benchWindowStart || startedAt)) };
}

function streamCollectInPage() {
  window.__benchStreaming = false;
  window.__benchRafActive = false;
  try { window.__benchObserver?.disconnect(); } catch { /* 已断开 */ }
  return { longTasks: window.__benchLongTasks || [], frameGaps: window.__benchFrameGaps || [] };
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: true,
    width: 1360,
    height: 900,
    webPreferences: {
      preload: PRELOAD,
      partition: `maxma-bench-${process.pid}`,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  win.setMenuBarVisibility(false);
  const consoleErrors = [];
  win.webContents.on("console-message", (_event, level, message) => {
    const text = String(message);
    if (text.startsWith("ResizeObserver loop")) return;
    if (level >= 3) consoleErrors.push(text.slice(0, 300));
  });

  await win.loadURL(BASE + "/");
  await js(win, `(() => {
    localStorage.setItem('maxma_session_id', ${JSON.stringify(SESSION_ID)});
    localStorage.setItem('maxma_selected_provider', ${JSON.stringify(PROVIDER_ID)});
    localStorage.setItem('maxma_selected_model', ${JSON.stringify(MODEL_NAME)});
    return true;
  })()`);
  win.webContents.reload();
  await sleep(4000);

  const handlers = {
    eval: async (command) => js(win, command.code),
    send_prompt: (command) => sendPrompt(win, command.text),
    pane_switch: (command) => page(win, paneSwitchInPage, command.rounds),
    patch_apply: (command) => page(win, patchApplyInPage, { sid: command.sid, count: command.count }),
    stream_arm: () => page(win, streamArmInPage),
    stream_begin: () => page(win, streamBeginInPage),
    stream_wait: (command) => page(win, streamWaitInPage, command.timeoutMs),
    stream_collect: () => page(win, streamCollectInPage),
    stats: (command) => {
      const snapshot = { consoleErrors: [...consoleErrors] };
      if (command.reset) consoleErrors.length = 0;
      return snapshot;
    },
  };

  let lastSeq = 0;
  while (true) {
    const { command } = await ctrl(`/command?after=${lastSeq}`);
    if (!command) {
      await sleep(150);
      continue;
    }
    lastSeq = command.seq;
    try {
      const handler = handlers[command.action];
      const data = handler ? await handler(command) : null;
      await ctrl("/result", { method: "POST", body: JSON.stringify({ seq: command.seq, ok: true, data }) });
      if (command.action === "finish") {
        setTimeout(() => app.exit(0), 150);
        return;
      }
    } catch (error) {
      await ctrl("/result", {
        method: "POST",
        body: JSON.stringify({ seq: command.seq, ok: false, error: String(error?.message || error) }),
      }).catch(() => {});
      if (command.action === "finish") {
        app.exit(1);
        return;
      }
    }
  }
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
