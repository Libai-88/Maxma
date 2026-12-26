const { app, BrowserWindow, dialog, ipcMain, Notification, powerMonitor, screen, shell } = require("electron");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { createBrowserController } = require("./browser-view.cjs");
const { startBrowserAgentServer } = require("./browser-agent-server.cjs");
const { assertOpenableHtml } = require("./path-actions.cjs");
const { ensureMagpieReady } = require("./magpie-boot.cjs");
const { createRuntimeSupervisor, SUPERVISOR_IPC_CHANNELS } = require("./runtime-supervisor.cjs");
const { createWorkerPoolClient } = require("./worker-supervisor-client.cjs");
const { createWindowResizeSync } = require("./window-sync.cjs");
const { createVoiceService } = require("./voice-service.cjs");
const { registerPortableBackup } = require("./portable-backup-ipc.cjs");
const { createCompanionDesktop } = require("./companion-desktop.cjs");
const { createDesktopControl } = require("./desktop-control.cjs"), { startDesktopAgentServer } = require("./desktop-agent-server.cjs"), { resolveOpenApp } = require("./desktop-policy.cjs");

const isWindows = process.platform === "win32";
const executableDir = app.isPackaged
  ? path.dirname(app.getPath("exe"))
  : path.resolve(__dirname, "..", "..");
const dataDir = process.env.MAXMA_DATA_DIR
  ? path.resolve(process.env.MAXMA_DATA_DIR)
  : app.isPackaged
    ? path.join(executableDir, "data")
    : path.resolve(__dirname, "..", "..", "dist", "electron-dev");
const bundleDir = app.isPackaged
  ? path.join(process.resourcesPath, "maxma")
  : process.env.MAXMA_BUNDLE_DIR || path.resolve(__dirname, "..", "..", "dist", "electron-runtime");
const backendExe = path.join(bundleDir, "bun.exe");
const backendScript = path.join(bundleDir, "server.js");
const backendLogDir = path.join(dataDir, "logs");
const piAgentDir = path.join(dataDir, "pi");
const downloadsDir = path.join(dataDir, "downloads");
const uploadsDir = path.join(dataDir, "uploads");
const runtimeDirs = [dataDir, ...["electron", "session", "cache", "temp"].map((d) => path.join(dataDir, d)), piAgentDir, backendLogDir, downloadsDir, uploadsDir];
for (const directory of runtimeDirs) fs.mkdirSync(directory, { recursive: true });

// Keep Electron/Chromium profile files and temporary files beside the portable app.
process.env.TEMP = path.join(dataDir, "temp");
process.env.TMP = process.env.TEMP;
app.setPath("userData", path.join(dataDir, "electron"));
app.setPath("sessionData", path.join(dataDir, "session"));
app.setPath("cache", path.join(dataDir, "cache"));
app.setPath("temp", path.join(dataDir, "temp"));
app.setAppLogsPath(backendLogDir);
app.setName("MaxmaHere");

let backend = null;
let backendLog = null;
let mainWindow = null;
const popoutWindows = new Set();
const popoutByKey = new Map();
const desktopNotifications = new Set();
const windowResizeSync = createWindowResizeSync({ screen });
const POPOUT_PANES = new Set(["files", "changes", "commands", "reasoning", "tasks", "deck"]);
let backendPort = null;
let backendSpawnError = null;
let wakeBackendWait = null;
let appOrigin = null;
let browserController = null;
let browserAgentServer = null;
let runtimeSupervisor = null;
let voiceService = null, companionDesktop = null, desktopAgentRuntime = null;
const backendExitListeners = new Set();
let isQuitting = false;
const backendBootNonce = crypto.randomBytes(32).toString("hex");

const lockAcquired = app.requestSingleInstanceLock();
if (!lockAcquired) app.quit();

function writeBackendLog(chunk, streamName) {
  if (!backendLog) return;
  const prefix = streamName === "stderr" ? "[stderr] " : "";
  backendLog.write(prefix + String(chunk));
}

function getConfiguredPort() {
  const raw = process.env.MAXMA_API_PORT;
  if (raw === undefined || String(raw).trim() === "") return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    console.warn(`MAXMA_API_PORT is not a valid port (1-65535): ${raw}; falling back to an ephemeral port.`);
    return null;
  }
  return value;
}

function getAvailablePort(preferred = 0) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(preferred, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("无法分配本地服务端口")));
        return;
      }
      const port = address.port;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

