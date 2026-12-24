/* R16 Electron driver: real window + production preload + production RuntimeSupervisor managing real backend child and real browser bridge server. */
delete process.env.ELECTRON_RUN_AS_NODE;
delete process.env.ELECTRON_NO_ATTACH_CONSOLE;

const { app, BrowserWindow, ipcMain } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { createRuntimeSupervisor } = require("../desktop/electron/runtime-supervisor.cjs");
const { startBrowserAgentServer } = require("../desktop/electron/browser-agent-server.cjs");

const REPO = path.resolve(__dirname, "..");
const PORT = Number(process.env.DRIVE_PORT);
const BASE = `http://127.0.0.1:${PORT}`;
let SESSION_ID = process.env.DRIVE_SESSION_ID || "";
const PROVIDER_ID = process.env.DRIVE_PROVIDER || "";
const MODEL_NAME = process.env.DRIVE_MODEL || "";
const DATA_DIR = process.env.DRIVE_DATA_DIR;
const TRUSTED_DIR = process.env.DRIVE_TRUSTED_DIR;
const BUN_EXE = process.env.DRIVE_BUN_EXE;
const CTRL_URL = process.env.DRIVE_CTRL_URL;
const CTRL_KEY = process.env.DRIVE_CTRL_KEY;
const PRELOAD = path.join(__dirname, "_workbench-r16-preload.cjs");

fs.mkdirSync(path.join(DATA_DIR, "logs"), { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, "electron-r16"), { recursive: true });
app.setPath("userData", path.join(DATA_DIR, "electron-r16"));

let child = null;
let starts = 0;
let backendLogStream = null;
const exitListeners = new Set();

function pipeBackendLog(stream, label) {
  stream.on("data", (chunk) => {
    backendLogStream?.write(`[${label}] ${chunk}`);
  });
}

async function waitBackendHealthy(proc, timeoutMs = 75_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`后端子进程提前退出 code=${proc.exitCode}`);
    try {
      const res = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return true;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("后端启动等待健康超时");
}

function stopBackendChild() {
  const proc = child;
  if (!proc || proc.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    proc.once("exit", finish);
    try { proc.kill(); } catch { finish(); }
    setTimeout(() => { try { proc.kill("SIGKILL"); } catch {} finish(); }, 6000);
  });
}

let browserBridge = null;
let browserGeneration = 0;

const supervisor = createRuntimeSupervisor({
  controllers: {
    backend: {
      start: async () => {
        starts += 1;
        backendLogStream = fs.createWriteStream(path.join(DATA_DIR, "logs", "supervised-backend.log"), { flags: "a" });
        const proc = spawn(BUN_EXE, ["run", path.join(REPO, "bun-backend", "src", "server.ts")], {
          cwd: path.join(REPO, "bun-backend"),
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
          env: {
            ...process.env,
            MAXMA_DATA_DIR: DATA_DIR,
            MAXMA_AGENT_STORE_DB: path.join(DATA_DIR, "agent-store.db"),
            MAXMA_DOC_INDEX_DB: path.join(DATA_DIR, "doc-index.db"),
            MAXMA_USER_SKILLS_DIR: path.join(DATA_DIR, "skills"),
            MAXMA_BUNDLE_DIR: REPO,
            MAXMA_EXE_DIR: REPO,
            PI_CODING_AGENT_DIR: path.join(DATA_DIR, "pi"),
            MAXMA_BUN_PORT: String(PORT),
            MAXMA_API_PORT: String(PORT),
            MAXMA_BUN_HOST: "127.0.0.1",
            MAXMA_BACKEND_COMPILED: "1",
            MAXMA_PLUGIN_REGISTRY: "on",
            MAXMA_TRUSTED_PLUGINS_DIR: TRUSTED_DIR,
          },
        });
        child = proc;
        const spawnedPid = proc.pid;
        pipeBackendLog(proc.stdout, "out");
        pipeBackendLog(proc.stderr, "err");
        proc.once("exit", (code, signal) => {
          backendLogStream?.end(`[driver] child ${spawnedPid} exit code=${code} signal=${signal}\n`);
          backendLogStream = null;
          for (const cb of exitListeners) cb({ code, signal, pid: spawnedPid });
        });
        await waitBackendHealthy(proc);
        return { pid: spawnedPid };
      },
      stop: stopBackendChild,
      getPid: () => child?.pid,
      onExit: (cb) => { exitListeners.add(cb); },
    },
    browser: {
      start: async () => {
        if (browserBridge) { try { browserBridge.stop(); } catch {} }
        const server = startBrowserAgentServer({
          controller: { agentExecute: async () => ({ ok: true, echo: true }) },
          dataDir: DATA_DIR,
          logger: { info: () => {}, warn: () => {} },
        });
        await server.start();
        browserBridge = server;
        browserGeneration += 1;
        return { pid: process.pid };
      },
      stop: async () => {
        if (browserBridge) { browserBridge.stop(); browserBridge = null; }
      },
    },
  },
  followers: { sidecar: "backend", worker: "backend" },
  backoff: { baseMs: 1200, maxMs: 8000, maxRestarts: 5, stableResetMs: 60_000 },
  onChange: (health) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send("maxma:supervisor-event", health);
    }
  },
  onAlert: (alert) => {
    fs.appendFileSync(path.join(DATA_DIR, "logs", "supervisor-alert.log"), `${JSON.stringify(alert)}\n`);
  },
});

function isTrustedSender(event) {
  const url = event?.senderFrame?.url || "";
  return url === BASE || url.startsWith(`${BASE}/`);
}

