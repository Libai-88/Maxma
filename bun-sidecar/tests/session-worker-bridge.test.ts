import { afterEach, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { checkWorkerSessionScope, isProcessAlive, isWorkerSessionScopedMethod, sessionWorkerModeFromEnv, startParentWatchdog, withWorkerSessionScopeParams } from "../src/worker/worker-scope";
import { buildSessionStateMirror } from "../src/worker/state-snapshot";
import { __registerBridgeRecordForTest, cleanupBridgeSessions } from "../src/session-bridge";
import { deckCommandBroker } from "../src/tools/deck-broker";
import type { PiSessionRecord } from "../src/kernel/bridge-pi";

const root = path.resolve(import.meta.dir, "../..");
const bunBin = process.execPath;
const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) {
    try { child.kill("SIGKILL"); } catch { /* ignore */ }
  }
  cleanupBridgeSessions("test-afterEach");
});

function spawnBridge(envExtra: Record<string, string>): ChildProcess {
  const script = path.join(root, "bun-sidecar", "src", "session-bridge.ts");
  const child = spawn(bunBin, [script], {
    cwd: path.join(root, "bun-sidecar"),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    env: { ...process.env, ...envExtra },
  });
  children.push(child);
  return child;
}

function rpcClient(child: ChildProcess) {
  const pending = new Map<number, (msg: { result?: unknown; error?: { message: string } }) => void>();
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const rawLines: string[] = [];
  const stderrLines: string[] = [];
  child.stderr!.on("data", (chunk) => stderrLines.push(String(chunk)));
  const rl = createInterface({ input: child.stdout! });
  rl.on("line", (line) => {
    rawLines.push(line);
    try {
      const msg = JSON.parse(line);
      if (msg.id !== null && msg.id !== undefined && pending.has(msg.id)) {
        pending.get(msg.id)!(msg);
        pending.delete(msg.id);
      } else if (msg.method === "event") {
        events.push(msg.params.event);
      }
    } catch { /* ignore non-json */ }
  });
  let nextId = 1;
  return {
    events,
    call(method: string, params: Record<string, unknown>, timeoutMs = 15_000) {
      const id = nextId++;
      const promise = new Promise<{ result?: unknown; error?: { message: string } }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`rpc timeout ${method}; raw=${rawLines.slice(-6).join(" || ")}; stderr=${stderrLines.join("").slice(-1500)}`)), timeoutMs);
        pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
      });
      child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      return promise;
    },
  };
}

test("worker mode parsing and session scope guard reject cross-session params only", () => {
  expect(sessionWorkerModeFromEnv({})).toBe("inprocess");
  expect(sessionWorkerModeFromEnv({ MAXMA_SESSION_WORKER_MODE: "process" })).toBe("process");
  expect(checkWorkerSessionScope("prompt", { session_id: "sess-a" }, undefined).ok).toBe(true);

  expect(checkWorkerSessionScope("prompt", { session_id: "SESS-A" }, "sess-a").ok).toBe(true);
  const mismatch = checkWorkerSessionScope("prompt", { session_id: "sess-b" }, "sess-a");
  expect(mismatch).toMatchObject({ ok: false, code: "SESSION_SCOPE_MISMATCH" });
  expect(checkWorkerSessionScope("cancel", { sessionId: "other" }, "sess-a").ok).toBe(false);
  expect(checkWorkerSessionScope("create_session", { resume_session_id: "other" }, "sess-a").ok).toBe(false);
  expect(checkWorkerSessionScope("cancel", {}, "sess-a").ok).toBe(true);
  expect(isWorkerSessionScopedMethod("prompt")).toBe(true);
  expect(isWorkerSessionScopedMethod("worker_shutdown")).toBe(false);
  expect(withWorkerSessionScopeParams({ message: "x" }, "sess-a")).toEqual({ message: "x", session_id: "sess-a" });
});

test("parent watchdog triggers once when parent pid dies and can be stopped", async () => {
  let alive = true;
  let calls = 0;
  const stop = startParentWatchdog(424242, () => { calls += 1; }, { intervalMs: 20, isAlive: () => alive });
  await new Promise((r) => setTimeout(r, 50));
  expect(calls).toBe(0);
  alive = false;
  await new Promise((r) => setTimeout(r, 80));
  expect(calls).toBe(1);
  stop();
});