async function getProfilePort() {
  const marker = path.join(dataDir, "electron", "backend-port");
  let preferred = 0;
  try { preferred = Number(fs.readFileSync(marker, "utf8")); } catch { /* first launch */ }
  const valid = Number.isInteger(preferred) && preferred >= 1024 && preferred <= 65535 ? preferred : 0;
  const port = await getAvailablePort(valid).catch(() => getAvailablePort());
  try { fs.writeFileSync(marker, String(port)); } catch { /* a free port remains usable */ }
  return port;
}

function checkHealth(port, expectedNonce) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    const request = http.get(
      { hostname: "127.0.0.1", port, path: "/api/health", timeout: 1000 },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          finish(false);
          return;
        }
        let text = "";
        const limit = 64 * 1024;
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          if (text.length < limit) text += String(chunk).slice(0, limit - text.length);
        });
        response.on("end", () => {
          try {
            const health = JSON.parse(text);
            finish(
              health?.status === "ok" &&
              typeof health?.version === "string" &&
              typeof expectedNonce === "string" &&
              expectedNonce.length > 0 &&
              health?.desktop_nonce === expectedNonce,
            );
          } catch {
            finish(false);
          }
        });
        response.on("error", () => finish(false));
      },
    );
    request.once("timeout", () => {
      request.destroy();
      finish(false);
    });
    request.once("error", () => finish(false));
  });
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function resolveRealDirectory(value) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0") || !path.isAbsolute(value)) return null;
  try {
    const real = fs.realpathSync.native(path.resolve(value));
    return fs.statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

function getAuthorizedLocalRoots() {
  const candidates = [];
  const workspaces = readJsonFile(path.join(dataDir, "api", "data", "workspaces.json"));
  if (Array.isArray(workspaces?.roots)) {
    for (const root of workspaces.roots) {
      if (root?.realpath) candidates.push(root.realpath);
      if (root?.path) candidates.push(root.path);
    }
  }
  const allowlist = readJsonFile(path.join(dataDir, "api", "data", "path-allowlist.json"));
  if (Array.isArray(allowlist?.entries)) {
    for (const entry of allowlist.entries) {
      if (entry?.realpath) candidates.push(entry.realpath);
      if (entry?.path) candidates.push(entry.path);
    }
  }
  candidates.push(downloadsDir, uploadsDir);
  const seen = new Set();
  const roots = [];
  for (const candidate of candidates) {
    const real = resolveRealDirectory(candidate);
    if (!real) continue;
    const key = process.platform === "win32" ? real.toLowerCase() : real;
    if (seen.has(key)) continue;
    seen.add(key);
    roots.push(real);
  }
  return roots;
}

function isPathWithinRoot(candidate, root) {
  const relative = path.relative(root, candidate);
  if (!relative) return true;
  if (path.isAbsolute(relative)) return false;
  return relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

/**
 * 引擎配置目录落点校验（只认"明确 false"）。
 *
 * 上面 startBackend() 注入的 `PI_CODING_AGENT_DIR` 是 pi **自己拼出来的**变量名
 * （config.js: `${APP_NAME.toUpperCase()}_CODING_AGENT_DIR`）。上游改命名后这里会
 * 静默失效，便携包把会话/设置/凭据写进用户主目录，且不报错——正是本次审计发现的
 * S1 项。后端在 /api/health 里如实报 `engine.agent_dir_inside_expected`（经
 * `getAgentDir()` 验结果，不比字符串），这里在**桌面形态**把它喊出来：
 * 桌面壳必定设置了该变量，读到 false 就是真出问题；读不到（网络异常）则不打扰，
 * 因为那属于"未知"，不是"失败"。
 */
function checkEngineAgentDir(port) {
  return new Promise((resolve) => {
    const request = http.get(
      { hostname: "127.0.0.1", port, path: "/api/health", timeout: 2000 },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => { text += chunk; });
        response.on("end", () => {
          try {
            const health = JSON.parse(text);
            const engine = health?.engine;
            if (engine && engine.agent_dir_inside_expected === false) {
              const detail =
                `引擎配置目录未落在 Maxma 数据目录内：\n  ${engine.agent_dir}\n` +
                `期望位于：\n  ${engine.expected_root}\n\n` +
                "这通常意味着 PI_CODING_AGENT_DIR 注入失效（引擎侧改了变量命名）。" +
                "会话、设置与凭据将被写入用户主目录，不会随便携包携带。";
              dialog.showErrorBox("MaxmaHere 数据目录异常", detail);
            }
          } catch {
            /* 解析失败按"未知"处理，不阻塞启动 */
          }
          resolve();
        });
      },
    );
    request.once("timeout", () => { request.destroy(); resolve(); });
    request.once("error", () => resolve());
  });
}

