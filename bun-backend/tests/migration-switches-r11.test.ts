import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PiSessionRecord } from "../../bun-sidecar/src/kernel/bridge-pi";
import { closeAgentStoreDbs } from "../../bun-sidecar/src/store/agent-store";
import { loadDocument } from "../../bun-sidecar/src/store/doc-store";
import { createCapabilityDocsRoutes } from "../src/routes/capability-docs";
import { handleChatMessage } from "../src/routes/chat/client-messages";
import { createDiagnosticsRoutes } from "../src/routes/diagnostics";
import { createDocumentRoutes } from "../src/routes/docs";
import { createRuntimeRoutes } from "../src/routes/runtime";
import { SessionRuntimeRegistry } from "../src/services/session-runtime";
import { closeSharedConnections } from "../src/db/core";

const sid = "0123456789abcdef0123456789abcdef";
const env = new Map<string, string | undefined>();
let dir: string | undefined;
function set(key: string, value: string) {
  if (!env.has(key)) env.set(key, process.env[key]);
  process.env[key] = value;
}
function fresh() {
  dir = mkdtempSync(join(tmpdir(), "maxma-r11-"));
  set("MAXMA_DATA_DIR", dir);
  set("MAXMA_AGENT_STORE_DB", join(dir, "store.db"));
  set("MAXMA_DOC_STORE", "on");
  set("MAXMA_DOC_SOURCE", "dual");
}
afterEach(() => {
  closeAgentStoreDbs();
  closeSharedConnections();
  for (const [key, value] of env) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  env.clear();
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  dir = undefined;
});

test("runtime off skips projection, shadow records, on omits mode, and detached state clears", async () => {
  fresh();
  const record = { cwd: dir, session: { isStreaming: false }, currentGuard: null,
    approvalGate: { pendingCount: () => 0 }, extensionUi: { pendingCount: () => 0 } } as unknown as PiSessionRecord;
  const sessions = new Map([[sid, record]]);
  const registry = new SessionRuntimeRegistry(sessions);
  const app = createRuntimeRoutes({ sessions, registry, ensureLiveSession: async () => ({ ok: true }) });
  const url = `/api/runtime/${sid}`;
  set("MAXMA_RUNTIME_V2", "off");
  expect(registry.recordEvent(sid, { type: "token" })).toBeUndefined();
  for (const endpoint of [url, `${url}/events`]) {
    const res = await app.request(endpoint);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: { code: "RUNTIME_V2_DISABLED", mode: "off" } });
  }
  set("MAXMA_RUNTIME_V2", "shadow");
  expect(registry.recordEvent(sid, { type: "token" })?.seq).toBe(1);
  expect(await (await app.request(url)).json()).toMatchObject({ runtimeMode: "shadow", eventSeq: 1 });
  expect(await (await app.request(`${url}/events`)).json()).toMatchObject({ runtimeMode: "shadow", events: [{ type: "token" }] });
  set("MAXMA_RUNTIME_V2", "on");
  expect(await (await app.request(url)).json()).not.toHaveProperty("runtimeMode");
  sessions.delete(sid);
  registry.clear(sid);
  sessions.set(sid, record);
  expect(registry.getSnapshot(sid)?.eventSeq).toBe(0);
});

test("capabilities return legacy panes off, parity metadata in shadow, and the original shape on", async () => {
  fresh();
  const app = createCapabilityDocsRoutes();
  const get = async (): Promise<Record<string, any>> => (await app.request("/api/capabilities/registry")).json() as Promise<Record<string, any>>;
  set("MAXMA_CAPABILITY_REGISTRY", "off");
  const fallback = await get();
  expect(fallback).toMatchObject({ registryMode: "off", fallback: "legacy-panes" });
  expect(fallback.capabilities).toContainEqual(expect.objectContaining({ id: "deck", legacy: true, scope: "session" }));
  expect(fallback.count).toBe(fallback.capabilities.length);
  set("MAXMA_CAPABILITY_REGISTRY", "shadow");
  const { registryMode, shadow, ...baseline } = await get();
  expect(registryMode).toBe("shadow");
  expect(shadow).toEqual({ count: baseline.count });
  set("MAXMA_CAPABILITY_REGISTRY", "on");
  expect(await get()).toEqual(baseline);
});

