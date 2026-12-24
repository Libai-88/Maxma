/* R15 Electron test driver: real window + desktop preload + main-world WS hook (no CDP). */
delete process.env.ELECTRON_RUN_AS_NODE;
delete process.env.ELECTRON_NO_ATTACH_CONSOLE;

const { app, BrowserWindow, ipcMain } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const BASE = String(process.env.DRIVE_BASE).replace(/\/$/, "");
const SESSION_ID = process.env.DRIVE_SESSION_ID;
const PROVIDER_ID = process.env.DRIVE_PROVIDER || "";
const MODEL_NAME = process.env.DRIVE_MODEL || "";
const DATA_DIR = process.env.DRIVE_DATA_DIR;
const CTRL_URL = process.env.DRIVE_CTRL_URL;
const CTRL_KEY = process.env.DRIVE_CTRL_KEY;
const PRELOAD = path.join(__dirname, "_workbench-r15-preload.cjs");

fs.mkdirSync(path.join(DATA_DIR, "electron-r15"), { recursive: true });
app.setPath("userData", path.join(DATA_DIR, "electron-r15"));

ipcMain.handle("maxma:pick-path", async () => null);
ipcMain.handle("maxma:reveal-path", async () => undefined);
ipcMain.handle("maxma:notify", async () => undefined);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const js = (win, code) => win.webContents.executeJavaScript(code, true);

async function ctrl(pathname, init) {
  const response = await fetch(CTRL_URL + pathname, {
    ...init,
    headers: { "content-type": "application/json", "x-drive-key": CTRL_KEY, ...(init?.headers || {}) },
  });
  if (!response.ok) throw new Error(`control HTTP ${response.status}`);
  return response.json();
}

async function sendPrompt(win, text) {
  const readyDeadline = Date.now() + 60_000;
  while (Date.now() < readyDeadline) {
    const ok = await js(win, `Boolean(document.querySelector('[data-slot="composer"] textarea'))`).catch(() => false);
    if (ok) break;
    await sleep(400);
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
    const st = await js(win, `(() => {
      const btn = document.querySelector('[data-slot="composer"] button[aria-label="发送消息"], [data-slot="composer"] button[aria-label="Send"]');
      const stop = document.querySelector('[data-slot="composer"] button[aria-label="停止生成"], [data-slot="composer"] button[aria-label="停止命令"]');
      return { hasBtn: !!btn, disabled: btn ? btn.disabled : null, streaming: !!stop };
    })()`);
    if (st.hasBtn && !st.disabled && !st.streaming) {
      return js(win, `(() => {
        const btn = document.querySelector('[data-slot="composer"] button[aria-label="发送消息"], [data-slot="composer"] button[aria-label="Send"]');
        btn.click();
        return { clicked: true, at: Date.now() };
      })()`);
    }
    await sleep(400);
  }
  throw new Error("composer send button stayed disabled");
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: true,
    width: 1360,
    height: 900,
    webPreferences: {
      preload: PRELOAD,
      partition: `maxma-workbench-r15-${process.pid}`,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  win.setMenuBarVisibility(false);
  const consoleErrors = [];
  win.webContents.on("console-message", (_e, level, message) => {
    const text = String(message);
    if (text.startsWith("ResizeObserver loop")) return;
    if (level >= 3) consoleErrors.push(text.slice(0, 300));
  });

  await win.loadURL(BASE + "/");
  await js(win, `(() => {
    localStorage.setItem('maxma_session_id', ${JSON.stringify(SESSION_ID)});
    ${PROVIDER_ID ? `localStorage.setItem('maxma_selected_provider', ${JSON.stringify(PROVIDER_ID)});` : ""}
    ${MODEL_NAME ? `localStorage.setItem('maxma_selected_model', ${JSON.stringify(MODEL_NAME)});` : ""}
    return true;
  })()`);
  win.webContents.reload();
  await sleep(4500);

  const clicker = setInterval(() => {
    js(win, `(() => {
      const visible = (n) => Boolean(n && n.getClientRects().length > 0);
      const cards = [...document.querySelectorAll('[data-slot="ask-card"], [data-slot="approval-dock"]')].filter((n) => visible(n) && n.getAttribute('aria-busy') !== 'true');
      for (const card of cards) {
        if (card.getAttribute('data-slot') === 'approval-dock') {
          const btn = [...card.querySelectorAll('button')].find((b) => !b.disabled && b.textContent.trim() === '批准');
          if (btn) btn.click();
          continue;
        }
        const buttons = [...card.querySelectorAll('.pending-dock-option-button')].filter((b) => !b.disabled);
        if (!buttons.length) continue;
        const preferred = buttons.find((b) => /按大纲开始制作|按方案开始制作/.test(b.textContent)) || buttons[0];
        preferred.click();
      }
      return true;
    })()`).catch(() => {});
  }, 1200);

  let lastSeq = 0;
  while (true) {
    const { command } = await ctrl(`/command?after=${lastSeq}`);
    if (!command) { await sleep(200); continue; }
    lastSeq = command.seq;
    try {
      let data = null;
      if (command.action === "eval") {
        data = await js(win, command.code);
      } else if (command.action === "send_prompt") {
        data = await sendPrompt(win, command.text);
      } else if (command.action === "reload") {
        win.webContents.reload();
        await sleep(4500);
        data = { reloaded: true };
      } else if (command.action === "stats") {
        data = { consoleErrors: [...consoleErrors] };
        if (command.reset) consoleErrors.length = 0;
      }
      await ctrl("/result", { method: "POST", body: JSON.stringify({ seq: command.seq, ok: true, data }) });
      if (command.action === "finish") {
        clearInterval(clicker);
        setTimeout(() => app.exit(0), 200);
        return;
      }
    } catch (error) {
      await ctrl("/result", { method: "POST", body: JSON.stringify({ seq: command.seq, ok: false, error: String(error?.message || error) }) }).catch(() => {});
      if (command.action === "finish") { app.exit(1); return; }
    }
  }
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