async function waitForBackend(port, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (backendSpawnError) {
      throw new Error(`Maxma 后端启动失败：${backendSpawnError.message}，请查看 data/logs/desktop-backend.log`);
    }
    if (!backend || backend.exitCode !== null) {
      throw new Error("Maxma 后端提前退出，请查看 data/logs/desktop-backend.log");
    }
    if (await checkHealth(port, backendBootNonce)) return;
    await new Promise((resolve) => {
      let timer;
      const done = () => {
        clearTimeout(timer);
        if (wakeBackendWait === done) wakeBackendWait = null;
        resolve();
      };
      timer = setTimeout(done, 350);
      wakeBackendWait = done;
    });
  }
  throw new Error("Maxma 后端启动超时，请查看 data/logs/desktop-backend.log");
}

async function startBackend() {
  if (!fs.existsSync(backendExe) || !fs.existsSync(backendScript)) {
    throw new Error("桌面包缺少 Bun 后端运行文件");
  }

  // 用户显式设了 MAXMA_API_PORT 就照用：以前这里总随机取端口，再把它注入回
  // MAXMA_API_PORT，把用户值静默覆盖掉。只有未设置/非法值才回退到随机空闲口。
  // 重启时复用同一端口：窗口 origin 已固定为该端口，换端口会让已打开的窗口失联。
  const configuredPort = getConfiguredPort();
  if (backendPort === null) backendPort = configuredPort ?? (await getProfilePort());
  backendSpawnError = null;
  backendLog = fs.createWriteStream(path.join(backendLogDir, "desktop-backend.log"), { flags: "a" });
  backend = spawn(backendExe, ["run", backendScript], {
    cwd: bundleDir,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      MAXMA_BUNDLE_DIR: bundleDir,
      MAXMA_EXE_DIR: bundleDir,
      MAXMA_DATA_DIR: dataDir,
      // configuredPort 命中时 backendPort 就是用户值，注入回去并非覆盖。
      MAXMA_BUN_PORT: String(backendPort),
      MAXMA_API_PORT: String(backendPort),
      MAXMA_BUN_HOST: process.env.MAXMA_BUN_HOST || "127.0.0.1",
      MAXMA_ENV: "production",
      PI_CODING_AGENT_DIR: piAgentDir,
      MAXMA_DESKTOP_BOOT_NONCE: backendBootNonce,
      // 告诉后端 /api/restart：退出后由父进程 Supervisor 重新拉起，避免双后端抢端口。
      MAXMA_BACKEND_COMPILED: "1",
    },
  });
  backend.stdout.on("data", (chunk) => writeBackendLog(chunk, "stdout"));
  backend.stderr.on("data", (chunk) => writeBackendLog(chunk, "stderr"));
  backend.once("error", (error) => {
    backendSpawnError = error instanceof Error ? error : new Error(String(error));
    writeBackendLog(`${error.stack || error}\n`, "stderr");
    wakeBackendWait?.();
  });
  const spawnedPid = backend.pid;
  backend.once("exit", (code, signal) => {
    writeBackendLog(`后端退出 code=${code} signal=${signal}\n`, "stderr");
    for (const listener of backendExitListeners) listener({ code, signal, pid: spawnedPid });
  });

  await waitForBackend(backendPort);
  // 探活成功后立刻核对引擎数据目录落点（桌面形态一定注入了该变量，
  // 读到 false 就是注入失效——见 checkEngineAgentDir 的注释）。
  await checkEngineAgentDir(backendPort);
}

function stopBackendProcess() {
  const proc = backend;
  if (!proc || proc.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      try { proc.kill("SIGKILL"); } catch { /* 已退出 */ }
      finish();
    }, 8000);
    timer.unref?.();
    proc.once("exit", finish);
    try { proc.kill(); } catch { finish(); }
  });
}