test("buildSessionStateMirror reads session flags, approvals and model", () => {
  const record = {
    session: { isStreaming: true, isBashRunning: false, isIdle: false, model: { id: "model-x" }, sessionName: "测试会话", messages: [{ role: "user", content: [{ type: "text", text: "首条问题" }] }] },
    approvalGate: { pendingCount: () => 2 },
    extensionUi: { pendingCount: () => 1 },
    currentGuard: { done: false },
  } as unknown as PiSessionRecord;
  expect(buildSessionStateMirror(record)).toEqual({
    isStreaming: true, isBashRunning: false, isIdle: false,
    pendingApprovals: 2, pendingExtensionUi: 1, currentGuard: true, model: "model-x",
    messageCount: 1, sessionName: "测试会话", preview: "首条问题",
  });
});

test("cleanupBridgeSessions disposes sessions, rejects approvals/plans and clears broker pending", async () => {
  let disposed = 0;
  let rejectedApprovals = "";
  const record = {
    unsubscribe: () => {},
    approvalGate: { rejectAll: (reason: string) => { rejectedApprovals = reason; } },
    session: { dispose: () => { disposed += 1; } },
  } as unknown as PiSessionRecord;
  __registerBridgeRecordForTest("sess-clean", record);
  const pendingDeck = deckCommandBroker.request("sess-clean", "read", {}, () => {});
  cleanupBridgeSessions("test-cleanup");
  expect(disposed).toBe(1);
  expect(rejectedApprovals).toBe("test-cleanup");
  expect(deckCommandBroker.size).toBe(0);
  await expect(pendingDeck).resolves.toMatchObject({ ok: false });
});

test("real session-bridge child: worker_configure ok, cross-session RPC rejected, worker_shutdown exits 0", async () => {
  const sidA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const sidB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const child = spawnBridge({ MAXMA_WORKER_SESSION_ID: sidA, MAXMA_WORKER_PARENT_PID: String(process.pid) });
  const client = rpcClient(child);
  const cfg = await client.call("worker_configure", { session_id: sidA, cwd: root });
  expect(cfg.result).toMatchObject({ ok: true });
  const wrong = await client.call("prompt", { session_id: sidB, message: "should not run" });
  expect(wrong.error?.message).toContain("SESSION_SCOPE_MISMATCH");
  const notFound = await client.call("get_session_state", { session_id: sidB });
  expect(notFound.error?.message).toContain("SESSION_SCOPE_MISMATCH");
  const missing = await client.call("get_session_state", { session_id: sidA });
  expect(missing.error?.message).toContain("会话不存在");
  const unknown = await client.call("definitely_unknown_method", {});
  expect(unknown.error?.message).toContain("Unknown method");
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  expect(await client.call("worker_shutdown", {})).toMatchObject({ result: { ok: true } });
  await expect(exited).resolves.toBe(0);
}, 30_000);

test("worker child auto-exits gracefully when parent pid disappears", async () => {
  const dummy = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const sid = "cccccccccccccccccccccccccccccccc";
  const child = spawnBridge({
    MAXMA_WORKER_SESSION_ID: sid,
    MAXMA_WORKER_PARENT_PID: String(dummy.pid),
    MAXMA_WORKER_PARENT_CHECK_MS: "100",
  });
  const client = rpcClient(child);
  await client.call("worker_configure", { session_id: sid });
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  try { process.kill(dummy.pid!, "SIGKILL"); } catch { /* already dead */ }
  await expect(Promise.race([
    exited,
    new Promise((_, reject) => setTimeout(() => reject(new Error("worker did not exit after parent death")), 7000)),
  ])).resolves.toBe(0);
  expect(isProcessAlive(child.pid!)).toBe(false);
}, 20_000);

test("bundled worker-bridge.js runs standalone under bun.exe", async () => {
  const bundle = path.join(root, "dist", "bun-server", "worker-bridge.js");
  if (!fs.existsSync(bundle)) return;
  const sid = "dddddddddddddddddddddddddddddddd";
  const child = spawn(path.join(root, "bun-sidecar", process.platform === "win32" ? "bun.exe" : "bun"), [bundle], {
    cwd: path.join(root, "dist", "bun-server"),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    env: { ...process.env, MAXMA_WORKER_SESSION_ID: sid, MAXMA_WORKER_PARENT_PID: String(process.pid) },
  });
  children.push(child);
  const client = rpcClient(child);
  expect(await client.call("worker_configure", { session_id: sid })).toMatchObject({ result: { ok: true } });
  expect((await client.call("steer", { session_id: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", message: "x" })).error?.message).toContain("SESSION_SCOPE_MISMATCH");
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  await client.call("worker_shutdown", {});
  await expect(exited).resolves.toBe(0);
}, 20_000);
