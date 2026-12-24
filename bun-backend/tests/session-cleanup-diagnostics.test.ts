import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { flushLogSinkSync } from "../../bun-shared/log-sink";
import { sessionDir } from "../../bun-sidecar/src/kernel/session-catalog";
import { addMaterial, closeAgentStoreDbs, openAgentStoreDb } from "../../bun-sidecar/src/store/agent-store";
import { loadDocument, saveDocument } from "../../bun-sidecar/src/store/doc-store";
import { getObject, putObject } from "../../bun-sidecar/src/store/object-store";
import { loadExperienceMemoriesOnce } from "../../bun-sidecar/src/tools/experience-memories";
import { sessionMemoryDir } from "../../bun-sidecar/src/tools/memory";
import { getApiDataDir } from "../src/app-paths";
import { dbPath } from "../src/db/core";
import { getErrorCollector } from "../src/error-collector";
import { createSessionsRoutes } from "../src/routes/sessions";
import { cleanupSessionData } from "../src/services/session-cleanup";

const sid = "0123456789abcdef0123456789abcdef";
const other = "other-session";
const empty = { sessionId: sid, materials: 0, decks: 0, documents: 0, objects: 0, runs: 0, events: 0, errors: [] };
let dir: string;
let db: Database;
const previous = new Map<string, string | undefined>();
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "maxma-cleanup-"));
  for (const [key, value] of Object.entries({ MAXMA_DATA_DIR: dir, MAXMA_PROJECT_ROOT: dir, MAXMA_AGENT_STORE_DB: join(dir, "store.db"), PI_CODING_AGENT_DIR: join(dir, "pi") })) {
    previous.set(key, process.env[key]);
    process.env[key] = value;
  }
  mkdirSync(getApiDataDir(), { recursive: true });
  db = new Database(dbPath());
});
afterEach(() => {
  flushLogSinkSync();
  db.close();
  closeAgentStoreDbs();
  for (const [key, value] of previous) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(dir, { recursive: true, force: true });
});

test("cleanup removes only this session's ancillary data and is reentrant", async () => {
  db.exec(`CREATE TABLE annotation_threads(id TEXT, session_id TEXT); CREATE TABLE annotation_messages(thread_id TEXT);
    CREATE TABLE collab_shares(session_id TEXT, revoked INTEGER); CREATE TABLE collab_snapshots(session_id TEXT);`);
  putObject({ id: "seed", type: "file", sessionId: other, title: "Seed" });
  const store = openAgentStoreDb();
  store.exec("PRAGMA foreign_keys=OFF");
  mkdirSync(sessionMemoryDir(), { recursive: true });
  for (const id of [sid, other]) {
    db.run("INSERT INTO annotation_threads VALUES (?,?)", [id, id]);
    db.run("INSERT INTO annotation_messages VALUES (?)", [id]);
    db.run("INSERT INTO collab_shares VALUES (?,0)", [id]);
    db.run("INSERT INTO collab_snapshots VALUES (?)", [id]);
    store.run("INSERT INTO object_links VALUES (?,?,'missing','file','also-missing','file','related',NULL,'{}',0)", [id, id]);
    writeFileSync(join(sessionMemoryDir(), `${id}.jsonl`), "");
  }
  store.exec("PRAGMA foreign_keys=ON");
  const persona = join(dir, "config", "personas", "memory.yaml");
  mkdirSync(dirname(persona), { recursive: true });
  writeFileSync(persona, 'sample:\n  description: "[演示] Use explicit source labels"\n  category: 工作流经验\n');
  for (const id of [sid, other]) {
    expect(await loadExperienceMemoriesOnce(id, "deck", "cleanup-test")).toHaveLength(1);
    expect(await loadExperienceMemoriesOnce(id, "deck", "cleanup-test")).toEqual([]);
  }
  expect(cleanupSessionData(sid)).toEqual({ ...empty, objects: 1 });
  expect(db.query("SELECT session_id FROM annotation_threads").all()).toEqual([{ session_id: other }]);
  expect(db.query("SELECT thread_id FROM annotation_messages").all()).toEqual([{ thread_id: other }]);
  expect(db.query("SELECT revoked FROM collab_shares WHERE session_id=?").get(sid)).toEqual({ revoked: 1 });
  expect(db.query("SELECT revoked FROM collab_shares WHERE session_id=?").get(other)).toEqual({ revoked: 0 });
  expect(db.query("SELECT session_id FROM collab_snapshots").all()).toEqual([{ session_id: other }]);
  expect(store.query("SELECT session_id FROM object_links").all()).toEqual([{ session_id: other }]);
  expect(existsSync(join(sessionMemoryDir(), `${sid}.jsonl`))).toBe(false);
  expect(existsSync(join(sessionMemoryDir(), `${other}.jsonl`))).toBe(true);
  expect(cleanupSessionData(sid)).toEqual(empty);
  expect(await loadExperienceMemoriesOnce(sid, "deck", "cleanup-test")).toHaveLength(1);
  expect(await loadExperienceMemoriesOnce(other, "deck", "cleanup-test")).toEqual([]);
  cleanupSessionData(sid);
  cleanupSessionData(other);
});