function createDesktopSupervisor() {
  const workerProcessMode = (process.env.MAXMA_SESSION_WORKER_MODE || "inprocess").toLowerCase() === "process";
  let supervisor = null;
  let workerClient = null;
  if (workerProcessMode) {
    workerClient = createWorkerPoolClient({
      portOf: () => backendPort || getConfiguredPort() || 8000,
      log: (line) => writeBackendLog(line, "stderr"),
      onRefresh: () => { try { supervisor?.refreshHealth(); } catch { /* ignore */ } },
    });
    const timer = setInterval(() => { void workerClient.poll(); }, 3000);
    if (typeof timer.unref === "function") timer.unref();
  }
  supervisor = createRuntimeSupervisor({
    controllers: {
      backend: {
        start: async () => {
          await startBackend();
          return { pid: backend?.pid };
        },
        stop: stopBackendProcess,
        getPid: () => backend?.pid,
        onExit: (listener) => { backendExitListeners.add(listener); },
      },
      browser: {
        start: async () => {
          if (!browserController) throw new Error("浏览器控制器尚未初始化");
          if (browserAgentServer) try { browserAgentServer.stop(); } catch { /* 忽略 */ }
          const server = startBrowserAgentServer({ controller: browserController, dataDir, logger: console });
          browserAgentServer = server;
          await server.start();
          return { pid: process.pid };
        },
        stop: async () => {
          if (browserAgentServer) { browserAgentServer.stop(); browserAgentServer = null; }
        },
      },
      ...(workerClient ? { worker: workerClient.controller } : {}),
    },
    // process 模式下 worker 有独立进程池控制器与真实 pid 明细，不再跟随 backend；inprocess 保持原镜像回滚路径。
    followers: workerProcessMode ? { sidecar: "backend" } : { sidecar: "backend", worker: "backend" },
    ...(workerClient ? { workerSnapshotOverride: () => workerClient.snapshotHealth() } : {}),
    backoff: {
      baseMs: Number(process.env.MAXMA_SUPERVISOR_BACKOFF_BASE_MS) > 0 ? Number(process.env.MAXMA_SUPERVISOR_BACKOFF_BASE_MS) : 1500,
      maxMs: 30000,
      maxRestarts: Number(process.env.MAXMA_SUPERVISOR_MAX_RESTARTS) > 0 ? Number(process.env.MAXMA_SUPERVISOR_MAX_RESTARTS) : 5,
      stableResetMs: 60000,
    },
    onChange: (health) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send(SUPERVISOR_IPC_CHANNELS.event, health);
      }
    },
    onAlert: ({ name, message }) => {
      writeBackendLog(`[supervisor] ${name}: ${message}\n`, "stderr");
      if (!isQuitting && app.isReady()) {
        dialog.showErrorBox("Maxma 进程自动恢复已达上限", `${message}\n\n可在工作台「运行诊断」中手动重启，无需关闭整个桌面端。`);
      }
    },
  });
  return supervisor;
}

function openExternalUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:") {
      void shell.openExternal(url);
    }
  } catch {
    // Invalid or non-web links stay inside the app and are ignored.
  }
}

function isTrustedSender(event) {
  if (!appOrigin) return false;
  const senderUrl = event?.senderFrame?.url ?? "";
  return senderUrl === appOrigin || senderUrl.startsWith(`${appOrigin}/`);
}

