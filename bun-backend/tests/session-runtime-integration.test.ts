/**
 * tests/session-runtime-integration.test.ts — R11 session runtime integration.
 *
 * Each server lifecycle runs in a separate Bun process. The parent process only
 * creates the official pi fixture and drives the public HTTP/WS contract.
 */

import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { SessionManager } from "@earendil-works/pi-coding-agent";

const backendDir = path.resolve(import.meta.dir, "..");
const bunExecutable = process.execPath;
let dataDir = "";
const children: Array<ReturnType<typeof Bun.spawn>> = [];

function json<T>(response: Response): Promise<T> {
  return response.json() as Promise<T>;
}

function waitForMessage(
  ws: WebSocket,
  predicate: (value: Record<string, unknown>) => boolean,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      ws.removeEventListener("message", onMessage);
      reject(new Error("timed out waiting for WebSocket frame"));
    }, 5_000);
    const onMessage = (event: MessageEvent) => {
      const value = JSON.parse(String(event.data)) as Record<string, unknown>;
      if (!predicate(value)) return;
      clearTimeout(timeout);
      ws.removeEventListener("message", onMessage);
      resolve(value);
    };
    ws.addEventListener("message", onMessage);
  });
}

function openWebSocket(url: string, token: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, token);
    ws.addEventListener("open", () => resolve(ws), { once: true });
    ws.addEventListener("error", () => reject(new Error(`WebSocket failed to open: ${url}`)), { once: true });
  });
}

function closeWebSocket(ws: WebSocket): Promise<void> {
  return new Promise((resolve) => {
    if (ws.readyState === WebSocket.CLOSED) return resolve();
    ws.addEventListener("close", () => resolve(), { once: true });
    ws.close();
  });
}

function childEnvironment(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  env.MAXMA_DATA_DIR = dataDir;
  env.PI_CODING_AGENT_DIR = path.join(dataDir, "pi");
  env.MAXMA_BUN_PORT = "0";
  env.MAXMA_BUN_HOST = "127.0.0.1";
  env.MAXMA_TEST_NO_BOOTSTRAP = "1";
  return env;
}

async function waitForHttpReady(port: number): Promise<void> {
  const deadline = Date.now() + 10_000;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (response.status === 200) return;
      lastError = `health status ${response.status}`;
    } catch (error) {
      lastError = String(error);
    }
    await Bun.sleep(50);
  }
  throw new Error(`server readiness timed out: ${lastError}`);
}

async function startIsolatedServer(): Promise<{ child: ReturnType<typeof Bun.spawn>; port: number; token: string }> {
  const spawnArgs = [
    bunExecutable,
    "-e",
    'import { startServer } from "./src/server.ts"; const server = startServer(); console.log(`R11_READY:${server.port}`);',
  ];
  const spawnOptions = {
    cwd: backendDir,
    env: childEnvironment(),
    stdout: "pipe" as const,
    stderr: "inherit" as const,
  };
  let child: ReturnType<typeof Bun.spawn> | undefined;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      child = Bun.spawn(spawnArgs, spawnOptions);
      break;
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (code !== "ENOENT" || attempt === 3) throw error;
      await Bun.sleep(100);
    }
  }
  if (!child) throw new Error(`Bun.spawn did not return a child for ${bunExecutable}`);
  children.push(child);

  const output = new TextDecoder();
  let text = "";
  const sentinel = new Promise<number>((resolve, reject) => {
    void (async () => {
      const stdout = child.stdout;
      if (!stdout || typeof stdout === "number") {
        reject(new Error("Bun child stdout was not configured as a pipe"));
        return;
      }
      const reader = stdout.getReader();
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += output.decode(chunk.value, { stream: true });
        const match = text.match(/R11_READY:(\d+)/);
        if (match) {
          resolve(Number(match[1]));
          return;
        }
      }
      reject(new Error(`server exited before readiness sentinel: ${text}`));
    })();
    void child.exited.then((code) => {
      if (code !== 0) reject(new Error(`server exited before readiness: code ${code}; ${text}`));
    });
  });

  const port = await Promise.race([
    sentinel,
    Bun.sleep(15_000).then(() => {
      throw new Error(`server readiness sentinel timed out: ${text}`);
    }),
  ]);
  await waitForHttpReady(port);
  const tokenResponse = await fetch(`http://127.0.0.1:${port}/api/auth/token`);
  expect(tokenResponse.status).toBe(200);
  const { token } = await json<{ token: string }>(tokenResponse);
  return { child, port, token };
}