test("diagnostics gates only reads", async () => {
  fresh();
  const app = createDiagnosticsRoutes();
  const endpoints = ["error-log", "error-log/text", "logs"];
  set("MAXMA_RUNTIME_DIAGNOSTICS", "off");
  for (const endpoint of endpoints) {
    const res = await app.request(`/api/diagnostics/${endpoint}`);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: { code: "RUNTIME_DIAGNOSTICS_DISABLED" } });
  }
  set("MAXMA_RUNTIME_DIAGNOSTICS", "on");
  for (const endpoint of endpoints) expect((await app.request(`/api/diagnostics/${endpoint}`)).status).toBe(200);
});

test("document receipts correlate saves and conflicts without rebroadcasting exact retries", async () => {
  fresh();
  const events: unknown[] = [];
  const app = createDocumentRoutes({ hasLiveSession: () => true, onDocumentSaved: (_, __, event) => events.push(event) });
  const write = (revision: number, baseRevision: number | null) => app.fetch(new Request(`http://localhost/api/docs/canvas?session_id=${sid}`, {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ runId: "external-run", revision, baseRevision, payload: { title: "Canvas", elements: [] } }),
  }), { server: { requestIP: () => ({ address: "127.0.0.1" }) } });
  const first = await write(2, null);
  expect(first.status).toBe(200);
  const { receipt } = (await first.json()) as { receipt: { runId: string; objectId: string; [key: string]: any } };
  expect(receipt).toMatchObject({ runId: "external-run", changed: true, sourceRefs: [], object: expect.any(Object) });
  expect(events).toEqual([expect.objectContaining({ request_id: receipt.runId, runId: receipt.runId, objectId: receipt.objectId, revision: 2 })]);
  const retry = await write(2, null);
  expect(retry.status).toBe(200);
  expect(await retry.json()).toMatchObject({ receipt: { changed: false } });
  const stale = await write(1, 2);
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ ok: false, error: { code: "DOCUMENT_CONFLICT", currentRevision: 2 },
    receipt: { objectId: receipt.objectId, revision: 2, conflict: { currentRevision: 2, reason: "stale_revision" } } });
  expect(events).toHaveLength(1);
});

test("canvas WS duplicate leaves revision unchanged and a stale base returns a correlated conflict", async () => {
  fresh();
  const events: unknown[] = [];
  const replies: unknown[] = [];
  const hub = { sessions: new Map(), broadcast: (_: string, message: unknown) => events.push(message) } as unknown as Parameters<typeof handleChatMessage>[0];
  const ws = { data: { sessionId: sid }, send: (message: string) => replies.push(JSON.parse(message)) } as unknown as Parameters<typeof handleChatMessage>[1];
  const patch = (payload: object) => handleChatMessage(hub, ws, JSON.stringify({ type: "canvas_project_patch", payload }));
  const project = { artboard: {}, elements: [], updatedAt: 10 };
  patch({ project });
  patch({ project });
  expect(loadDocument(sid, "canvas")?.revision).toBe(0);
  expect(events).toEqual([{ type: "canvas_project_patch", payload: { request_id: "", runId: expect.any(String), objectId: `canvas:${sid}`, project, revision: 0 } }]);
  patch({ request_id: "edit", base_updated_at: 9, project: { ...project, updatedAt: 11 } });
  expect(replies).toEqual([{ type: "canvas_sync_conflict", payload: { request_id: "edit", runId: "edit", current_revision: 0, reason: "conflict" } }]);
  expect(events).toHaveLength(1);
  expect(loadDocument(sid, "canvas")?.revision).toBe(0);
  const { openAgentStoreDb } = await import("../../bun-sidecar/src/store/agent-store");
  const stmt = openAgentStoreDb().prepare("SELECT COUNT(*) AS n FROM object_event_dedup WHERE session_id=?");
  try {
    expect((stmt.get(sid) as { n: number }).n).toBe(0);
  } finally {
    stmt.finalize();
  }
  patch({ request_id: "edit", project: { ...project, updatedAt: 12 } });
  expect(events).toHaveLength(2);
  expect(replies).toHaveLength(1);
});