function registerDesktopIpc() {
  ipcMain.handle("maxma:pick-path", async (event, kind) => {
    if (!isTrustedSender(event)) throw new Error("拒绝来自非应用页面的文件选择请求");
    if (kind !== "file" && kind !== "folder") throw new Error("未知的文件选择类型");
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!app.isPackaged && process.env.MAXMA_UI_TEST_PICK_PATH) {
      return { path: process.env.MAXMA_UI_TEST_PICK_PATH };
    }
    const result = await dialog.showOpenDialog(owner ?? mainWindow, {
      title: kind === "folder" ? "选择工作区文件夹" : "选择文件",
      properties: kind === "folder" ? ["openDirectory"] : ["openFile"],
    });
    if (result.canceled || result.filePaths.length === 0) return { canceled: true };
    return { path: result.filePaths[0] };
  });

  ipcMain.handle("maxma:reveal-path", async (event, pathValue) => {
    if (!isTrustedSender(event)) throw new Error("拒绝来自非应用页面的资源管理器请求");
    if (typeof pathValue !== "string" || pathValue.length === 0 || pathValue.includes("\x00")) {
      throw new Error("无效路径");
    }
    if (!fs.existsSync(pathValue)) throw new Error("路径不存在");
    let realPath;
    try {
      realPath = fs.realpathSync.native(path.resolve(pathValue));
    } catch {
      throw new Error("路径不存在");
    }
    if (!getAuthorizedLocalRoots().some((root) => isPathWithinRoot(realPath, root))) {
      throw new Error("拒绝访问未授权的路径");
    }
    shell.showItemInFolder(realPath);
  });

  ipcMain.handle("maxma:notify", async (event, payloadValue) => {
    if (!isTrustedSender(event)) throw new Error("拒绝来自非应用页面的通知请求");
    if (!Notification.isSupported()) return { shown: false, reason: "unsupported" };
    const payload = payloadValue && typeof payloadValue === "object" ? payloadValue : {};
    const title = typeof payload.title === "string" ? payload.title.slice(0, 120) : "Maxma";
    const body = typeof payload.body === "string" ? payload.body.slice(0, 600) : "";
    const taskId = typeof payload.coworkTaskId === "string" && /^[a-z0-9_-]{1,160}$/i.test(payload.coworkTaskId) ? payload.coworkTaskId : null;
    if (!body) throw new Error("通知正文不能为空");
    const notification = new Notification({ title, body, silent: false });
    desktopNotifications.add(notification);
    const release = () => desktopNotifications.delete(notification);
    notification.once("close", release);
    notification.on("click", () => {
      release();
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
        if (taskId) mainWindow.webContents.send("maxma:cowork-notification", taskId);
      }
    });
    return new Promise((resolve) => {
      const finish = (shown, reason) => {
        clearTimeout(timer);
        if (!shown) release();
        resolve({ shown, reason });
      };
      const timer = setTimeout(() => finish(false, "unconfirmed"), 2500);
      notification.once("show", () => finish(true));
      notification.once("failed", () => finish(false, "failed"));
      try { notification.show(); } catch { finish(false, "failed"); }
    });
  });

  ipcMain.handle("maxma:open-popout", async (event, payloadValue) => {
    if (!isTrustedSender(event)) throw new Error("拒绝来自非应用页面的独立窗口请求");
    if (!appOrigin) throw new Error("应用页面尚未就绪");
    const payload = payloadValue && typeof payloadValue === "object" ? payloadValue : {};
    const pane = typeof payload.pane === "string" ? payload.pane : "";
    if (!POPOUT_PANES.has(pane)) throw new Error("这个面板不支持独立窗口打开");
    const sessionId = typeof payload.sessionId === "string" ? payload.sessionId.trim().slice(0, 200) : "";
    if (/[\u0000-\u001f\u007f]/.test(sessionId)) throw new Error("会话标识不合法");
    const title = typeof payload.title === "string" && payload.title.trim()
      ? payload.title.trim().slice(0, 80)
      : "工作台";
    const popoutKey = `${pane}:${sessionId}`;
    const existing = popoutByKey.get(popoutKey);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
      return { ok: true, reused: true };
    }
    const popout = new BrowserWindow({
      title: `${title} - Maxma`,
      width: 1120,
      height: 820,
      minWidth: 720,
      minHeight: 520,
      show: false,
      backgroundColor: "#101114",
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    popoutWindows.add(popout);
    popoutByKey.set(popoutKey, popout);
    windowResizeSync.track(popout);
    popout.webContents.setWindowOpenHandler(({ url }) => {
      openExternalUrl(url);
      return { action: "deny" };
    });
    popout.webContents.on("will-navigate", (navEvent, url) => {
      if (url !== appOrigin && !url.startsWith(`${appOrigin}/`)) {
        navEvent.preventDefault();
        openExternalUrl(url);
      }
    });
    popout.once("ready-to-show", () => { if (!popout.isDestroyed()) popout.show(); });
    popout.on("closed", () => {
      popoutWindows.delete(popout);
      if (popoutByKey.get(popoutKey) === popout) popoutByKey.delete(popoutKey);
    });
    const query = `popout=1&pane=${encodeURIComponent(pane)}&session=${encodeURIComponent(sessionId)}`;
    void popout.loadURL(`${appOrigin}/?${query}`);
    return { ok: true };
  });

  ipcMain.handle("maxma:open-path", async (event, pathValue) => {
    if (!isTrustedSender(event)) throw new Error("拒绝来自非应用页面的系统打开请求");
    // P1 只用于文件面板的 HTML「系统打开」。不能把 shell.openPath 变成
    // 任意可执行文件的启动器——渲染层一旦被注入，这就是一条执行链。
    assertOpenableHtml(pathValue);
    const realPath = fs.realpathSync.native(path.resolve(pathValue));
    if (!getAuthorizedLocalRoots().some((root) => isPathWithinRoot(realPath, root))) {
      throw new Error("拒绝访问未授权的路径");
    }
    const result = await shell.openPath(realPath);
    if (result) throw new Error(result);
  });

  browserController = createBrowserController({
    getWindow: () => mainWindow,
    isTrustedSender,
    openExternal: openExternalUrl,
    downloadsDir,
    getAllowedUploadRoots: getAuthorizedLocalRoots,
    policyPath: path.join(dataDir, "api", "data", "browser-policy.json"),
  });
  browserController.registerIpc(ipcMain);
}

