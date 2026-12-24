import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeAgentStoreDbs } from "../../bun-sidecar/src/store/agent-store";
import { closeSharedConnections } from "../src/db/core";
import { createRuntimeRoutes } from "../src/routes/runtime";
import { RuntimeCommandEntry } from "../src/services/runtime-entry";
import { SessionRuntimeRegistry } from "../src/services/session-runtime";
import { workbenchPresenceStore } from "../src/services/workbench-presence";
import { cleanupSessionData } from "../src/services/session-cleanup";

const sid = "0123456789abcdef0123456789abcdef";
let dir: string;
let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "maxma-presence-"));
  savedEnv = {
    MAXMA_DATA_DIR: process.env.MAXMA_DATA_DIR,
    MAXMA_AGENT_STORE_DB: process.env.MAXMA_AGENT_STORE_DB,
    MAXMA_OBJECT_GRAPH: process.env.MAXMA_OBJECT_GRAPH,
    MAXMA_PRESENCE_TTL_MS: process.env.MAXMA_PRESENCE_TTL_MS,
  };
  process.env.MAXMA_DATA_DIR = dir;
  process.env.MAXMA_AGENT_STORE_DB = join(dir, "store.db");
  process.env.MAXMA_OBJECT_GRAPH = "off";
  delete process.env.MAXMA_PRESENCE_TTL_MS;
  workbenchPresenceStore.clear(sid);
});

afterEach(() => {
  closeAgentStoreDbs();
  closeSharedConnections();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

function buildApp() {
  const sessions = new Map();
  const registry = new SessionRuntimeRegistry(sessions as never);
  const entry = new RuntimeCommandEntry({
    sessions: sessions as never,
    callRpc: async (method) => method === "get_session_state" ? { ok: true, result: { model: "m-test", isIdle: true } } : { ok: true, result: {} },
    broadcast: () => {},
    runtimeRegistry: registry,
  });
  return { app: createRuntimeRoutes({ sessions: sessions as never, registry, ensureLiveSession: async () => ({ ok: true }), entry }), entry, registry };
}

test("PUT presence -> session_state command & GET /state expose objectId/selectedIds with clamps", async () => {
  const { app, entry } = buildApp();
  const res = await app.request(`/api/runtime/${sid}/presence`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pane: "deck", objectId: `deck:${sid}`, selectedIds: Array.from({ length: 60 }, (_, i) => `s${i}`), selectionText: "字".repeat(600) }),
  });
  expect(res.status).toBe(200);
  const putBody = await res.json() as { ok: boolean; presence: { selectedIds: string[]; selectionText: string } };
  expect(putBody.ok).toBe(true);
  expect(putBody.presence.selectedIds).toHaveLength(50);
  expect(putBody.presence.selectionText).toHaveLength(500);

  const stateRes = await app.request(`/api/runtime/${sid}/state`);
  expect(stateRes.status).toBe(200);
  const stateBody = await stateRes.json() as { state: { presence?: { objectId?: string } } };
  expect(stateBody.state.presence?.objectId).toBe(`deck:${sid}`);
  expect(entry.getPresence(sid)?.pane).toBe("deck");
});

test("presence expires after TTL and is cleared on session cleanup and registry.clear", async () => {
  process.env.MAXMA_PRESENCE_TTL_MS = "100";
  const { app, registry } = buildApp();
  await app.request(`/api/runtime/${sid}/presence`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pane: "canvas", selectedIds: ["el-1"] }),
  });
  expect(workbenchPresenceStore.get(sid)?.pane).toBe("canvas");
  await new Promise((resolve) => setTimeout(resolve, 130));
  expect(workbenchPresenceStore.get(sid)).toBeNull();
  expect(entryStatePresence(await (await app.request(`/api/runtime/${sid}/state`)).json())).toBeUndefined();

  await app.request(`/api/runtime/${sid}/presence`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pane: "deck" }),
  });
  registry.clear(sid);
  expect(workbenchPresenceStore.get(sid)).toBeNull();

  await app.request(`/api/runtime/${sid}/presence`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pane: "deck" }),
  });
  cleanupSessionData(sid);
  expect(workbenchPresenceStore.get(sid)).toBeNull();
});

function entryStatePresence(body: unknown): unknown {
  return ((body as { state?: Record<string, unknown> }).state ?? {}).presence;
}
