import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addMaterial, closeAgentStoreDbs, deleteMaterial, openAgentStoreDb } from "../src/store/agent-store";
import { deleteObject, deleteSessionObjects, getObject, listObjects, putObject, putObjectLink, listObjectLinks, readThroughLegacyObjectSources, readThroughObject, readThroughObjects } from "../src/store/object-store";
import { memoryObjectAdapter, syncMaterialObject } from "../src/store/object-adapters";
import { normalizeSourceRef } from "../src/contracts/source-ref";

let dir: string;
let previous: Record<string, string | undefined>;
beforeEach(() => {
  previous = { MAXMA_AGENT_STORE_DB: process.env.MAXMA_AGENT_STORE_DB, MAXMA_OBJECT_GRAPH: process.env.MAXMA_OBJECT_GRAPH };
  closeAgentStoreDbs();
  dir = mkdtempSync(join(tmpdir(), "maxma-objects-"));
  process.env.MAXMA_AGENT_STORE_DB = join(dir, "store.db");
  delete process.env.MAXMA_OBJECT_GRAPH;
});
afterEach(() => {
  closeAgentStoreDbs();
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  rmSync(dir, { recursive: true, force: true });
});

test("plan fields persist, revision regression fails, and list clamps to 50", () => {
  putObject({ id: "a", type: "deck", sessionId: "s", revision: 2, createdBy: "agent", projectId: "p" });
  expect(getObject("a")).toMatchObject({ type: "deck", kind: "deck", revision: 2, createdBy: "agent", projectId: "p" });
  expect(() => putObject({ id: "a", type: "deck", revision: 1 })).toThrow("regression");
  expect(() => putObject({ id: "a", type: "deck", sessionId: "other", revision: 2 })).toThrow("session mismatch");
  for (let i = 0; i < 55; i++) putObject({ id: `m${i}`, type: "material", sessionId: "s" });
  expect(listObjects("s", { limit: 500 })).toHaveLength(50);
  closeAgentStoreDbs();
  expect(getObject("a")?.revision).toBe(2);
  expect(normalizeSourceRef({ kind: "url", value: "https://example.test", trust: "verified" })?.trust).toBe("verified");
});

test("links are session scoped, idempotent, and cascade", () => {
  putObject({ id: "a", type: "deck", sessionId: "s" });
  putObject({ id: "b", type: "material", sessionId: "s" });
  putObject({ id: "c", type: "material", sessionId: "other" });
  const input = { sessionId: "s", fromId: "a", toId: "b", relation: "uses_material" as const, runId: "r" };
  const first = putObjectLink(input);
  expect(putObjectLink(input).id).toBe(first.id);
  expect(first).toMatchObject({ fromType: "deck", toType: "material", relation: "uses_material", runId: "r" });
  expect(() => putObjectLink({ ...input, toId: "c" })).toThrow("session");
  expect(listObjectLinks("a", "other")).toHaveLength(0);
  expect(listObjectLinks("a", "s")).toHaveLength(1);
  deleteSessionObjects("s");
  expect(listObjectLinks("a", "s")).toHaveLength(0);
  expect(getObject("c")).not.toBeNull();
});

test("all material writes index summaries and deletion cascades without storing body", () => {
  const row = addMaterial({ sessionId: "s", kind: "text", title: "Fact", summary: "Short", content: "PRIVATE BODY" });
  expect(getObject(row.id)).toMatchObject({ type: "material", summary: "Short", sessionId: "s" });
  expect(JSON.stringify(getObject(row.id))).not.toContain("PRIVATE BODY");
  expect(syncMaterialObject(row)?.id).toBe(row.id);
  expect(deleteMaterial(row.id, "other")).toBe(false);
  expect(getObject(row.id)).not.toBeNull();
  expect(deleteMaterial(row.id, "s")).toBe(true);
  expect(getObject(row.id)).toBeNull();
});

test("graph off skips material indexing and global memory survives session cleanup", () => {
  process.env.MAXMA_OBJECT_GRAPH = "off";
  const row = addMaterial({ sessionId: "s", kind: "text", title: "off", content: "body" });
  expect(getObject(row.id)).toBeNull();
  delete process.env.MAXMA_OBJECT_GRAPH;
  memoryObjectAdapter({ id: "memory", scope: "global", sessionId: "s" });
  deleteSessionObjects("s");
  expect(getObject("memory")?.sessionId).toBeNull();
});

test("legacy read-through returns pre-indexed sources without writing graph rows", () => {
  process.env.MAXMA_OBJECT_GRAPH = "off";
  const row = addMaterial({ sessionId: "legacy-s", kind: "text", title: "Old material", content: "private" });
  process.env.MAXMA_OBJECT_GRAPH = "shadow";
  const rows = readThroughObjects("legacy-s");
  expect(rows).toContainEqual(expect.objectContaining({ id: row.id, type: "material", sessionId: "legacy-s" }));
  expect(getObject(row.id)).toBeNull();
  deleteMaterial(row.id, "legacy-s");
  expect(readThroughObjects("legacy-s").some((item) => item.id === row.id)).toBe(false);
});

test("legacy read-through does not resurrect a graph tombstone", () => {
  const row = addMaterial({ sessionId: "gone", kind: "text", title: "Gone", content: "private" });
  deleteObject(row.id, "gone");
  expect(readThroughLegacyObjectSources("gone").some((item) => item.id === row.id)).toBe(false);
});

test("legacy detail reads guard missing tables and prefer canonical docs title", () => {
  const db = openAgentStoreDb();
  db.exec(`CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, kind TEXT NOT NULL, revision INTEGER NOT NULL, updated_at INTEGER NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS decks (id TEXT PRIMARY KEY, session_id TEXT, revision INTEGER NOT NULL, updated_at INTEGER NOT NULL, payload TEXT NOT NULL);`);
  db.query("INSERT INTO decks VALUES ('same','s',9,90,'{\"title\":\"snapshot title\",\"secret\":\"body\"}')").run();
  db.query("INSERT INTO docs VALUES ('same','s','deck',4,40,'{\"title\":\"canonical title\",\"secret\":\"body\"}')").run();
  expect(readThroughObject("s", "same")).toMatchObject({ id: "same", title: "canonical title", revision: 4 });
  expect(readThroughObject("other", "same")).toBeNull();
  expect(readThroughLegacyObjectSources("missing")).toEqual([]);
  expect(JSON.stringify(readThroughObject("s", "same"))).not.toContain("secret");
});

test("shadow material index failures preserve source writes", () => {
  process.env.MAXMA_OBJECT_GRAPH = "shadow";
  openAgentStoreDb().exec("CREATE TABLE objects(broken TEXT)");
  expect(() => addMaterial({ sessionId: "s", kind: "text", title: "saved", content: "body" })).not.toThrow();
});