runtimeSupervisor = createDesktopSupervisor();
runtimeSupervisor.registerIpc(ipcMain, isTrustedSender);
registerDesktopIpc();
const recoverPortableBackup = registerPortableBackup({
  app, dialog, ipcMain, dataDir, isTrustedSender, getMainWindow: () => mainWindow,
  restart: async () => {
    await runtimeSupervisor.stopAll();
    app.relaunch();
    app.quit();
  },
});

function createWindow(route = "") {
  mainWindow = new BrowserWindow({
    icon: path.join(bundleDir, "MaxmaHere.png"),
    width: 1440,
    height: 960,
    minWidth: 900,
    minHeight: 640,
    show: false,
    backgroundColor: "#101114",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  windowResizeSync.track(mainWindow);
  companionDesktop?.attachMainWindow(mainWindow);
  appOrigin = `http://127.0.0.1:${backendPort}`;
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (url !== appOrigin && !url.startsWith(`${appOrigin}/`)) {
      event.preventDefault();
      openExternalUrl(url);
    }
  });
  mainWindow.once("ready-to-show", () => mainWindow && mainWindow.show());
  mainWindow.on("closed", () => {
    browserController?.destroy();
    for (const popout of popoutWindows) {
      if (!popout.isDestroyed()) popout.close();
    }
    popoutWindows.clear();
    popoutByKey.clear();
    mainWindow = null;
  });
  void mainWindow.loadURL(`${appOrigin}${route}`);
}

