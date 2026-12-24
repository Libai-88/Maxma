import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addMaterial, closeAgentStoreDbs, listMaterials, openAgentStoreDb } from "../src/store/agent-store";
import { loadDocument, saveDocument } from "../src/store/doc-store";
import { deleteObject, ensureObjectStoreSchema, getObject, getObjectGraphShadowStats, graphMode, isObjectTombstoned, readThroughObject } from "../src/store/object-store";
import { documentReceipt } from "../src/tools/tool-receipt";

let dir: string;
let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  closeAgentStoreDbs();
  savedEnv = {
    MAXMA_DATA_DIR: process.env.MAXMA_DATA_DIR,
    MAXMA_AGENT_STORE_DB: process.env.MAXMA_AGENT_STORE_DB,
    MAXMA_OBJECT_GRAPH: process.env.MAXMA_OBJECT_GRAPH,
    MAXMA_DOC_STORE: process.env.MAXMA_DOC_STORE,
  };
  dir = mkdtempSync(join(tmpdir(), "maxma-graph-atomic-"));
  process.env.MAXMA_DATA_DIR = dir;
  process.env.MAXMA_AGENT_STORE_DB = join(dir, "store.db");
  process.env.MAXMA_DOC_STORE = "on";
  delete process.env.MAXMA_OBJECT_GRAPH;
});

afterEach(() => {
  closeAgentStoreDbs();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

test("graphMode defaults to on and explicit shadow/off still override", () => {
  expect(graphMode()).toBe("on");
  process.env.MAXMA_OBJECT_GRAPH = "shadow";
  expect(graphMode()).toBe("shadow");
  process.env.MAXMA_OBJECT_GRAPH = "off";
  expect(graphMode()).toBe("off");
});

test("doc save rolls back docs row when syncDocumentObject fails in projection (same transaction)", () => {
  process.env.MAXMA_OBJECT_GRAPH = "on";
  ensureObjectStoreSchema();
  const first = saveDocument({ sessionId: "s-atomic", kind: "canvas", payload: { title: "V0", elements: [] } });
  expect(first.saved).toBe(true);
  expect(first.document?.revision).toBe(0);

  openAgentStoreDb().exec(`
    CREATE TRIGGER fail_canvas_obj BEFORE INSERT ON objects
    WHEN NEW.id = 'canvas:doc-fail' OR NEW.summary = 'canvas revision 1'
    BEGIN SELECT RAISE(FAIL, 'injected object projection failure'); END;
  `);
  const failedUpdate = saveDocument({ sessionId: "s-atomic", kind: "canvas", payload: { title: "V1", elements: [{ id: "x" }] } });
  expect(failedUpdate).toMatchObject({ saved: false, reason: "object_sync_failed" });
  expect(loadDocument("s-atomic", "canvas")?.revision).toBe(0);
  expect(loadDocument("s-atomic", "canvas")?.payload.title).toBe("V0");
  expect(getObject("canvas:s-atomic")?.revision).toBe(0);

  const failedInsert = saveDocument({ id: "canvas:doc-fail", sessionId: "s-atomic", kind: "canvas", payload: { title: "New", elements: [] } });
  expect(failedInsert.saved).toBe(false);
  expect(loadDocument("s-atomic", "canvas")?.id).toBe("canvas:s-atomic");
  expect(openAgentStoreDb().query("SELECT COUNT(*) AS n FROM docs WHERE id='canvas:doc-fail'").get()).toEqual({ n: 0 });
  openAgentStoreDb().exec("DROP TRIGGER fail_canvas_obj");
});

test("graph off skips projection even when objects table is unusable and documentReceipt returns {}", () => {
  process.env.MAXMA_OBJECT_GRAPH = "off";
  openAgentStoreDb().exec("CREATE TABLE objects(broken TEXT)");
  expect(documentReceipt("s-off", "deck", { title: "T", revision: 1 })).toEqual({});
  const saved = saveDocument({ sessionId: "s-off", kind: "deck", payload: { title: "Off deck", slides: [] } });
  expect(saved.saved).toBe(true);
  expect(Number((openAgentStoreDb().query("SELECT COUNT(*) AS n FROM objects").get() as { n: number }).n)).toBe(0);
});

test("material on-mode projection failure rolls back material row; shadow keeps source write", () => {
  process.env.MAXMA_OBJECT_GRAPH = "on";
  ensureObjectStoreSchema();
  openAgentStoreDb().exec(`
    CREATE TRIGGER fail_mat_obj BEFORE INSERT ON objects
    WHEN NEW.type = 'material'
    BEGIN SELECT RAISE(FAIL, 'material projection failed'); END;
  `);
  expect(() => addMaterial({ sessionId: "s-mat", kind: "text", title: "M1", content: "body" })).toThrow();
  expect(listMaterials("s-mat")).toHaveLength(0);
  process.env.MAXMA_OBJECT_GRAPH = "shadow";
  const shadowRow = addMaterial({ sessionId: "s-mat", kind: "text", title: "M2", content: "body" });
  expect(shadowRow.id).toBeTruthy();
  expect(listMaterials("s-mat")).toHaveLength(1);
  openAgentStoreDb().exec("DROP TRIGGER fail_mat_obj");
});

test("on mode lazy-backfills legacy docs rows without resurrecting tombstones and keeps session isolation", () => {
  process.env.MAXMA_OBJECT_GRAPH = "off";
  const legacyMat = addMaterial({ sessionId: "s-back", kind: "text", title: "Legacy mat", content: "b" });
  expect(getObject(legacyMat.id)).toBeNull();
  const second = addMaterial({ sessionId: "s-back", kind: "text", title: "Pre-index", content: "b2" });
  expect(readThroughObject("s-back", second.id)).toBeNull();

  // 在 on 模式入库后删除形成 tombstone（旧源 materials 行仍在），后续读不得复活。
  process.env.MAXMA_OBJECT_GRAPH = "on";
  const doomed = addMaterial({ sessionId: "s-back", kind: "text", title: "Doomed", content: "b" });
  expect(getObject(doomed.id)).not.toBeNull();
  deleteObject(doomed.id, "s-back");
  expect(isObjectTombstoned(doomed.id, "s-back")).toBe(true);

  expect(readThroughObject("s-back", second.id)?.title).toBe("Pre-index");
  expect(getObject(second.id)?.id).toBe(second.id);
  expect(readThroughObject("s-back", doomed.id)).toBeNull();
  expect(getObject(doomed.id)).toBeNull();
  expect(readThroughObject("other-session", legacyMat.id)).toBeNull();
});

test("shadow reconciliation stats report zero mismatches for atomically indexed doc+material writes", () => {
  process.env.MAXMA_OBJECT_GRAPH = "shadow";
  const m = addMaterial({ sessionId: "s-recon", kind: "text", title: "Recon mat", content: "body" });
  const d = saveDocument({ sessionId: "s-recon", kind: "deck", payload: { title: "Recon deck", slides: [] } });
  expect(d.saved).toBe(true);
  const before = getObjectGraphShadowStats();
  expect(readThroughObject("s-recon", m.id)?.id).toBe(m.id);
  expect(readThroughObject("s-recon", d.document!.id)?.revision).toBe(d.document!.revision);
  const after = getObjectGraphShadowStats();
  expect(after.checks - before.checks).toBe(2);
  expect(after.mismatches - before.mismatches).toBe(0);
});
