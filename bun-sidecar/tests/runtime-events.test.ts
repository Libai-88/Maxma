import { expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeAgentStoreDbs, openAgentStoreDb } from "../src/store/agent-store";
import { replayRuntimeEvent } from "../src/runtime/runtime-events";
import { getObject } from "../src/store/object-store";
import { createAgentRun, getAgentRun } from "../src/store/run-store";

let dir: string;
let originalDb: string | undefined;
let originalGraph: string | undefined;
beforeEach(() => {
  originalDb = process.env.MAXMA_AGENT_STORE_DB;
  originalGraph = process.env.MAXMA_OBJECT_GRAPH;
  closeAgentStoreDbs();
  dir = mkdtempSync(join(tmpdir(), "maxma-events-"));
  process.env.MAXMA_AGENT_STORE_DB = join(dir, "store.db");
  delete process.env.MAXMA_OBJECT_GRAPH;
});
afterEach(() => {
  closeAgentStoreDbs();
  if (originalDb === undefined) delete process.env.MAXMA_AGENT_STORE_DB; else process.env.MAXMA_AGENT_STORE_DB = originalDb;
  if (originalGraph === undefined) delete process.env.MAXMA_OBJECT_GRAPH; else process.env.MAXMA_OBJECT_GRAPH = originalGraph;
  rmSync(dir, { recursive: true, force: true });
});

test("events deduplicate persistently by session after database reload", () => {
  const event = { id: "event-1", type: "object.upsert" as const, sessionId: "s", object: { id: "obj", type: "deck" as const } };
  expect(replayRuntimeEvent(event)).toEqual({ applied: true, duplicate: false });
  closeAgentStoreDbs();
  expect(replayRuntimeEvent(event)).toEqual({ applied: false, duplicate: true });
  expect(replayRuntimeEvent({ ...event, sessionId: "other", object: { ...event.object, id: "other-obj" } })).toEqual({ applied: true, duplicate: false });
  expect(getObject("obj")?.sessionId).toBe("s");
});

test("run replay validates session ownership and rolls back failed claims", () => {
  const run = createAgentRun({ id: "run-a", runId: "call-a", sessionId: "s" });
  const event = { id: "run-event", type: "run.update" as const, sessionId: "other", runId: run.id, update: { state: "running" as const } };
  expect(() => replayRuntimeEvent(event)).toThrow("Run session mismatch");
  expect(openAgentStoreDb().query("SELECT COUNT(*) AS count FROM object_event_dedup WHERE event_id='run-event'").get()).toEqual({ count: 0 });
  expect(getAgentRun(run.id)?.state).toBe("queued");
  expect(replayRuntimeEvent({ ...event, sessionId: "s" })).toEqual({ applied: true, duplicate: false });
  expect(getAgentRun(run.id)?.state).toBe("running");
});

test("failed replay rolls back claim so corrected retry succeeds", () => {
  const event = { id: "retry", type: "object.link" as const, sessionId: "s", link: { sessionId: "s", fromId: "a", toId: "b", relation: "uses_material" as const } };
  expect(() => replayRuntimeEvent(event)).toThrow();
  expect(openAgentStoreDb().query("SELECT COUNT(*) AS count FROM object_event_dedup WHERE event_id='retry'").get()).toEqual({ count: 0 });
  for (const id of ["a", "b"]) replayRuntimeEvent({ id, type: "object.upsert", sessionId: "s", object: { id, type: "material" } });
  expect(replayRuntimeEvent(event)).toEqual({ applied: true, duplicate: false });
});