async function stopIsolatedServer(child: ReturnType<typeof Bun.spawn>): Promise<void> {
  try {
    child.kill();
  } catch {
    // The process may already have exited after a failed startup.
  }
  await Promise.race([child.exited, Bun.sleep(3_000)]);
}

async function removeTempDir(dir: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      if (!fs.existsSync(dir)) return;
    } catch {
      await Bun.sleep(50);
    }
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

afterEach(async () => {
  for (const child of children.splice(0).reverse()) await stopIsolatedServer(child);
  if (dataDir) await removeTempDir(dataDir);
  dataDir = "";
});

describe("R11 session runtime in isolated Bun server processes", () => {
  test("restores across restart, resets epoch, replays events, and deletes publicly", async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r11-runtime-"));
    fs.mkdirSync(path.join(dataDir, "api", "data"), { recursive: true });
    process.env.PI_CODING_AGENT_DIR = path.join(dataDir, "pi");

    const workspace = path.join(dataDir, "workspace");
    fs.mkdirSync(workspace, { recursive: true });
    const manager = SessionManager.create(workspace);
    const sid = manager.getSessionId().replace(/-/g, "").toLowerCase();
    manager.appendMessage({ role: "user", content: "R11 persisted prompt", timestamp: Date.now() });
    const sessionFile = manager.getSessionFile();
    expect(sessionFile).toBeTruthy();

    const first = await startIsolatedServer();
    const firstBase = `http://127.0.0.1:${first.port}`;
    const firstHeaders = { "x-maxma-token": first.token };

    const workspaceResponse = await fetch(`${firstBase}/api/workspace/roots`, {
      method: "POST",
      headers: { ...firstHeaders, "content-type": "application/json" },
      body: JSON.stringify({ path: workspace, label: "R11 fixture" }),
    });
    expect(workspaceResponse.status).toBe(201);

    const historyResponse = await fetch(`${firstBase}/api/sessions/history`, { headers: firstHeaders });
    expect(historyResponse.status).toBe(200);
    const history = await json<{ sessions: Array<{ session_id: string; active: boolean }> }>(historyResponse);
    expect(history.sessions.find((item) => item.session_id === sid)).toMatchObject({ session_id: sid, active: false });

    const resumed = await fetch(`${firstBase}/api/sessions/${sid}/resume`, { method: "POST", headers: firstHeaders });
    expect(resumed.status).toBe(200);
    expect((await json<{ session_id: string }>(resumed)).session_id).toBe(sid);

    const ws = await openWebSocket(`ws://127.0.0.1:${first.port}/ws/chat/${sid}`, first.token);
    const hello = await waitForMessage(ws, (frame) => frame.type === "hello");
    expect(hello).toEqual({ type: "hello", payload: { protocol_version: 1, runtime_protocol_version: 1 } });

    // The pre runtime chat envelope remains valid after hello negotiation.
    ws.send(JSON.stringify({ type: "ping", payload: {} }));
    expect(await waitForMessage(ws, (frame) => frame.type === "pong")).toMatchObject({ type: "pong" });

    const runtimeFramePromise = waitForMessage(ws, (frame) => frame.runtime !== undefined);
    const clearResponse = await fetch(`${firstBase}/api/sessions/${sid}/messages`, {
      method: "DELETE",
      headers: firstHeaders,
    });
    expect(clearResponse.status).toBe(200);

    const runtimeFrame = await runtimeFramePromise;
    expect(typeof runtimeFrame.type).toBe("string");
    expect(runtimeFrame.payload).toBeDefined();
    expect(runtimeFrame.runtime).toEqual(expect.objectContaining({
      eventEpoch: expect.any(String),
      seq: expect.any(Number),
    }));
    const runtime = runtimeFrame.runtime as { eventEpoch: string; seq: number };

    const eventResponse = await fetch(
      `${firstBase}/api/runtime/${sid}/events?epoch=${encodeURIComponent(runtime.eventEpoch)}&after=0`,
      { headers: firstHeaders },
    );
    expect(eventResponse.status).toBe(200);
    const eventBody = await json<{
      sessionId: string;
      protocolVersion: number;
      snapshot: { eventEpoch: string; eventSeq: number };
      reset: boolean;
      truncated: boolean;
      events: Array<{ type: string; eventEpoch: string; seq: number; sessionId: string; payload: unknown }>;
    }>(eventResponse);
    expect(eventBody).toMatchObject({ sessionId: sid, protocolVersion: 1, reset: false, truncated: false });
    expect(eventBody.snapshot.eventEpoch).toBe(runtime.eventEpoch);
    expect(eventBody.events.some((event) => event.type === runtimeFrame.type && event.seq === runtime.seq)).toBe(true);

    const replayBeforeRestart = await fetch(
      `${firstBase}/api/runtime/${sid}/events?epoch=${encodeURIComponent(runtime.eventEpoch)}&after=${runtime.seq - 1}`,
      { headers: firstHeaders },
    );
    expect(replayBeforeRestart.status).toBe(200);
    expect((await json<typeof eventBody>(replayBeforeRestart)).events.some((event) => event.seq === runtime.seq)).toBe(true);
    await closeWebSocket(ws);
    await stopIsolatedServer(first.child);

    const second = await startIsolatedServer();
    const secondBase = `http://127.0.0.1:${second.port}`;
    const secondHeaders = { "x-maxma-token": second.token };
    const afterRestart = await fetch(
      `${secondBase}/api/runtime/${sid}/events?epoch=${encodeURIComponent(runtime.eventEpoch)}&after=0`,
      { headers: secondHeaders },
    );
    expect(afterRestart.status).toBe(200);
    const restarted = await json<typeof eventBody>(afterRestart);
    expect(restarted.reset).toBe(true);
    expect(restarted.snapshot.eventEpoch).not.toBe(runtime.eventEpoch);
    expect(restarted.events).toEqual([]);

    const deleted = await fetch(`${secondBase}/api/sessions/${sid}`, { method: "DELETE", headers: secondHeaders });
    expect(deleted.status).toBe(200);
    expect(fs.existsSync(sessionFile!)).toBe(false);
    const afterDelete = await fetch(`${secondBase}/api/runtime/${sid}/events`, { headers: secondHeaders });
    expect(afterDelete.status).toBe(404);
    await stopIsolatedServer(second.child);
  }, 45_000);

  test("sends terminal deletion notices only to target session windows for single, batch and temp routes", async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r13-delete-"));
    const workspace = path.join(dataDir, "workspace");
    fs.mkdirSync(workspace, { recursive: true });
    const { port, token } = await startIsolatedServer();
    const base = `http://127.0.0.1:${port}`;
    const headers = { "x-maxma-token": token, "content-type": "application/json" };
    const request = (path: string, method = "GET", body?: unknown) => fetch(base + path, {
      method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const root = await request("/api/workspace/roots", "POST", { path: workspace, label: "R13 fixture" });
    expect(root.status).toBe(201);
    const createLive = async () => {
      const response = await request("/api/sessions", "POST", { cwd: workspace });
      expect(response.status).toBe(200);
      return (await json<{ session_id: string }>(response)).session_id;
    };
    const createCold = () => {
      const previous = process.env.PI_CODING_AGENT_DIR;
      process.env.PI_CODING_AGENT_DIR = path.join(dataDir, "pi");
      try {
        const manager = SessionManager.create(workspace);
        manager.appendMessage({ role: "user", content: "Persisted session", timestamp: Date.now() });
        return { sid: manager.getSessionId().replace(/-/g, "").toLowerCase(), file: manager.getSessionFile()! };
      } finally {
        if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
        else process.env.PI_CODING_AGENT_DIR = previous;
      }
    };
    const connect = async (sid: string) => {
      const ws = await openWebSocket(`ws://127.0.0.1:${port}/ws/chat/${sid}`, token);
      await waitForMessage(ws, (frame) => frame.type === "hello");
      return ws;
    };
    const expectNotice = (ws: WebSocket, sid: string) => new Promise<void>((resolve, reject) => {
      const notices: unknown[] = [];
      const timeout = setTimeout(() => reject(new Error(`No terminal close for ${sid}`)), 5_000);
      ws.addEventListener("message", (event) => {
        const frame = JSON.parse(String(event.data));
        if (frame.type === "session_deleted") notices.push(frame);
      });
      ws.addEventListener("close", (event) => {
        clearTimeout(timeout);
        try {
          expect(event.code).toBe(1000);
          expect(notices).toEqual([{ type: "session_deleted", payload: { session_id: sid } }]);
          resolve();
        } catch (error) { reject(error); }
      }, { once: true });
    });

    const untouched = createCold();
    const other = await connect(untouched.sid);
    const unrelatedNotices: unknown[] = [];
    other.addEventListener("message", (event) => {
      const frame = JSON.parse(String(event.data));
      if (frame.type === "session_deleted") unrelatedNotices.push(frame);
    });
    try {
      const live = await createLive();
      const firstWindow = await connect(live);
      const first = expectNotice(firstWindow, live);
      const second = expectNotice(await connect(live), live);
      const firstPong = waitForMessage(firstWindow, (frame) => frame.type === "pong");
      firstWindow.send(JSON.stringify({ type: "session_deleted", payload: { session_id: live } }));
      firstWindow.send(JSON.stringify({ type: "ping" }));
      await firstPong;
      expect((await request(`/api/sessions/${live}`, "DELETE")).status).toBe(200);
      await Promise.all([first, second]);
      expect((await request(`/api/runtime/${live}/events`)).status).toBe(404);

      const cold = createCold();
      const coldNotice = expectNotice(await connect(cold.sid), cold.sid);
      expect(await json<{ status: string; persisted?: boolean }>(await request(`/api/sessions/${cold.sid}`, "DELETE")))
        .toEqual({ status: "deleted", persisted: true });
      await coldNotice;
      expect(fs.existsSync(cold.file)).toBe(false);

      const batchLive = await createLive();
      const batchCold = createCold();
      const batchNotices = [expectNotice(await connect(batchLive), batchLive), expectNotice(await connect(batchCold.sid), batchCold.sid)];
      expect(await json<{ deleted: string[]; count: number }>(await request("/api/sessions/batch-delete", "POST", {
        session_ids: [batchLive, batchCold.sid, batchCold.sid.toUpperCase(), "missing"],
      }))).toEqual({ deleted: [batchLive, batchCold.sid], count: 2 });
      await Promise.all(batchNotices);
      expect(fs.existsSync(batchCold.file)).toBe(false);

      const temp = await createLive();
      const resumedTemp = createCold();
      expect((await request(`/api/sessions/${resumedTemp.sid}/resume`, "POST")).status).toBe(200);
      const tempNotices = [expectNotice(await connect(temp), temp), expectNotice(await connect(resumedTemp.sid), resumedTemp.sid)];
      const cleared = await json<{ deleted: string[]; count: number }>(await request("/api/sessions/clear-temp", "POST"));
      expect(cleared).toEqual({ deleted: [temp, resumedTemp.sid], count: 2 });
      await Promise.all(tempNotices);
      expect(fs.existsSync(resumedTemp.file)).toBe(false);
      expect(fs.existsSync(untouched.file)).toBe(true);
      expect(other.readyState).toBe(WebSocket.OPEN);
      const pong = waitForMessage(other, (frame) => frame.type === "pong");
      other.send(JSON.stringify({ type: "ping" }));
      await pong;
      expect(unrelatedNotices).toEqual([]);
    } finally {
      await closeWebSocket(other);
    }
  }, 45_000);
});
