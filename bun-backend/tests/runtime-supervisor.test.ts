import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createRuntimeSupervisor, SUPERVISOR_IPC_CHANNELS } = require("../../desktop/electron/runtime-supervisor.cjs");

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(cond: () => boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cond()) return;
    await sleep(25);
  }
  throw new Error("waitFor 超时");
}

function createFakeClock() {
  let nowMs = 10_000;
  let seq = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => nowMs,
    setTimer: (fn: () => void, ms: number) => {
      const id = seq++;
      timers.set(id, { at: nowMs + Math.max(0, ms), fn });
      return id;
    },
    clearTimer: (id: number) => { timers.delete(id); },
    async advance(ms: number) {
      const target = nowMs + ms;
      for (let guard = 0; guard < 500; guard++) {
        let nextId: number | null = null;
        let nextAt = Infinity;
        for (const [id, item] of timers) {
          if (item.at <= target && item.at < nextAt) { nextAt = item.at; nextId = id; }
        }
        if (nextId === null) break;
        const item = timers.get(nextId)!;
        timers.delete(nextId);
        nowMs = Math.max(nowMs, item.at);
        item.fn();
        await Promise.resolve();
        await Promise.resolve();
      }
      nowMs = target;
      for (let i = 0; i < 6; i++) await Promise.resolve();
    },
    pendingCount: () => timers.size,
  };
}

type ExitListener = (info: { code?: number; signal?: string; pid?: number; error?: string }) => void;

function fakeController(initialPid = 1000, failStarts = 0) {
  let pidCounter = initialPid;
  let starts = 0;
  let stops = 0;
  let remainingFailures = failStarts;
  let pid: number | undefined;
  const exitListeners = new Set<ExitListener>();
  return {
    controller: {
      start: async () => {
        starts += 1;
        if (remainingFailures > 0) {
          remainingFailures -= 1;
          throw new Error(`模拟启动失败 #${starts}`);
        }
        pid = ++pidCounter;
        return { pid };
      },
      stop: async () => {
        stops += 1;
        pid = undefined;
      },
      onExit: (cb: ExitListener) => { exitListeners.add(cb); },
      getPid: () => pid,
    },
    stats: () => ({ starts, stops }),
    emitExit: (info: { code?: number; pid?: number }) => {
      for (const cb of exitListeners) cb(info);
    },
  };
}

