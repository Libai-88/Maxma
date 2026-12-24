/**
 * runtime-supervisor.cjs — 桌面端统一进程 Supervisor（R16）。
 *
 * 管理 backend / sidecar / browser / worker 四类进程健康。真实桌面拓扑中
 * Sidecar 内核与 Session Worker 运行在后端进程内：当未为它们提供独立 controller
 * 且配置了 followers 映射时，它们的状态镜像 backend，restart(sidecar/worker)
 * 映射为重启 backend（无需关闭整个桌面端）。
 *
 * 重试纪律：
 *   - 非 Supervisor 主动发起的退出（含 /api/restart 的优雅 exit(0)）都会自动拉起；
 *   - 按 baseMs * 2^(n-1) 指数退避并封顶 maxMs；稳定运行 stableResetMs 后清零连续失败计数；
 *   - 连续失败超过 maxRestarts 后停止重试、状态置 failed 并触发 onAlert；
 *   - 进程日志与用户内容分离：错误只写简短 message，详细 stdout/stderr 仍由桌面日志文件承接。
 */

const PROCESS_NAMES = Object.freeze(["backend", "sidecar", "browser", "worker"]);
const SUPERVISOR_IPC_CHANNELS = Object.freeze({
  getHealth: "maxma:supervisor:get-health",
  restart: "maxma:supervisor:restart",
  event: "maxma:supervisor:event",
});

const DEFAULT_BACKOFF = Object.freeze({
  baseMs: 1000,
  maxMs: 30000,
  maxRestarts: 5,
  stableResetMs: 60000,
});

