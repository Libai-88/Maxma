import { afterEach, beforeEach, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { SessionWorkerRunner } from "../src/services/session-worker-runner";
import { isProcessAlive } from "../../bun-sidecar/src/worker/worker-scope";

const fakeWorkerSource = `
let mirror = { isStreaming: false, isBashRunning: false, pendingApprovals: 0, pendingExtensionUi: 0, currentGuard: false };
let ignoreShutdown = false;
function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }
function emitMirror() { send({ jsonrpc: "2.0", method: "event", params: { session_id: process.env.MAXMA_WORKER_SESSION_ID, event: { type: "session_state_mirror", payload: mirror } } }); }
let buf = "";
process.stdin.on("data", (c) => {
  buf += c.toString();
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    handle(JSON.parse(line));
  }
});
function handle(req) {
  if (req.method === "worker_configure") { emitMirror(); send({ jsonrpc: "2.0", id: req.id, result: { ok: true } }); return; }
  if (req.method === "worker_shutdown") { if (ignoreShutdown) return; send({ jsonrpc: "2.0", id: req.id, result: { ok: true } }); setTimeout(() => process.exit(0), 20); return; }
  if (req.method === "stubborn") { ignoreShutdown = true; send({ jsonrpc: "2.0", id: req.id, result: { ok: true } }); return; }
  if (req.method === "echo") { send({ jsonrpc: "2.0", id: req.id, result: { pid: process.pid, tag: req.params.tag } }); return; }
  if (req.method === "delayed") { setTimeout(() => send({ jsonrpc: "2.0", id: req.id, result: { seqTag: req.params.tag } }), req.params.delay); return; }
  if (req.method === "set_busy") { mirror.isStreaming = Boolean(req.params.busy); mirror.currentGuard = Boolean(req.params.busy); emitMirror(); send({ jsonrpc: "2.0", id: req.id, result: { ok: true } }); return; }
  if (req.method === "emit_event") { send({ jsonrpc: "2.0", method: "event", params: { session_id: process.env.MAXMA_WORKER_SESSION_ID, event: { type: "token", payload: { text: req.params.text } } } }); send({ jsonrpc: "2.0", id: req.id, result: { ok: true } }); return; }
  if (req.method === "exit_now") { process.exit(1); return; }
  send({ jsonrpc: "2.0", id: req.id, error: { message: "Unknown method: " + req.method } });
}
`;

let dir: string;
let scriptPath: string;
let savedMode: string | undefined;
const runners: SessionWorkerRunner[] = [];

function makeRunner(opts: ConstructorParameters<typeof SessionWorkerRunner>[0] = {}): SessionWorkerRunner {
  const runner = new SessionWorkerRunner({ scriptPath, sampleRss: false, ...opts });
  runners.push(runner);
  return runner;
}

async function waitFor(cond: () => boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error("waitFor timeout");
}

beforeEach(() => {
  savedMode = process.env.MAXMA_SESSION_WORKER_MODE;
  process.env.MAXMA_SESSION_WORKER_MODE = "process";
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-worker-runner-"));
  scriptPath = path.join(dir, "fake-worker.mjs");
  fs.writeFileSync(scriptPath, fakeWorkerSource);
});

afterEach(async () => {
  for (const runner of runners.splice(0)) await runner.dispose();
  if (savedMode === undefined) delete process.env.MAXMA_SESSION_WORKER_MODE;
  else process.env.MAXMA_SESSION_WORKER_MODE = savedMode;
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

test("request association, timeout isolation and kernel event forwarding per session", async () => {
  const events: Array<{ sid: string; text: unknown }> = [];
  const runner = makeRunner({ defaultTimeoutMs: 1000, onKernelEvent: (sid, ev) => events.push({ sid, text: ev.payload.text }) });
  const [infoA, infoB] = await Promise.all([
    runner.ensureWorker("sess-a", dir),
    runner.ensureWorker("sess-b", dir),
  ]);
  expect(infoA.pid).toBeGreaterThan(0);
  expect(infoB.pid).not.toBe(infoA.pid);

  const timeoutRes = await runner.callRpc("sess-a", "delayed", { delay: 400, tag: "late-A" }, 60);
  expect(timeoutRes).toMatchObject({ ok: false, code: "WORKER_RPC_TIMEOUT", retryable: true });
  const fast = await runner.callRpc("sess-a", "delayed", { delay: 20, tag: "fast-A" }, 2000);
  expect(fast).toMatchObject({ ok: true, result: { seqTag: "fast-A" } });
  const echoB = await runner.callRpc("sess-b", "echo", { tag: "B" });
  expect(echoB).toMatchObject({ ok: true, result: { tag: "B", pid: infoB.pid } });
  await runner.callRpc("sess-a", "emit_event", { text: "hello-from-A" });
  await waitFor(() => events.length === 1);
  expect(events[0]).toEqual({ sid: "sess-a", text: "hello-from-A" });
  await new Promise((r) => setTimeout(r, 400));
}, 20_000);

test("pool maxProcesses evicts only idle LRU and returns retryable WORKER_POOL_FULL when all busy", async () => {
  const runner = makeRunner({ maxProcesses: 2 });
  const a = await runner.ensureWorker("sess-a", dir);
  const b = await runner.ensureWorker("sess-b", dir);
  await runner.callRpc("sess-a", "set_busy", { busy: true });
  await waitFor(() => runner.getMirror("sess-a")?.isStreaming === true);

  const c = await runner.ensureWorker("sess-c", dir);
  expect(runner.listWorkers().map((w) => w.sessionId).sort()).toEqual(["sess-a", "sess-c"]);
  expect(runner.isWorkerIdle("sess-a")).toBe(false);
  await waitFor(() => !isProcessAlive(b.pid));
  expect(isProcessAlive(a.pid)).toBe(true);

  await runner.callRpc("sess-c", "set_busy", { busy: true });
  await waitFor(() => runner.getMirror("sess-c")?.isStreaming === true);
  const full = await runner.callRpc("sess-d", "echo", { tag: "d" });
  expect(full).toMatchObject({ ok: false, code: "WORKER_POOL_FULL", retryable: true });
  expect(isProcessAlive(a.pid)).toBe(true);
  expect(isProcessAlive(c.pid)).toBe(true);
}, 20_000);

test("idle reaper stops idle worker process and never kills busy session", async () => {
  const runner = makeRunner({ idleTimeoutMs: 60_000 });
  const a = await runner.ensureWorker("sess-a", dir);
  const b = await runner.ensureWorker("sess-b", dir);
  await runner.callRpc("sess-b", "set_busy", { busy: true });
  await waitFor(() => runner.getMirror("sess-b")?.isStreaming === true);

  const reaped = runner.reapIdleWorkers(Date.now() + 120_000);
  expect(reaped).toEqual(["sess-a"]);
  await waitFor(() => !isProcessAlive(a.pid));
  expect(isProcessAlive(b.pid)).toBe(true);
  expect(runner.listWorkers().map((w) => w.sessionId)).toEqual(["sess-b"]);
}, 20_000);

test("crash detection removes stale worker, auto-restarts new pid up to maxRestarts then enforces limit", async () => {
  const exits: Array<{ sid: string; pid: number }> = [];
  const runner = makeRunner({ maxRestarts: 2, restartBackoffBaseMs: 30, autoRestart: true, onWorkerExit: (sid, info) => exits.push({ sid, pid: info.pid }) });
  const first = await runner.ensureWorker("sess-crash", dir);
  expect(first.restartCount).toBe(0);

  await runner.callRpc("sess-crash", "exit_now", {});
  await waitFor(() => runner.listWorkers().some((w) => w.sessionId === "sess-crash" && w.pid !== first.pid && w.status === "ready"));
  const secondPid = runner.listWorkers().find((w) => w.sessionId === "sess-crash")!.pid;
  expect(secondPid).not.toBe(first.pid);
  expect(exits[0]).toMatchObject({ sid: "sess-crash", pid: first.pid });

  await runner.callRpc("sess-crash", "exit_now", {});
  await waitFor(() => runner.listWorkers().some((w) => w.sessionId === "sess-crash" && w.pid !== secondPid && w.status === "ready"));

  await runner.callRpc("sess-crash", "exit_now", {});
  await waitFor(() => runner.listWorkers().length === 0);
  await new Promise((r) => setTimeout(r, 500));
  expect(runner.listWorkers()).toEqual([]);
  const limited = await runner.callRpc("sess-crash", "echo", {});
  expect(limited).toMatchObject({ ok: false, code: "WORKER_RESTART_LIMIT" });
  await expect(runner.restartWorker("sess-crash")).resolves.toMatchObject({ status: "ready" });
  expect(isProcessAlive(first.pid)).toBe(false);
}, 25_000);

test("stopWorker gracefully disposes (exit 0) and force-kills stubborn worker after grace timeout", async () => {
  const runner = makeRunner({ stopGraceMs: 250 });
  const info = await runner.ensureWorker("sess-stop", dir);
  const exited = new Promise<boolean>((resolve) => {
    const check = () => isProcessAlive(info.pid) ? setTimeout(check, 30) : resolve(true);
    check();
  });
  await runner.stopWorker("sess-stop", "test-graceful");
  await exited;
  expect(isProcessAlive(info.pid)).toBe(false);

  const stubborn = await runner.ensureWorker("sess-stubborn", dir);
  await runner.callRpc("sess-stubborn", "stubborn", {});
  await runner.stopWorker("sess-stubborn", "test-force-kill");
  expect(isProcessAlive(stubborn.pid)).toBe(false);
  expect(runner.listWorkers()).toEqual([]);
}, 20_000);