describe("R16 Desktop Runtime Supervisor", () => {
  test("异常退出按指数退避自动恢复，稳定运行后清零失败计数，followers 随后端联动", async () => {
    const clock = createFakeClock();
    const backend = fakeController(2000);
    const browser = fakeController(3000);
    const alerts: string[] = [];
    const supervisor = createRuntimeSupervisor({
      controllers: { backend: backend.controller, browser: browser.controller },
      followers: { sidecar: "backend", worker: "backend" },
      backoff: { baseMs: 100, maxMs: 2000, maxRestarts: 5, stableResetMs: 5000 },
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      now: clock.now,
      onAlert: (a: { name: string }) => alerts.push(a.name),
    });

    await supervisor.start("backend");
    await supervisor.start("browser");
    let health = supervisor.getHealth();
    expect(health.map((h: { status: string }) => h.status)).toEqual(["ready", "ready", "ready", "ready"]);
    const firstPid = health[0]!.pid;
    expect(firstPid).toBe(2001);
    expect(health[1]!.pid).toBe(firstPid);
    expect(health[3]!.pid).toBe(firstPid);

    // 第 1 次崩溃：退避 100ms 后拉起，restartCount +1
    backend.emitExit({ code: 1, pid: firstPid });
    expect(supervisor.getHealth()[0]).toMatchObject({ status: "restarting", lastExitCode: 1, restartCount: 1 });
    await clock.advance(99);
    expect(backend.stats().starts).toBe(1);
    await clock.advance(2);
    health = supervisor.getHealth();
    expect(health[0]).toMatchObject({ status: "ready", pid: 2002 });
    expect(health[2]).toMatchObject({ name: "browser", pid: 3001, status: "ready", restartCount: 0 });

    // 稳定 5s 前再次崩溃：连续失败计数未清零，退避为 200ms。
    backend.emitExit({ code: 137, pid: 2002 });
    await clock.advance(199);
    expect(backend.stats().starts).toBe(2);
    await clock.advance(2);
    expect(supervisor.getHealth()[0]).toMatchObject({ status: "ready", pid: 2003 });

    // 稳定运行 5s 后连续失败清零，再崩溃退回 100ms 退避。
    await clock.advance(5000);
    backend.emitExit({ code: 1, pid: 2003 });
    await clock.advance(101);
    expect(supervisor.getHealth()[0]).toMatchObject({ status: "ready", pid: 2004 });
    expect(alerts).toEqual([]);
    await supervisor.stopAll();
    expect(supervisor.getHealth().every((h: { status: string }) => h.status === "stopped")).toBe(true);
    expect(clock.pendingCount()).toBe(0);
  });

  test("连续失败超过上限停止重试并告警；手动 restart 与 stopAll 行为正确", async () => {
    const clock = createFakeClock();
    const backend = fakeController(4000, 10);
    const browser = fakeController(5000);
    const alerts: Array<{ name: string; message: string }> = [];
    const supervisor = createRuntimeSupervisor({
      controllers: { backend: backend.controller, browser: browser.controller },
      followers: { sidecar: "backend", worker: "backend" },
      backoff: { baseMs: 10, maxMs: 100, maxRestarts: 3, stableResetMs: 10000 },
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      now: clock.now,
      onAlert: (a: { name: string; message: string }) => alerts.push(a),
    });

    await supervisor.start("browser");
    await supervisor.start("backend");
    await clock.advance(2000);
    const bHealth = supervisor.getHealth()[0]!;
    expect(bHealth.status).toBe("failed");
    expect(backend.stats().starts).toBe(4); // 首次 + 3 次重试 = 4，此后不再重试
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.name).toBe("backend");
    await clock.advance(10_000);
    expect(backend.stats().starts).toBe(4);

    // Browser Bridge 独立运行，不受 backend failed 影响；单独重启 browser 也不拖垮其它。
    expect(supervisor.getHealth()[2]!.status).toBe("ready");
    const browserStartsBefore = browser.stats().starts;
    await supervisor.restart("browser");
    expect(browser.stats().starts).toBe(browserStartsBefore + 1);
    expect(supervisor.getHealth()[2]!.status).toBe("ready");

    // 手动 restart 绕过失败态重新拉起（mock 改为可成功启动）。
    let manualStarts = 0;
    backend.controller.start = async () => { manualStarts += 1; return { pid: 4999 + manualStarts }; };
    await supervisor.restart("backend");
    expect(supervisor.getHealth()[0]).toMatchObject({ status: "ready", pid: 5000 });

    // follower sidecar 重启映射为 backend 重启。
    await supervisor.restart("sidecar");
    expect(manualStarts).toBe(2);

    // stopAll 后收到迟到退出事件不再触发自动拉起。
    await supervisor.stopAll();
    backend.emitExit({ code: 9 });
    await clock.advance(5000);
    expect(supervisor.getHealth().every((h: { status: string }) => h.status === "stopped")).toBe(true);
  });

  test("真实子进程崩溃自动换新 pid 拉起，手动 restart 无需关闭桌面壳", async () => {
    const children = new Set<import("node:child_process").ChildProcess>();
    const listeners = new Set<ExitListener>();
    let current: import("node:child_process").ChildProcess | null = null;
    let starts = 0;

    const supervisor = createRuntimeSupervisor({
      controllers: {
        backend: {
          start: () => new Promise<{ pid: number }>((resolve, reject) => {
            starts += 1;
            const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
            current = child;
            children.add(child);
            child.once("spawn", () => resolve({ pid: child.pid! }));
            child.once("error", reject);
            child.on("exit", (code, signal) => {
              children.delete(child);
              for (const cb of listeners) cb({ code: code ?? -1, signal: signal ?? undefined, pid: child.pid });
            });
          }),
          stop: () => new Promise<void>((resolve) => {
            const proc = current;
            if (!proc || proc.exitCode !== null) { resolve(); return; }
            proc.once("exit", () => resolve());
            proc.kill();
            setTimeout(resolve, 3000);
          }),
          getPid: () => current?.pid,
          onExit: (cb: ExitListener) => { listeners.add(cb); },
        },
      },
      backoff: { baseMs: 80, maxMs: 500, maxRestarts: 4, stableResetMs: 30_000 },
    });

    try {
      await supervisor.start("backend");
      const pid1 = supervisor.getHealth()[0]!.pid!;
      expect(pid1).toBeGreaterThan(0);

      const runningChild = current!;
      runningChild.kill("SIGKILL");
      await waitFor(() => supervisor.getHealth()[0]!.status === "ready" && supervisor.getHealth()[0]!.pid !== pid1);
      expect(starts).toBe(2);

      const pid2 = supervisor.getHealth()[0]!.pid!;
      await supervisor.restart("backend");
      const pid3 = supervisor.getHealth()[0]!.pid!;
      expect(pid3).not.toBe(pid2);
      expect(pid3).not.toBe(pid1);
      expect(starts).toBe(3);
      expect(supervisor.getHealth()[0]!.status).toBe("ready");
    } finally {
      await supervisor.stopAll();
      for (const child of children) { try { child.kill("SIGKILL"); } catch { /* ignore */ } }
    }
  });

  test("Supervisor IPC 校验发送方来源与进程名白名单", async () => {
    const handlers = new Map<string, (event: unknown, payload?: unknown) => unknown>();
    const ipcMain = { handle: (ch: string, fn: (event: unknown, payload?: unknown) => unknown) => { handlers.set(ch, fn); } };
    const backend = fakeController();
    const supervisor = createRuntimeSupervisor({ controllers: { backend: backend.controller } });
    await supervisor.start("backend");
    supervisor.registerIpc(ipcMain, (event: unknown) => Boolean((event as { trusted?: boolean })?.trusted));

    const getHealth = handlers.get(SUPERVISOR_IPC_CHANNELS.getHealth)!;
    const restart = handlers.get(SUPERVISOR_IPC_CHANNELS.restart)!;
    expect(() => getHealth({ trusted: false })).toThrow(/非应用页面/);
    const res = getHealth({ trusted: true }) as { processes: Array<{ name: string }> };
    expect(res.processes.map((p) => p.name)).toEqual(["backend", "sidecar", "browser", "worker"]);
    await expect(restart({ trusted: true }, "kernel" as never)).rejects.toThrow(/未知进程名/);
    const restarted = await restart({ trusted: true }, "backend") as { ok: boolean; processes: Array<{ status: string }> };
    expect(restarted.ok).toBe(true);
    expect(restarted.processes[0]!.status).toBe("ready");
    await supervisor.stopAll();
  });

  test("桌面打包与静态边界：main.cjs 接入 Supervisor 且保留引擎目录校验字面量", () => {
    const main = fs.readFileSync(path.resolve(import.meta.dir, "../../desktop/electron/main.cjs"), "utf8");
    expect(main).toContain("runtime-supervisor.cjs");
    expect(main).toContain("PI_CODING_AGENT_DIR");
    expect(main).toContain("agent_dir_inside_expected");
    expect(main).toMatch(/await checkEngineAgentDir\(/);
    expect(main).toContain('MAXMA_BACKEND_COMPILED: "1"');
  });
});