if (lockAcquired) {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      const restore = await recoverPortableBackup();
      if (restore?.error) dialog.showErrorBox("MaxmaHere 恢复未完成", restore.error);
      await runtimeSupervisor.start("backend");
      voiceService = createVoiceService({ ipcMain, isTrustedSender, bundleDir, app, powerMonitor, dataDir, getWindows: () => BrowserWindow.getAllWindows() });
      companionDesktop = createCompanionDesktop({ app, BrowserWindow, Menu: require("electron").Menu, Tray: require("electron").Tray, nativeImage: require("electron").nativeImage, globalShortcut: require("electron").globalShortcut, ipcMain, screen, bundleDir, dataDir, preloadPath: path.join(__dirname, "preload.cjs"), isTrustedSender, getMainWindow: () => mainWindow, isQuitting: () => isQuitting, getAppOrigin: () => appOrigin });
      createWindow(restore?.browser ? "/settings?section=maintenance" : "");
      if (process.env.MAXMA_DESKTOP_CONTROL !== "off") {
        const dcControl = createDesktopControl({ bundleDir, logger: console });
        desktopAgentRuntime = { control: dcControl, server: startDesktopAgentServer({ control: dcControl, dataDir, logger: console }) };
        voiceService?.live?.setDesktopOpener?.(async (key) => { const r = resolveOpenApp(key); if (!r.ok) return { ok: false }; return dcControl.execute("open_app", { exeName: r.target }, 10_000); });
        // 单步按键本地直通（「往下翻页/复制/保存…」）：0 模型 token，直接走 helper 原生 press
        voiceService?.live?.setDesktopKeyRunner?.((keys) => dcControl.execute("press", { keys }, 10_000));
        // 语音起说预取：helper 提前采一次前台窗口 UIA 快照（失败静默，绝不干扰语音主链路）
        voiceService?.live?.setDesktopPrefetcher?.(() => dcControl.execute("prefetch", { maxControls: 96 }, 1500));
        void desktopAgentRuntime.server.start().catch((err) => writeBackendLog(`[desktop-agent] start failed: ${err.message}\n`, "stderr"));
        // 按住说话：走 helper 的原生 WH_KEYBOARD_LL 钩子（能拿到 up，松手即收尾一句）。
        // 钩子挂不上（安全软件拦、非 Windows）时退回 Electron 全局热键，只能「按一次开语音」。
        void (async () => {
          try {
            const cfg = await dcControl.setHotkey({ enabled: true, vk: 0x20, ctrl: true, alt: true });
            const ready = cfg.hooksActive ? cfg : await dcControl.probeHotkeyHooks();
            if (!ready.hooksActive) throw new Error("hooks inactive");
            dcControl.onHotkey(({ phase }) => {
              if (phase === "down") companionDesktop?.triggerPttStart?.();
              else if (phase === "up") companionDesktop?.triggerPttStop?.();
            });
            writeBackendLog(`[hotkey] native ptt ready combo=${ready.combo || "ctrl+alt+space"}\n`, "stdout");
          } catch (err) {
            const gs = require("electron").globalShortcut;
            let registered = false;
            try { registered = gs.register("Control+Alt+Space", () => companionDesktop?.triggerPttStart?.()); } catch { }
            writeBackendLog(`[hotkey] native unavailable (${err && err.message}); fallback=${registered}\n`, "stderr");
            if (!registered) {
              for (const w of BrowserWindow.getAllWindows()) {
                if (!w.isDestroyed()) w.webContents.send("maxma:companion-notice", { type: "hotkey-error", message: "按住说话热键不可用（可能被其他软件占用）" });
              }
            }
          }
        })();
        // 设置页要能看见「按住说话」到底挂上没有：原生钩子 / 全局热键降级 / 被占用。
        ipcMain.handle("maxma:voice:get-hotkey", async (evt) => {
          if (!isTrustedSender(evt)) throw new Error("拒绝非应用页面读取热键状态");
          try {
            const r = await dcControl.probeHotkeyHooks();
            return { ok: true, combo: r.combo || "ctrl+alt+space", hooksActive: Boolean(r.hooksActive) };
          } catch (err) {
            return { ok: false, message: err && err.message ? err.message : "读取失败" };
          }
        });
        ipcMain.handle("maxma:voice:set-hotkey", async (evt, cfg) => {
          if (!isTrustedSender(evt)) throw new Error("拒绝非应用页面修改热键");
          try {
            const r = await dcControl.setHotkey(cfg || {});
            return { ok: true, combo: r.combo, hooksActive: Boolean(r.hooksActive) };
          } catch (err) {
            return { ok: false, message: err && err.message ? err.message : "设置失败" };
          }
        });
      }
      // 随包 Magpie 的桌面端就绪：不阻塞主窗口显示，失败也只降级为「无 magpie 渠道」。
      // 用 MAXMA_NO_MAGPIE=1 可整机关闭（企业部署或用户不想用时）。
      if (process.env.MAXMA_NO_MAGPIE !== "1") {
        void ensureMagpieReady({
          bundleDir,
          dataDir,
          logger: {
            info: (message) => writeBackendLog(`${message}\n`, "stdout"),
            warn: (message) => writeBackendLog(`${message}\n`, "stderr"),
          },
        }).then((state) => {
          writeBackendLog(`[magpie-boot] state=${JSON.stringify(state)}\n`, "stdout");
        }).catch((error) => {
          writeBackendLog(`[magpie-boot] failed: ${String(error)}\n`, "stderr");
        });
      }
      void runtimeSupervisor.start("browser");
    } catch (error) {
      dialog.showErrorBox("MaxmaHere 启动失败", error instanceof Error ? error.message : String(error));
      app.quit();
    }
  });

  app.on("activate", () => {
    if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.focus(); }
    else if (BrowserWindow.getAllWindows().length === 0 && backendPort) createWindow();
  });
}

app.on("before-quit", () => {
  isQuitting = true;
  companionDesktop?.dispose();
  void voiceService?.stop().catch(() => {});
  void runtimeSupervisor?.stopAll();
  browserAgentServer?.stop(); desktopAgentRuntime?.server?.stop(); desktopAgentRuntime?.control?.stopSync?.();
  if (backend && backend.exitCode === null) backend.kill();
  if (backendLog) { backendLog.end(); backendLog = null; }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin" && !companionDesktop?.isRunningInTray()) app.quit();
});
