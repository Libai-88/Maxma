import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capabilityRegistryMode } from "../src/kernel/capability-registry";
import { addMaterial, closeAgentStoreDbs, findMaterialBySource, getMaterial, listMaterials, loadSessionDeck, openAgentStoreDb, saveDeckSnapshot } from "../src/store/agent-store";
import { docSourceMode, loadDeckDocument, loadDocument, saveDocument } from "../src/store/doc-store";
import { claimEvent, deleteObject, getObject, getObjectLink, graphMode, readThroughObject, readThroughObjects } from "../src/store/object-store";
import { listAgentRuns } from "../src/store/run-store";
import { capabilityGetTool, capabilityListTool } from "../src/tools/capability-tools";
import type { MaxmaToolResult } from "../src/tools/descriptor";

const envKeys = ["MAXMA_DATA_DIR", "MAXMA_AGENT_STORE_DB", "MAXMA_DOC_STORE", "MAXMA_DOC_SOURCE", "MAXMA_OBJECT_GRAPH", "MAXMA_CAPABILITY_REGISTRY"];
let originalEnv: Map<string, string | undefined>;
let directory: string;
let dbPath: string;

beforeEach(() => {
  closeAgentStoreDbs();
  originalEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
  for (const key of envKeys) delete process.env[key];
  directory = mkdtempSync(join(tmpdir(), "maxma-migration-switches-"));
  dbPath = join(directory, "agent-store.db");
  process.env.MAXMA_DATA_DIR = directory;
  process.env.MAXMA_AGENT_STORE_DB = dbPath;
  process.env.MAXMA_OBJECT_GRAPH = "off";
});