supervisor.registerIpc(ipcMain, isTrustedSender);
ipcMain.handle("r16:test-kill-backend", (event) => {
  if (!isTrustedSender(event)) throw new Error("untrusted");
  const proc = child;
  if (proc && proc.exitCode === null) proc.kill("SIGKILL");
  return { killedPid: proc?.pid ?? null };
});
ipcMain.handle("r16:test-backend-info", (event) => {
  if (!isTrustedSender(event)) throw new Error("untrusted");
  return { pid: child?.pid, starts, browserGeneration };
});
ipcMain.handle("maxma:pick-path", async (event) => { if (!isTrustedSender(event)) throw new Error("untrusted"); return { path: process.env.DRIVE_WORKSPACE }; });
ipcMain.handle("maxma:reveal-path", async () => undefined);
ipcMain.handle("maxma:notify", async () => ({ shown: false }));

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

app.whenReady().then(async () => {
  await supervisor.start("backend");
  await supervisor.start("browser");

  // 种子会话、材料与演示/画布文档（全部经真实后端 REST 与文档回执）。
  const token = (await (await fetch(`${BASE}/api/auth/token`)).json()).token;
  const api = async (route, method = "GET", body) => {
    const res = await fetch(BASE + route, {
      method,
      headers: { "x-maxma-token": token, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`seed ${method} ${route} HTTP ${res.status}: ${JSON.stringify(json).slice(0, 300)}`);
    return json;
  };
  await api("/api/onboarding/state", "PUT", { completed: true, preferences: { displayName: "R16验收", language: "zh-CN", workspace: "personal" } });
  const created = await api("/api/sessions", "POST", { cwd: process.env.DRIVE_WORKSPACE });
  SESSION_ID = created.session_id;
  await api(`/api/sessions/${encodeURIComponent(SESSION_ID)}/permission-mode`, "PUT", { permission_mode: "auto" });
  const mat = await api(`/api/materials?session_id=${encodeURIComponent(SESSION_ID)}`, "POST", {
    kind: "text", title: "R16 插件边界材料", source: "https://example.com/r16-source",
    content: "插件禁用只停用扩展边界，不删除用户已有文档与材料。",
  });
  const deckPut = await api(`/api/docs/deck?session_id=${encodeURIComponent(SESSION_ID)}`, "PUT", {
    payload: { id: "r16-deck-doc", title: "R16 插件边界演示", slides: [{ id: "s1", title: "插件边界与注册表" }] },
    baseRevision: null, runId: "run-r16-deck-init",
  });
  const canvasPut = await api(`/api/docs/canvas?session_id=${encodeURIComponent(SESSION_ID)}`, "PUT", {
    payload: { id: "r16-canvas-doc", title: "R16 画布", elements: [{ id: "e1", type: "rect" }] },
    baseRevision: null, runId: "run-r16-canvas-init",
  });
  const seed = {
    sessionId: SESSION_ID,
    materialId: mat.material?.id || null,
    deckId: deckPut.receipt?.objectId || deckPut.document?.id,
    canvasId: canvasPut.receipt?.objectId || canvasPut.document?.id,
    deckRevision: deckPut.receipt?.revision,
    runIds: [deckPut.receipt?.runId, canvasPut.receipt?.runId].filter(Boolean),
  };
  fs.writeFileSync(path.join(DATA_DIR, "r16-seed.json"), JSON.stringify(seed, null, 2), "utf8");

  const win = new BrowserWindow({
    show: true,
    width: 1360,
    height: 900,
    webPreferences: {
      preload: PRELOAD,
      partition: `maxma-workbench-r16-${process.pid}`,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  win.setMenuBarVisibility(false);
  const consoleErrors = [];
  const transientErrors = [];
  win.webContents.on("console-message", (_e, level, message) => {
    const text = String(message);
    if (text.startsWith("ResizeObserver loop")) return;
    if (level < 3) return;
    if (/Failed to fetch|ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_NETWORK_CHANGED|WebSocket connection to .* failed|WebSocket is closed|Load failed|status of (403|404|409)\b/i.test(text)) {
      transientErrors.push(text.slice(0, 200));
      if (transientErrors.length > 200) transientErrors.shift();
      return;
    }
    consoleErrors.push(text.slice(0, 300));
  });
  win.webContents.on("render-process-gone", (_e, details) => {
    consoleErrors.push(`render-process-gone: ${details.reason}`);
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

  let lastSeq = 0;
  while (true) {
    const { command } = await ctrl(`/command?after=${lastSeq}`);
    if (!command) { await sleep(200); continue; }
    lastSeq = command.seq;
    try {
      let data = null;
      if (command.action === "eval") {
        data = await js(win, command.code);
      } else if (command.action === "screenshot") {
        const img = await win.webContents.capturePage();
        fs.writeFileSync(command.path, img.toPNG());
        data = { path: command.path };
      } else if (command.action === "stats") {
        data = { consoleErrors: [...consoleErrors], transientErrors: transientErrors.slice(-20) };
        if (command.reset) consoleErrors.length = 0;
      } else if (command.action === "finish") {
        data = { finished: true };
      }
      await ctrl("/result", { method: "POST", body: JSON.stringify({ seq: command.seq, ok: true, data }) });
      if (command.action === "finish") {
        setTimeout(async () => {
          await supervisor.stopAll();
          app.exit(0);
        }, 100);
        return;
      }
    } catch (error) {
      await ctrl("/result", { method: "POST", body: JSON.stringify({ seq: command.seq, ok: false, error: String(error?.message || error) }) }).catch(() => {});
    }
  }
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
