import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { execFile } from "node:child_process";

export type { SessionWorkerMode } from "../../../bun-sidecar/src/worker/worker-scope";
import { sessionWorkerModeFromEnv, type SessionWorkerMode } from "../../../bun-sidecar/src/worker/worker-scope";

export function sessionWorkerMode(): SessionWorkerMode {
  return sessionWorkerModeFromEnv(process.env);
}

export interface SessionWorkerInfo {
  sessionId: string;
  pid: number;
  status: "starting" | "ready" | "busy" | "idle" | "restarting" | "stopped" | "failed";
  startedAt: number;
  lastActiveAt: number;
  restartCount: number;
  rssBytes?: number;
  mirror?: WorkerMirrorState;
}

export interface WorkerMirrorState {
  isStreaming?: boolean;
  isBashRunning?: boolean;
  isIdle?: boolean;
  pendingApprovals?: number;
  pendingExtensionUi?: number;
  currentGuard?: boolean;
  model?: string;
  messageCount?: number;
  sessionName?: string;
  preview?: string;
}

export type WorkerCallResult =
  | { ok: true; result: unknown }
  | { ok: false; error: string; code?: string; retryable?: boolean };

export interface SessionWorkerRunnerLike {
  ensureWorker(sessionId: string, cwd: string, createParams?: Record<string, unknown>): Promise<SessionWorkerInfo>;
  callRpc(sessionId: string, method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<WorkerCallResult>;
  stopWorker(sessionId: string, reason?: string): Promise<void>;
  stopAllWorkers?(reason?: string): Promise<void>;
  listWorkers(): SessionWorkerInfo[];
  getMirror?(sessionId: string): WorkerMirrorState | undefined;
}

export interface SessionWorkerRunnerOptions {
  spawnImpl?: typeof spawn;
  bunPath?: string;
  scriptPath?: string;
  idleTimeoutMs?: number;
  maxProcesses?: number;
  maxRestarts?: number;
  defaultTimeoutMs?: number;
  stopGraceMs?: number;
  restartBackoffBaseMs?: number;
  stableResetMs?: number;
  restartWindowMs?: number;
  now?: () => number;
  cwdForSession?: (sessionId: string) => string | undefined;
  onKernelEvent?: (sessionId: string, event: { type: string; payload: Record<string, unknown> }) => void;
  onMirror?: (sessionId: string, mirror: WorkerMirrorState, info: SessionWorkerInfo) => void;
  onWorkerExit?: (sessionId: string, info: SessionWorkerInfo, reason: string) => void;
  onStderr?: (sessionId: string, line: string) => void;
  autoRestart?: boolean;
  sampleRss?: boolean;
}

export class WorkerRunnerError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  constructor(code: string, message: string, retryable = false) {
    super(message);
    this.name = "WorkerRunnerError";
    this.code = code;
    this.retryable = retryable;
  }
}

interface PendingRpc {
  resolve: (value: WorkerCallResult) => void;
  timer: ReturnType<typeof setTimeout>;
  method: string;
}

interface WorkerHandle {
  sessionId: string;
  proc: ChildProcess;
  info: SessionWorkerInfo;
  cwd: string;
  createParams?: Record<string, unknown>;
  configured: boolean;
  startingPromise: Promise<void>;
  stopping: boolean;
  exited: boolean;
  seq: number;
  activeCalls: number;
  pending: Map<number, PendingRpc>;
  mirror: WorkerMirrorState;
  stderrTail: string[];
  restartTimer: ReturnType<typeof setTimeout> | null;
}

interface CrashRecord {
  count: number;
  firstCrashAt: number;
}

const LONG_RPC_TIMEOUT_MS = 120_000;
const LONG_METHODS = new Set(["bash", "compact", "model_login", "export_session_html", "reload_session_resources", "reload_mcp_for_session", "worker_surface_command"]);