afterEach(() => {
  closeAgentStoreDbs();
  for (const [key, value] of originalEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

test("upgrades an existing agent database in place and preserves legacy rows across sessions", () => {
  const legacy = new Database(dbPath);
  try {
    legacy.exec(`
      CREATE TABLE materials (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, kind TEXT NOT NULL,
        title TEXT NOT NULL, summary TEXT NOT NULL, source TEXT NOT NULL, content TEXT NOT NULL,
        bytes INTEGER NOT NULL, created_at INTEGER NOT NULL);
      INSERT INTO materials VALUES
        ('web','old','text','Web','Summary','https://WWW.Example.test/report/?z=9&utm_source=mail&a=1#part','body',4,1),
        ('local','old','text','Local','','notes.txt','notes',5,2),
        ('other','other','text','Other','','http://example.test/report?a=1&z=9','other',5,3);
      CREATE TABLE objects (id TEXT PRIMARY KEY, session_id TEXT, kind TEXT NOT NULL, title TEXT NOT NULL,
        summary TEXT NOT NULL, source_ref TEXT, metadata TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      INSERT INTO objects VALUES
        ('old-obj','old','material','Old object','Old summary',NULL,'{}',1,2),
        ('old-peer','old','file','Peer','',NULL,'{}',2,3),
        ('other-obj','other','file','Other object','',NULL,'{}',3,4);
      CREATE TABLE object_links (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, from_object_id TEXT NOT NULL,
        to_object_id TEXT NOT NULL, kind TEXT NOT NULL, metadata TEXT NOT NULL, created_at INTEGER NOT NULL);
      INSERT INTO object_links VALUES ('old-link','old','old-obj','old-peer','related_to','{}',4);
      CREATE TABLE agent_runs (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, state TEXT NOT NULL, title TEXT NOT NULL,
        summary TEXT NOT NULL, input_ref TEXT, output_ref TEXT, error TEXT, created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER);
      INSERT INTO agent_runs VALUES
        ('old-run','old','succeeded','Old run','Done',NULL,'old-output',NULL,1,4,2,4),
        ('other-run','other','running','Other run','Working',NULL,NULL,NULL,3,5,5,NULL);
      CREATE TABLE object_event_dedup (event_id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL);
      INSERT INTO object_event_dedup VALUES ('legacy-ev-1',42);
    `);
  } finally {
    legacy.close();
  }

  const db = openAgentStoreDb();
  expect(existsSync(dbPath)).toBe(true);
  expect(listMaterials("old").map(({ id }) => id)).toEqual(["local", "web"]);
  expect(getMaterial("web", "old")).toMatchObject({ content: "body", summary: "Summary" });
  expect(getMaterial("local", "old")).toMatchObject({ content: "notes", source: "notes.txt" });
  expect(getMaterial("other", "other")).toMatchObject({ content: "other" });
  expect(db.query("SELECT id, source_key FROM materials ORDER BY id").all()).toEqual([
    { id: "local", source_key: "" },
    { id: "other", source_key: "example.test/report?a=1&z=9" },
    { id: "web", source_key: "example.test/report?a=1&z=9" },
  ]);
  const normalizedUrl = "http://example.test/report?a=1&z=9";
  expect(findMaterialBySource("old", normalizedUrl, "text")?.id).toBe("web");
  expect(findMaterialBySource("other", normalizedUrl, "text")?.id).toBe("other");

  expect(getObject("old-obj")).toMatchObject({ sessionId: "old", title: "Old object", type: "material", revision: 0, createdBy: "system" });
  expect(getObject("old-peer")).toMatchObject({ sessionId: "old", title: "Peer" });
  expect(getObject("other-obj")).toMatchObject({ sessionId: "other", title: "Other object" });
  expect(getObjectLink("old-link")).toMatchObject({ sessionId: "old", fromId: "old-obj", toId: "old-peer", fromType: "file", toType: "file" });
  expect(listAgentRuns("old")).toEqual([expect.objectContaining({ id: "old-run", runId: "old-run", state: "succeeded", kind: "task", outputRef: "old-output", materialIds: [], objectIds: [], receipt: null })]);
  expect(listAgentRuns("other")).toEqual([expect.objectContaining({ id: "other-run", state: "running", title: "Other run" })]);

  for (const [table, added] of Object.entries({
    objects: ["project_id", "type", "revision", "created_by", "status"],
    object_links: ["from_type", "to_type", "run_id"],
    agent_runs: ["kind", "material_ids", "object_ids", "receipt_json", "run_id"],
    object_event_dedup: ["session_id"],
  })) {
    const columns = db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all();
    expect(columns.map(({ name }) => name)).toEqual(expect.arrayContaining(added));
  }
  expect(claimEvent("legacy-ev-1", "")).toBe(false);
  expect(claimEvent("legacy-ev-1", "old")).toBe(true);
  expect(claimEvent("legacy-ev-1", "old")).toBe(false);
  expect(claimEvent("legacy-ev-1", "other")).toBe(true);
  expect(db.query("SELECT * FROM object_event_dedup WHERE session_id=''").get()).toEqual({ event_id: "legacy-ev-1", session_id: "", applied_at: 42 });
});

const legacyDeck = { id: "legacy-deck", title: "Legacy deck", revision: 8, updatedAt: 123 };

test.each([undefined, "dual"])("deck writes and on-demand backfill in document mode %s", (mode) => {
  if (mode !== undefined) process.env.MAXMA_DOC_SOURCE = mode;
  expect(docSourceMode()).toBe("dual");
  const payload = { title: "Docs only" };
  expect(saveDocument({ sessionId: "docs-only", kind: "deck", payload }).saved).toBe(true);
  expect(loadDocument("docs-only", "deck")?.payload).toEqual(payload);
  expect(loadSessionDeck("docs-only")).toBeNull();

  expect(saveDeckSnapshot("legacy-only", legacyDeck).saved).toBe(true);
  expect(loadDocument("legacy-only", "deck")).toBeNull();
  expect(loadDeckDocument("legacy-only")).toMatchObject({ revision: 8, payload: legacyDeck });
  expect(loadDocument("legacy-only", "deck")).toEqual(loadDeckDocument("legacy-only"));
  expect(loadSessionDeck("legacy-only")?.deck).toEqual(legacyDeck);
});

test("legacy document mode round-trips decks without writing docs", () => {
  process.env.MAXMA_DOC_SOURCE = "legacy";
  expect(docSourceMode()).toBe("legacy");
  const result = saveDocument({ sessionId: "legacy", kind: "deck", revision: 2, payload: { title: "Legacy" } });
  expect(result.saved).toBe(true);
  expect(loadSessionDeck("legacy")?.deck).toEqual({ id: "deck:legacy", title: "Legacy", revision: 2 });
  if (!result.document) throw new Error("Expected a saved legacy document");
  expect(loadDocument("legacy", "deck")).toEqual(result.document);
  expect(loadDeckDocument("legacy")).toEqual(result.document);
  expect(openAgentStoreDb().query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='docs'").get()).toBeNull();
});

test("unified document mode ignores legacy decks and does not backfill them", () => {
  process.env.MAXMA_DOC_SOURCE = "unified";
  expect(docSourceMode()).toBe("unified");
  expect(saveDeckSnapshot("legacy-only", legacyDeck).saved).toBe(true);
  expect(loadDeckDocument("legacy-only")).toBeNull();
  expect(loadDocument("legacy-only", "deck")).toBeNull();
  expect(loadSessionDeck("legacy-only")?.deck).toEqual(legacyDeck);
  const result = saveDocument({ sessionId: "docs-only", kind: "deck", payload: { title: "Unified" } });
  expect(result.saved).toBe(true);
  if (!result.document) throw new Error("Expected a saved unified document");
  expect(loadDeckDocument("docs-only")).toEqual(result.document);
  expect(loadSessionDeck("docs-only")).toBeNull();
});

test("disabled document store neither returns nor writes deck documents", () => {
  expect(saveDeckSnapshot("disabled", legacyDeck).saved).toBe(true);
  process.env.MAXMA_DOC_STORE = "off";
  expect(loadDeckDocument("disabled")).toBeNull();
  expect(loadDocument("disabled", "deck")).toBeNull();
  expect(saveDocument({ sessionId: "disabled", kind: "deck", payload: { title: "Blocked" } })).toEqual({ saved: false, reason: "disabled" });
  expect(loadSessionDeck("disabled")?.deck).toEqual(legacyDeck);
});

test.each(["shadow", "on"])("graph %s falls back on schema errors without reviving tombstoned objects", (mode) => {
  process.env.MAXMA_OBJECT_GRAPH = mode;
  expect(graphMode()).toBe(mode);
  const sessionId = "graph";
  const material = addMaterial({ sessionId, kind: "text", title: "Material", content: "text" });
  const removed = addMaterial({ sessionId, kind: "text", title: "Tombstoned", content: "text" });
  const other = addMaterial({ sessionId: "other", kind: "text", title: "Other", content: "text" });
  expect(saveDeckSnapshot(sessionId, legacyDeck).saved).toBe(true);
  expect(saveDocument({ sessionId, kind: "canvas", payload: { title: "Canvas" } }).saved).toBe(true);
  expect(deleteObject(removed.id, sessionId)).toBe(true);
  expect(getMaterial(removed.id, sessionId)).not.toBeNull();

  const db = openAgentStoreDb();
  db.exec("DROP INDEX idx_objects_session_updated; ALTER TABLE objects RENAME TO broken_objects; CREATE TABLE objects (id TEXT PRIMARY KEY)");
  expect(() => getObject(material.id)).toThrow();
  const expected = [
    { id: material.id, title: "Material", type: "material", metadata: { legacy: true, source: "materials" } },
    { id: legacyDeck.id, title: "Legacy deck", type: "deck", metadata: { legacy: true, source: "decks" } },
    { id: "canvas:graph", title: "Canvas", type: "canvas", metadata: { legacy: true, source: "docs" } },
  ];
  for (const item of expected) expect(readThroughObject(sessionId, item.id)).toMatchObject(item);
  expect(readThroughObject(sessionId, removed.id)).toBeNull();
  expect(readThroughObject(sessionId, other.id)).toBeNull();
  const list = readThroughObjects(sessionId);
  expect(list).toHaveLength(expected.length);
  expect(list).toEqual(expect.arrayContaining(expected.map((item) => expect.objectContaining({
    ...item, metadata: expect.objectContaining(item.metadata),
  }))));
});

function jsonBody(result: MaxmaToolResult): Record<string, unknown> {
  const block = result.content[0];
  if (block?.type !== "text") throw new Error("Expected a JSON text result");
  return JSON.parse(block.text);
}

test("registry off serves the legacy tool catalog and tool details", async () => {
  process.env.MAXMA_CAPABILITY_REGISTRY = "off";
  const legacy = { ok: true, registryMode: "off", source: "legacy-tool-catalog" };
  expect(capabilityRegistryMode()).toBe("off");
  const list = jsonBody(await capabilityListTool().execute("list", {}));
  expect(list).toMatchObject(legacy);
  expect(list).not.toHaveProperty("capabilities");
  expect(list.tools).toEqual(expect.arrayContaining([expect.objectContaining({ name: "material_list" })]));
  expect(jsonBody(await capabilityGetTool().execute("get", { capabilityId: "material_list" }))).toMatchObject({ ...legacy, name: "material_list" });
});

test.each(["shadow", "on", undefined])("registry %s returns capabilities with shadow diagnostics only in shadow mode", async (mode) => {
  if (mode !== undefined) process.env.MAXMA_CAPABILITY_REGISTRY = mode;
  expect(capabilityRegistryMode()).toBe(mode ?? "on");
  const list = jsonBody(await capabilityListTool().execute("list", { query: "material_list" }));
  const get = jsonBody(await capabilityGetTool().execute("get", { capabilityId: "material_list" }));
  expect(list).toMatchObject({ ok: true, capabilities: [expect.objectContaining({ tools: expect.arrayContaining(["material_list"]) })] });
  expect(get).toMatchObject({ ok: true, requestedTool: { name: "material_list" } });
  if (mode === "shadow") {
    expect(list.shadow).toMatchObject({ comparedTools: expect.any(Number), matchesLegacySpec: expect.any(Boolean) });
    expect(get.shadow).toEqual(list.shadow);
  } else {
    expect(list).not.toHaveProperty("shadow");
    expect(get).not.toHaveProperty("shadow");
  }
});