test("cleanup reports injected failures, completes other steps and succeeds on retry", () => {
  addMaterial({ sessionId: sid, kind: "text", title: "Material", content: "Text" });
  expect(saveDocument({ sessionId: sid, kind: "canvas", payload: { elements: [] } }).saved).toBe(true);
  putObject({ sessionId: sid, id: "file:cleanup", type: "file", title: "File" });
  const fail = () => { throw new Error("injected"); };
  const result = cleanupSessionData(sid, { stepOverrides: { materials: fail, runtime: fail, "cancel-jobs": fail } });
  expect(result.errors).toEqual(["cancel-jobs: injected", "materials: injected", "runtime: injected"]);
  expect(result.documents).toBe(1);
  expect(getObject("file:cleanup")).toBeNull();
  expect(loadDocument(sid, "canvas")).toBeNull();
  expect(getErrorCollector().getAll()).toContainEqual(expect.objectContaining({ category: "session-cleanup", session_id: sid }));
  const audit = readFileSync(join(getApiDataDir(), "audit_log.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  expect(audit).toContainEqual(expect.objectContaining({ target: "session-cleanup", target_id: sid, status: "error" }));
  expect(cleanupSessionData(sid)).toEqual({ ...empty, materials: 1 });
  expect(cleanupSessionData(sid)).toEqual(empty);
});

test("DELETE returns cleanup errors and audits the failure without failing the deletion", async () => {
  db.exec("CREATE TABLE collab_snapshots(session_id TEXT); CREATE TRIGGER fail_snapshot BEFORE DELETE ON collab_snapshots BEGIN SELECT RAISE(ABORT, 'injected snapshot failure'); END;");
  db.run("INSERT INTO collab_snapshots VALUES (?)", [sid]);
  const sessions = sessionDir();
  mkdirSync(sessions, { recursive: true });
  const file = join(sessions, `2026-01-01T10-00-00-000Z_${sid}.jsonl`);
  writeFileSync(file, JSON.stringify({ type: "session", version: 3, id: sid, timestamp: "2026-01-01T10:00:00Z", cwd: dir }) + "\n");
  const audit: unknown[][] = [];
  const app = createSessionsRoutes({ hub: { io: { send() {}, sendError() {}, sendEvent() {} }, sessions: new Map(), pendingPlans: new Map() },
    version: "test", audit: (...args: unknown[]) => { audit.push(args); } });
  const res = await app.request(`/api/sessions/${sid}`, { method: "DELETE" });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ status: "deleted", persisted: true, cleanup_errors: ["collab-snapshots: injected snapshot failure"] });
  expect(audit).toContainEqual(["session", "delete-cleanup", sid, expect.stringContaining("injected snapshot failure"), "error"]);
  expect(existsSync(file)).toBe(false);
});

test("restart-detached session without JSONL but with materials and docs is deletable and cleaned", async () => {
  addMaterial({ sessionId: sid, kind: "text", title: "重启后材料", content: "有材料但无 JSONL" });
  addMaterial({ sessionId: other, kind: "text", title: "他会话材料", content: "保留" });
  expect(saveDocument({ sessionId: sid, kind: "deck", payload: { title: "重启后演示", slides: [] } }).saved).toBe(true);
  const sessions = sessionDir();
  expect(existsSync(sessions)).toBe(false);
  const app = createSessionsRoutes({ hub: { io: { send() {}, sendError() {}, sendEvent() {} }, sessions: new Map(), pendingPlans: new Map() },
    version: "test" });
  const res = await app.request(`/api/sessions/${sid}`, { method: "DELETE" });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ status: "deleted" });
  expect(loadDocument(sid, "deck")).toBeNull();
  expect(loadDocument(sid, "canvas")).toBeNull();
  expect(openAgentStoreDb().query("SELECT count(*) AS c FROM materials WHERE session_id=?").get(sid)).toEqual({ c: 0 });
  expect(openAgentStoreDb().query("SELECT count(*) AS c FROM materials WHERE session_id=?").get(other)).toEqual({ c: 1 });
  const missing = await app.request(`/api/sessions/${"0".repeat(32)}`, { method: "DELETE" });
  expect(missing.status).toBe(404);
});