function positiveEnvNumber(key: string, fallback: number): number {
  const value = Number(process.env[key]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function repoRootFromHere(): string {
  // bun-backend/src/services -> 仓库根
  return path.resolve(import.meta.dir, "..", "..", "..");
}

function isWorkerBusy(mirror: WorkerMirrorState, activeCalls: number): boolean {
  return Boolean(mirror.isStreaming || mirror.isBashRunning || mirror.currentGuard
    || (mirror.pendingApprovals ?? 0) > 0 || (mirror.pendingExtensionUi ?? 0) > 0 || activeCalls > 0);
}

export class SessionWorkerRunner implements SessionWorkerRunnerLike {
  private readonly workers = new Map<string, WorkerHandle>();
  private readonly crashHistory = new Map<string, CrashRecord>();
  private readonly restartTotals = new Map<string, number>();
  private readonly options: SessionWorkerRunnerOptions;
  private readonly now: () => number;
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  private rssTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(options: SessionWorkerRunnerOptions = {}) {
    this.options = options;
    this.now = options.now ?? (() => Date.now());
  }

  private idleTimeoutMs(): number { return this.options.idleTimeoutMs ?? positiveEnvNumber("MAXMA_WORKER_IDLE_TIMEOUT_MS", 1_800_000); }
  private maxProcesses(): number { return this.options.maxProcesses ?? positiveEnvNumber("MAXMA_WORKER_MAX_PROCESSES", 6); }
  private maxRestarts(): number { return this.options.maxRestarts ?? positiveEnvNumber("MAXMA_WORKER_MAX_RESTARTS", 3); }
  private defaultTimeoutMs(): number { return this.options.defaultTimeoutMs ?? 15_000; }
  private stopGraceMs(): number { return this.options.stopGraceMs ?? 5_000; }
  private restartBackoffMs(attempt: number): number { return Math.min(10_000, (this.options.restartBackoffBaseMs ?? 300) * Math.pow(2, Math.max(0, attempt - 1))); }
  private stableResetMs(): number { return this.options.stableResetMs ?? 30_000; }
  private restartWindowMs(): number { return this.options.restartWindowMs ?? 60_000; }

  private resolveLaunch(): { command: string; argsPrefix: string[] } {
    const bundleDir = process.env.MAXMA_BUNDLE_DIR?.trim();
    const candidatesBun = [
      this.options.bunPath,
      process.env.MAXMA_BUN,
      process.env.BUN_BIN,
      bundleDir ? path.join(bundleDir, process.platform === "win32" ? "bun.exe" : "bun") : undefined,
      process.execPath.endsWith("bun.exe") || process.execPath.endsWith("/bun") || process.execPath.endsWith("\\bun") ? process.execPath : undefined,
      path.join(repoRootFromHere(), "bun-sidecar", process.platform === "win32" ? "bun.exe" : "bun"),
    ].filter((item): item is string => Boolean(item));
    const command = candidatesBun.find((candidate) => candidate === "bun" || fs.existsSync(candidate)) ?? process.execPath;
    const script = this.options.scriptPath ?? process.env.MAXMA_WORKER_SCRIPT
      ?? (bundleDir && fs.existsSync(path.join(bundleDir, "worker-bridge.js")) ? path.join(bundleDir, "worker-bridge.js") : undefined)
      ?? (fs.existsSync(path.join(repoRootFromHere(), "bun-sidecar", "src", "session-bridge.ts"))
        ? path.join(repoRootFromHere(), "bun-sidecar", "src", "session-bridge.ts")
        : path.join(bundleDir ?? path.join(repoRootFromHere(), "dist", "bun-server"), "worker-bridge.js"));
    if (!fs.existsSync(script) && !this.options.spawnImpl) {
      throw new WorkerRunnerError("WORKER_SCRIPT_MISSING", `Worker 入口脚本不存在：${script}`, false);
    }
    return { command, argsPrefix: [script] };
  }

  isWorkerIdle(sessionId: string): boolean {
    const entry = this.workers.get(sessionId);
    if (!entry || entry.exited || entry.stopping) return false;
    return !isWorkerBusy(entry.mirror, entry.activeCalls);
  }

  async ensureWorker(sessionId: string, cwd: string, createParams?: Record<string, unknown>): Promise<SessionWorkerInfo> {
    if (this.disposed) throw new WorkerRunnerError("WORKER_POOL_STOPPED", "SessionWorkerRunner 已释放", false);
    if (!sessionId) throw new WorkerRunnerError("INVALID_INPUT", "sessionId 不能为空", false);
    const existing = this.workers.get(sessionId);
    if (existing && !existing.exited && !existing.stopping && existing.proc.exitCode === null) {
      existing.info.lastActiveAt = this.now();
      if (createParams) existing.createParams = { ...createParams };
      await existing.startingPromise;
      if (existing.info.status === "starting") existing.info.status = isWorkerBusy(existing.mirror, 0) ? "busy" : "ready";
      return { ...existing.info };
    }

    // 崩溃上限冷却检查（区别于 Supervisor backend 重启上限）
    const history = this.crashHistory.get(sessionId);
    const windowMs = this.restartWindowMs();
    if (history && this.now() - history.firstCrashAt > windowMs) this.crashHistory.delete(sessionId);
    const currentCrashes = this.crashHistory.get(sessionId)?.count ?? 0;
    if (currentCrashes > this.maxRestarts()) {
      throw new WorkerRunnerError("WORKER_RESTART_LIMIT", `Worker 连续崩溃已达上限（${this.maxRestarts()} 次），进入冷却`, true);
    }

    if (existing) {
      try { this.terminateProcess(existing.proc); } catch { /* 已退出 */ }
      this.cleanupHandle(existing, "replaced");
    }
    const wasRestart = Boolean(existing) || currentCrashes > 0;
    await this.enforcePoolLimit(sessionId);
    if (wasRestart) this.restartTotals.set(sessionId, (this.restartTotals.get(sessionId) ?? 0) + 1);

    const max = this.maxProcesses();
    const launch = this.resolveLaunch();
    const now = this.now();
    const childCwd = process.cwd();
    const spawnFn = this.options.spawnImpl ?? spawn;
    const proc = spawnFn(launch.command, launch.argsPrefix, {
      cwd: childCwd,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        MAXMA_SESSION_WORKER_MODE: "process",
        MAXMA_WORKER_SESSION_ID: sessionId,
        MAXMA_WORKER_PARENT_PID: String(process.pid),
        MAXMA_WORKER_CWD: cwd,
        ...(process.env.PI_CODING_AGENT_DIR ? { PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR } : {}),
      },
    });

    const entry: WorkerHandle = {
      sessionId,
      proc,
      info: {
        sessionId,
        pid: proc.pid ?? 0,
        status: "starting",
        startedAt: now,
        lastActiveAt: now,
        restartCount: this.restartTotals.get(sessionId) ?? 0,
      },
      cwd,
      ...(createParams ? { createParams: { ...createParams } } : existing?.createParams ? { createParams: { ...existing.createParams } } : {}),
      configured: false,
      startingPromise: Promise.resolve(),
      stopping: false,
      exited: false,
      seq: 0,
      activeCalls: 0,
      pending: new Map(),
      mirror: {},
      stderrTail: [],
      restartTimer: null,
    };
    this.workers.set(sessionId, entry);
    this.ensureTimers();
    this.attachProcessHandlers(entry);
    entry.startingPromise = this.configureHandle(entry);
    try {
      await entry.startingPromise;
    } catch (error) {
      entry.info.status = "failed";
      throw error;
    }
    if (!entry.exited && entry.info.status === "starting") {
      entry.info.status = isWorkerBusy(entry.mirror, entry.activeCalls) ? "busy" : "ready";
    }
    this.notifyMirror(entry);
    return { ...entry.info };
  }

  private async configureHandle(entry: WorkerHandle): Promise<void> {
    const result = await this.sendRpc(entry, "worker_configure", {
      session_id: entry.sessionId,
      cwd: entry.cwd,
      ...(entry.createParams ? { createParams: entry.createParams } : {}),
    }, this.defaultTimeoutMs());
    if (!result.ok) throw new WorkerRunnerError("WORKER_START_FAILED", result.error, true);
    entry.configured = true;
  }

  private attachProcessHandlers(entry: WorkerHandle): void {
    const { proc } = entry;
    if (!proc.stdout || !proc.stderr) {
      entry.exited = true;
      throw new WorkerRunnerError("WORKER_STDIO_UNAVAILABLE", "Worker 子进程未提供 stdout/stderr 管道", false);
    }
    let buffer = "";
    proc.stdout.on("data", (chunk: Buffer | string) => {
      buffer += String(chunk);
      if (buffer.length > 16 * 1024 * 1024) buffer = buffer.slice(-1024 * 1024);
      let idx: number;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) this.handleLine(entry, line);
      }
    });
    proc.stdin?.on("error", () => {
      // EPIPE/ECONNRESET 由 exit 与 sendRpc 写回调统一结算，禁止成为 uncaughtException。
    });
    proc.stderr.on("data", (chunk: Buffer | string) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (!line.trim()) continue;
        entry.stderrTail.push(line.slice(0, 500));
        if (entry.stderrTail.length > 30) entry.stderrTail.shift();
        this.options.onStderr?.(entry.sessionId, line.slice(0, 1000));
      }
    });
    proc.on("error", (err) => {
      if (!entry.exited) this.handleExit(entry, undefined, undefined, String(err));
    });
    proc.on("exit", (code, signal) => {
      this.handleExit(entry, code ?? undefined, signal ?? undefined, undefined);
    });
  }

  private handleLine(entry: WorkerHandle, line: string): void {
    let msg: { id?: unknown; result?: unknown; error?: { message?: unknown } | string; method?: string; params?: { session_id?: string; event?: { type?: string; payload?: Record<string, unknown> } } };
    try { msg = JSON.parse(line); } catch { return; }
    if (!msg || typeof msg !== "object") return;
    if (msg.id !== undefined && msg.id !== null && (("result" in msg) || ("error" in msg))) {
      const pending = entry.pending.get(Number(msg.id));
      if (!pending) return;
      entry.pending.delete(Number(msg.id));
      clearTimeout(pending.timer);
      entry.activeCalls = Math.max(0, entry.activeCalls - 1);
      if ("error" in msg && msg.error !== undefined) {
        const errorMessage = typeof msg.error === "string" ? msg.error : String(msg.error?.message ?? "Worker RPC error");
        pending.resolve({ ok: false, error: errorMessage });
      } else {
        pending.resolve({ ok: true, result: msg.result });
      }
      if (entry.info.status === "busy" && !isWorkerBusy(entry.mirror, entry.activeCalls)) entry.info.status = "ready";
      return;
    }
    if (msg.method === "event" && msg.params?.event && typeof msg.params.event.type === "string") {
      const event = { type: msg.params.event.type, payload: msg.params.event.payload ?? {} };
      const eventSid = typeof msg.params.session_id === "string" ? msg.params.session_id : entry.sessionId;
      if (event.type === "session_state_mirror") {
        entry.mirror = { ...entry.mirror, ...(event.payload as WorkerMirrorState) };
        if (!entry.stopping && entry.configured) {
          entry.info.status = isWorkerBusy(entry.mirror, entry.activeCalls) ? "busy" : (entry.info.status === "busy" ? "ready" : entry.info.status);
          this.notifyMirror(entry);
        }
        return;
      }
      entry.info.lastActiveAt = this.now();
      if (!this.workers.has(entry.sessionId)) this.workers.set(entry.sessionId, entry);
      this.options.onKernelEvent?.(entry.sessionId, event);
      this.notifyMirror(entry);
    }
  }

  private notifyMirror(entry: WorkerHandle): void {
    this.options.onMirror?.(entry.sessionId, { ...entry.mirror }, { ...entry.info });
  }

  private handleExit(entry: WorkerHandle, code: number | undefined, signal: string | undefined, errorMessage: string | undefined): void {
    if (entry.exited) return;
    entry.exited = true;
    if (entry.restartTimer) { clearTimeout(entry.restartTimer); entry.restartTimer = null; }
    for (const [, pending] of entry.pending) {
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, error: `Worker 进程退出（code=${code ?? "?"}）`, code: "WORKER_EXITED", retryable: true });
    }
    entry.pending.clear();
    entry.activeCalls = 0;
    if (this.workers.get(entry.sessionId) === entry) this.workers.delete(entry.sessionId);
    entry.info.status = entry.stopping ? "stopped" : "failed";
    const detail = errorMessage || `code=${code ?? "?"} signal=${signal ?? "none"}${entry.stderrTail.length ? ` stderr=${entry.stderrTail.slice(-3).join(" | ").slice(0, 300)}` : ""}`;
    this.options.onWorkerExit?.(entry.sessionId, { ...entry.info }, detail);

    if (!entry.stopping && !this.disposed && (this.options.autoRestart ?? true) && sessionWorkerMode() === "process") {
      this.scheduleCrashRestart(entry);
    }
  }

  private scheduleCrashRestart(entry: WorkerHandle): void {
    const now = this.now();
    const prev = this.crashHistory.get(entry.sessionId);
    const count = prev && now - prev.firstCrashAt <= this.restartWindowMs() ? prev.count + 1 : 1;
    const firstCrashAt = prev && now - prev.firstCrashAt <= this.restartWindowMs() ? prev.firstCrashAt : now;
    this.crashHistory.set(entry.sessionId, { count, firstCrashAt });
    if (count > this.maxRestarts()) return;
    const timer = setTimeout(() => {
      entry.restartTimer = null;
      if (this.disposed || this.workers.has(entry.sessionId)) return;
      void this.ensureWorker(entry.sessionId, entry.cwd, entry.createParams).catch(() => {});
    }, this.restartBackoffMs(count));
    if (typeof timer.unref === "function") timer.unref();
  }

  private async sendRpc(entry: WorkerHandle, method: string, params: Record<string, unknown>, timeoutMs: number): Promise<WorkerCallResult> {
    if (entry.exited || !entry.proc.stdin?.writable) return { ok: false, error: `Worker 不可用：${entry.sessionId}`, code: "WORKER_NOT_RUNNING", retryable: true };
    const id = ++entry.seq;
    return new Promise<WorkerCallResult>((resolve) => {
      const timer = setTimeout(() => {
        entry.pending.delete(id);
        entry.activeCalls = Math.max(0, entry.activeCalls - 1);
        resolve({ ok: false, error: `Worker RPC 超时：${method}（${timeoutMs}ms）`, code: "WORKER_RPC_TIMEOUT", retryable: true });
      }, Math.max(50, timeoutMs));
      entry.pending.set(id, { resolve, timer, method });
      entry.activeCalls += 1;
      try {
        entry.proc.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n", (err) => {
          if (err) {
            if (!entry.pending.has(id)) return;
            entry.pending.delete(id);
            clearTimeout(timer);
            entry.activeCalls = Math.max(0, entry.activeCalls - 1);
            resolve({ ok: false, error: String(err.message || err), code: "WORKER_WRITE_FAILED", retryable: true });
          }
        });
      } catch (err) {
        entry.pending.delete(id);
        clearTimeout(timer);
        entry.activeCalls = Math.max(0, entry.activeCalls - 1);
        resolve({ ok: false, error: String(err), code: "WORKER_WRITE_FAILED", retryable: true });
      }
    });
  }

  async callRpc(sessionId: string, method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<WorkerCallResult> {
    try {
      const cwd = typeof params.cwd === "string" && params.cwd
        ? params.cwd
        : (this.workers.get(sessionId)?.cwd ?? this.options.cwdForSession?.(sessionId) ?? process.cwd());
      const existing = this.workers.get(sessionId);
      const createParams = method === "create_session" ? params : existing?.createParams;
      await this.ensureWorker(sessionId, cwd, createParams);
      const entry = this.workers.get(sessionId);
      if (!entry || entry.exited) return { ok: false, error: `Worker 未就绪：${sessionId}`, code: "WORKER_NOT_RUNNING", retryable: true };
      entry.info.lastActiveAt = this.now();
      const effectiveTimeout = timeoutMs ?? (LONG_METHODS.has(method) ? LONG_RPC_TIMEOUT_MS : this.defaultTimeoutMs());
      const rpcTimeout = method === "worker_surface_command" && typeof params.timeoutMs === "number" ? Math.max(effectiveTimeout, params.timeoutMs + 10_000) : effectiveTimeout;
      const result = await this.sendRpc(entry, method, params, rpcTimeout);
      if (result.ok && sessionId !== undefined) {
        const rec = this.crashHistory.get(sessionId);
        if (rec) this.crashHistory.delete(sessionId);
      }
      if (!isWorkerBusy(entry.mirror, entry.activeCalls) && entry.info.status === "busy" && !entry.exited) entry.info.status = "ready";
      return result;
    } catch (err) {
      if (err instanceof WorkerRunnerError) return { ok: false, error: `${err.code}: ${err.message}`, code: err.code, retryable: err.retryable };
      return { ok: false, error: err instanceof Error ? err.message : String(err), code: "WORKER_RPC_FAILED", retryable: true };
    }
  }

  private async enforcePoolLimit(incomingSessionId: string): Promise<void> {
    const max = Math.max(1, this.maxProcesses());
    const active = [...this.workers.values()].filter((entry) => !entry.exited && !entry.stopping && entry.sessionId !== incomingSessionId);
    if (active.length < max) return;
    const idle = active.filter((entry) => this.isWorkerIdle(entry.sessionId))
      .sort((a, b) => a.info.lastActiveAt - b.info.lastActiveAt);
    if (!idle.length) {
      throw new WorkerRunnerError("WORKER_POOL_FULL", `Worker 进程池已满（上限 ${max}），当前全部会话忙碌，请稍后重试`, true);
    }
    await this.stopWorker(idle[0]!.sessionId, "pool-lru-evict");
  }

  private ensureTimers(): void {
    if (!this.idleTimer) {
      const intervalMs = Math.max(500, Math.min(30_000, Math.floor(this.idleTimeoutMs() / 4) || 30_000));
      this.idleTimer = setInterval(() => { this.reapIdleWorkers(); }, intervalMs);
      if (typeof this.idleTimer.unref === "function") this.idleTimer.unref();
    }
    if (!this.rssTimer && (this.options.sampleRss ?? true)) {
      this.rssTimer = setInterval(() => { void this.sampleWorkerRss(); }, 5_000);
      if (typeof this.rssTimer.unref === "function") this.rssTimer.unref();
    }
  }

  /** 回收空闲 Worker：绝不杀 isStreaming/待审批/待回答/在途 RPC 的会话。返回本次回收的 sessionId 列表。 */
  reapIdleWorkers(now = this.now()): string[] {
    const timeoutMs = this.idleTimeoutMs();
    const reaped: string[] = [];
    for (const entry of this.workers.values()) {
      if (entry.exited || entry.stopping || !entry.configured) continue;
      if (isWorkerBusy(entry.mirror, entry.activeCalls)) continue;
      if (now - entry.info.lastActiveAt < timeoutMs) continue;
      entry.info.status = "idle";
      reaped.push(entry.sessionId);
      void this.stopWorker(entry.sessionId, "idle-timeout");
    }
    return reaped;
  }

  private terminateProcess(proc: ChildProcess): void {
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    try { proc.kill("SIGKILL"); } catch { /* 已退出 */ }
    if (process.platform === "win32" && proc.pid) {
      try {
        const killer = spawn("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        killer.unref();
      } catch { /* best effort */ }
    }
  }

  async stopWorker(sessionId: string, reason = "stop"): Promise<void> {
    const entry = this.workers.get(sessionId);
    if (!entry) return;
    entry.stopping = true;
    entry.info.status = "stopped";
    if (entry.restartTimer) { clearTimeout(entry.restartTimer); entry.restartTimer = null; }
    this.workers.delete(sessionId);
    this.options.onWorkerExit?.(entry.sessionId, { ...entry.info }, reason);
    if (entry.exited) return;

    const exited = new Promise<boolean>((resolve) => {
      if (entry.proc.exitCode !== null || entry.proc.signalCode !== null) { resolve(true); return; }
      entry.proc.once("exit", () => resolve(true));
    });
    if (entry.configured && !entry.exited) {
      // 优雅退出请求（Worker 内 dispose 会话并 exit 0），超时后强杀进程树
      void this.sendRpc(entry, "worker_shutdown", { session_id: sessionId }, Math.min(1500, this.stopGraceMs())).then(() => {});
    }
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      stopTimer = setTimeout(() => resolve(false), Math.max(50, this.stopGraceMs()));
    });
    const clean = await Promise.race([exited, timeout]);
    if (stopTimer) clearTimeout(stopTimer);
    if (!clean) {
      this.terminateProcess(entry.proc);
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1500))]);
    }
    this.cleanupHandle(entry, reason);
  }

  private cleanupHandle(entry: WorkerHandle, _reason: string): void {
    for (const [, pending] of entry.pending) {
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, error: "Worker 已停止", code: "WORKER_STOPPED", retryable: true });
    }
    entry.pending.clear();
    if (this.workers.get(entry.sessionId) === entry) this.workers.delete(entry.sessionId);
  }

  async stopAllWorkers(reason = "stop-all"): Promise<void> {
    const ids = [...this.workers.keys()];
    await Promise.all(ids.map((id) => this.stopWorker(id, reason)));
  }

  async restartWorker(sessionId: string, reason = "manual-restart"): Promise<SessionWorkerInfo> {
    const existing = this.workers.get(sessionId);
    const cwd = existing?.cwd ?? this.options.cwdForSession?.(sessionId) ?? process.cwd();
    const createParams = existing?.createParams;
    await this.stopWorker(sessionId, reason);
    this.crashHistory.delete(sessionId);
    return this.ensureWorker(sessionId, cwd, createParams);
  }

  listWorkers(): SessionWorkerInfo[] {
    return [...this.workers.values()]
      .filter((entry) => !entry.exited)
      .map((entry) => ({ ...entry.info, mirror: { ...entry.mirror } }));
  }

  getMirror(sessionId: string): WorkerMirrorState | undefined {
    const mirror = this.workers.get(sessionId)?.mirror;
    return mirror ? { ...mirror } : undefined;
  }

  /** 测试与优雅关闭：清掉定时器并停止所有 Worker 子进程。 */
  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.idleTimer) { clearInterval(this.idleTimer); this.idleTimer = null; }
    if (this.rssTimer) { clearInterval(this.rssTimer); this.rssTimer = null; }
    await this.stopAllWorkers("runner-dispose");
  }

  private sampleWorkerRss(): void {
    const entries = [...this.workers.values()].filter((entry) => !entry.exited && entry.info.pid > 0);
    if (!entries.length) return;
    const byPid = new Map(entries.map((entry) => [entry.info.pid, entry]));
    const command = process.platform === "win32" ? "tasklist" : "ps";
    const args = process.platform === "win32" ? ["/FO", "CSV", "/NH"] : ["-eo", "pid=,rss="];
    try {
      execFile(command, args, { timeout: 3000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
        if (err || !stdout) return;
        if (process.platform === "win32") {
          for (const line of String(stdout).split(/\r?\n/)) {
            const parts = line.match(/^"([^"]*)","(\d+)"(?:,"[^"]*")*,"([^"]*)"/);
            if (!parts) continue;
            const pid = Number(parts[2]);
            const entry = byPid.get(pid);
            if (!entry) continue;
            const kb = Number(parts[parts.length - 1]!.replace(/[^0-9]/g, ""));
            if (Number.isFinite(kb) && kb > 0) entry.info.rssBytes = kb * 1024;
          }
        } else {
          for (const line of String(stdout).split(/\r?\n/)) {
            const match = line.trim().match(/^(\d+)\s+(\d+)$/);
            if (!match) continue;
            const entry = byPid.get(Number(match[1]));
            if (entry) entry.info.rssBytes = Number(match[2]) * 1024;
          }
        }
      });
    } catch { /* RSS 采样失败不影响运行 */ }
  }
}

let sharedRunner: SessionWorkerRunner | null = null;

/** 后端进程级共享 Worker 池（仅 process 模式被调用；不在模块 import 时预建定时器）。 */
export function getSharedSessionWorkerRunner(options?: SessionWorkerRunnerOptions): SessionWorkerRunner {
  if (!sharedRunner) sharedRunner = new SessionWorkerRunner(options);
  return sharedRunner;
}

export function setSharedSessionWorkerRunner(runner: SessionWorkerRunner | null): void {
  sharedRunner = runner;
}

export function setSharedSessionWorkerRunnerForTests(runner: SessionWorkerRunner | null): void {
  sharedRunner = runner;
}

/** 读取已存在的共享 runner，不在未启用进程模式时创建实例或定时器。 */
export function getExistingSessionWorkerRunner(): SessionWorkerRunner | null {
  return sharedRunner;
}