function createRuntimeSupervisor(options = {}) {
  const controllers = options.controllers || {};
  const followers = options.followers || {};
  const backoff = { ...DEFAULT_BACKOFF, ...(options.backoff || {}) };
  const setTimer = options.setTimer || ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer || ((id) => clearTimeout(id));
  const now = options.now || (() => Date.now());
  const onChange = typeof options.onChange === "function" ? options.onChange : null;
  const onAlert = typeof options.onAlert === "function" ? options.onAlert : null;

  const state = {};
  for (const name of PROCESS_NAMES) {
    state[name] = {
      name,
      status: "stopped",
      pid: undefined,
      startedAt: undefined,
      restartCount: 0,
      lastExitCode: undefined,
      lastError: undefined,
      consecutiveFailures: 0,
      running: false,
      stopping: false,
      retryTimer: null,
      stableTimer: null,
      startInFlight: null,
    };
  }

  let stoppingAll = false;

  function canonicalName(name) {
    if (!PROCESS_NAMES.includes(name)) throw new Error(`未知进程名：${name}`);
    if (!controllers[name] && followers[name]) return followers[name];
    return name;
  }

  function snapshotOne(name) {
    const target = canonicalName(name);
    const entry = state[target];
    const base = {
      name,
      ...(entry.pid !== undefined ? { pid: entry.pid } : {}),
      status: entry.status,
      ...(entry.startedAt !== undefined ? { startedAt: entry.startedAt } : {}),
      restartCount: entry.restartCount,
      ...(entry.lastExitCode !== undefined ? { lastExitCode: entry.lastExitCode } : {}),
      ...(entry.lastError !== undefined ? { lastError: entry.lastError } : {}),
    };
    if (target === "worker" && typeof options.workerSnapshotOverride === "function") {
      try {
        const override = options.workerSnapshotOverride();
        if (override && typeof override === "object") {
          const merged = { ...base, ...override, name: "worker", restartCount: typeof override.restartCount === "number" ? override.restartCount : entry.restartCount };
          if (merged.pid === undefined) delete merged.pid;
          return merged;
        }
      } catch { /* override 异常回退基础快照 */ }
    }
    return base;
  }

  function getHealth() {
    return PROCESS_NAMES.map((name) => snapshotOne(name));
  }

  function emitChange() {
    if (onChange) {
      try { onChange(getHealth()); } catch { /* UI 回调异常不影响 Supervisor */ }
    }
  }

  function clearTimers(entry) {
    if (entry.retryTimer !== null) { clearTimer(entry.retryTimer); entry.retryTimer = null; }
    if (entry.stableTimer !== null) { clearTimer(entry.stableTimer); entry.stableTimer = null; }
  }

  function clearRetryTimer(entry) {
    if (entry.retryTimer !== null) { clearTimer(entry.retryTimer); entry.retryTimer = null; }
  }

  function scheduleStableReset(name) {
    const entry = state[name];
    if (entry.stableTimer !== null) clearTimer(entry.stableTimer);
    entry.stableTimer = setTimer(() => {
      entry.stableTimer = null;
      entry.consecutiveFailures = 0;
    }, backoff.stableResetMs);
    if (entry.stableTimer && typeof entry.stableTimer.unref === "function") entry.stableTimer.unref();
  }

  function handleFailureOrExit(name, { code, message }) {
    const entry = state[name];
    clearRetryTimer(entry);
    if (entry.stableTimer !== null) { clearTimer(entry.stableTimer); entry.stableTimer = null; }
    entry.running = false;
    entry.pid = undefined;
    entry.consecutiveFailures += 1;
    if (code !== undefined) entry.lastExitCode = code;
    if (message) entry.lastError = String(message).slice(0, 500);

    if (entry.consecutiveFailures > backoff.maxRestarts) {
      entry.status = "failed";
      emitChange();
      if (onAlert) {
        try {
          onAlert({
            name,
            message: `${name} 连续重启 ${entry.consecutiveFailures - 1} 次后仍未恢复，已停止自动重试：${entry.lastError || "未知错误"}`,
            health: snapshotOne(name),
          });
        } catch { /* 告警回调异常不阻断 */ }
      }
      return;
    }

    const delay = Math.min(backoff.maxMs, backoff.baseMs * Math.pow(2, entry.consecutiveFailures - 1));
    entry.status = "restarting";
    entry.restartCount += 1;
    emitChange();
    entry.retryTimer = setTimer(() => {
      entry.retryTimer = null;
      if (stoppingAll || entry.stopping) return;
      void attemptStart(name, true);
    }, delay);
    if (entry.retryTimer && typeof entry.retryTimer.unref === "function") entry.retryTimer.unref();
  }

  function handleExit(name, info = {}) {
    const entry = state[name];
    if (stoppingAll || entry.stopping) return;
    if (info.pid && entry.pid && info.pid !== entry.pid) return;
    if (entry.startInFlight) return; // 启动期退出由 start() 拒绝分支统一处理
    if (!entry.running && entry.status !== "restarting" && entry.status !== "starting") return;
    handleFailureOrExit(name, {
      code: typeof info.code === "number" ? info.code : undefined,
      message: info.error || `进程异常退出（code=${info.code ?? "?"}${info.signal ? ` signal=${info.signal}` : ""}）`,
    });
  }

  function attemptStart(name, isRetry) {
    const entry = state[name];
    if (entry.startInFlight) return entry.startInFlight;
    const controller = controllers[name];
    if (!controller) return Promise.reject(new Error(`进程 ${name} 无独立控制器`));

    entry.startInFlight = (async () => {
      entry.stopping = false;
      entry.status = isRetry ? "restarting" : entry.status === "restarting" ? "restarting" : "starting";
      emitChange();
      try {
        const result = await controller.start();
        if (stoppingAll || entry.stopping) return snapshotOne(name);
        entry.pid = result && typeof result.pid === "number" ? result.pid : (controller.getPid ? controller.getPid() : entry.pid);
        entry.startedAt = now();
        entry.running = true;
        entry.status = "ready";
        entry.lastError = undefined;
        entry.lastExitCode = undefined;
        scheduleStableReset(name);
        emitChange();
      } catch (error) {
        if (!stoppingAll && !entry.stopping) {
          handleFailureOrExit(name, {
            message: error instanceof Error ? error.message : String(error),
          });
        }
      } finally {
        entry.startInFlight = null;
      }
      return snapshotOne(name);
    })();
    return entry.startInFlight;
  }

  async function start(name) {
    const target = canonicalName(name);
    const entry = state[target];
    const controller = controllers[target];
    if (!controller) throw new Error(`进程 ${target} 没有可启动的控制器`);
    stoppingAll = false;
    if (entry.running && entry.status === "ready" && !entry.startInFlight) return snapshotOne(name);
    clearRetryTimer(entry);
    return attemptStart(target, false);
  }

  async function startAll() {
    for (const name of PROCESS_NAMES) {
      if (controllers[name]) await start(name);
    }
    return getHealth();
  }

  async function stop(name) {
    const target = canonicalName(name);
    const entry = state[target];
    const controller = controllers[target];
    entry.stopping = true;
    clearTimers(entry);
    if (controller && controller.stop) {
      try { await controller.stop(); } catch { /* 已退出视为停止成功 */ }
    }
    entry.running = false;
    entry.pid = undefined;
    entry.status = "stopped";
    entry.stopping = false;
    emitChange();
    return snapshotOne(name);
  }

  async function stopAll() {
    stoppingAll = true;
    for (const name of PROCESS_NAMES) {
      const entry = state[name];
      entry.stopping = true;
      clearTimers(entry);
    }
    for (const name of [...PROCESS_NAMES].reverse()) {
      if (controllers[name] && controllers[name].stop) {
        try { await controllers[name].stop(); } catch { /* best effort */ }
      }
    }
    for (const name of PROCESS_NAMES) {
      const entry = state[name];
      entry.running = false;
      entry.pid = undefined;
      entry.status = "stopped";
      entry.stopping = false;
    }
    emitChange();
    return getHealth();
  }

  async function restart(name, optionsOrSessionId) {
    let requestedName = name;
    const explicitSessionId = typeof optionsOrSessionId === "string"
      ? optionsOrSessionId
      : (optionsOrSessionId && typeof optionsOrSessionId.sessionId === "string" ? optionsOrSessionId.sessionId : undefined);
    if (typeof name === "string" && name.startsWith("worker:")) {
      requestedName = "worker";
    }
    const sessionId = explicitSessionId || (typeof name === "string" && name.startsWith("worker:") ? name.slice("worker:".length) : undefined);
    const target = canonicalName(requestedName);
    if (sessionId && controllers[target] && typeof controllers[target].restartSession === "function") {
      stoppingAll = false;
      await controllers[target].restartSession(sessionId);
      state[target].restartCount += 1;
      emitChange();
      return { ...snapshotOne(target), sessionId };
    }
    const entry = state[target];
    const controller = controllers[target];
    if (!controller) throw new Error(`进程 ${name} 不可独立重启`);
    stoppingAll = false;
    clearTimers(entry);
    entry.stopping = true;
    entry.status = "restarting";
    emitChange();
    try { if (controller.stop) await controller.stop(); } catch { /* 继续拉起 */ }
    entry.running = false;
    entry.pid = undefined;
    entry.stopping = false;
    entry.consecutiveFailures = 0;
    entry.restartCount += 1;
    await attemptStart(target, false);
    return snapshotOne(name);
  }

  function registerIpc(ipcMain, isTrustedSender) {
    ipcMain.handle(SUPERVISOR_IPC_CHANNELS.getHealth, (event) => {
      if (!isTrustedSender(event)) throw new Error("拒绝来自非应用页面的进程健康请求");
      return { processes: getHealth() };
    });
    ipcMain.handle(SUPERVISOR_IPC_CHANNELS.restart, async (event, name, optionsOrSessionId) => {
      if (!isTrustedSender(event)) throw new Error("拒绝来自非应用页面的进程重启请求");
      const baseName = typeof name === "string" && name.startsWith("worker:") ? "worker" : name;
      if (!PROCESS_NAMES.includes(baseName)) throw new Error(`未知进程名：${name}`);
      await restart(name, optionsOrSessionId);
      return { ok: true, processes: getHealth() };
    });
  }

  for (const name of PROCESS_NAMES) {
    const controller = controllers[name];
    if (controller && typeof controller.onExit === "function") {
      controller.onExit((info) => handleExit(name, info));
    }
  }

  return { start, startAll, stop, stopAll, restart, getHealth, registerIpc, refreshHealth: emitChange };
}

module.exports = { createRuntimeSupervisor, PROCESS_NAMES, SUPERVISOR_IPC_CHANNELS, DEFAULT_BACKOFF };
