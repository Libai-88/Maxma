import { Database } from "bun:sqlite";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { getApiDataDir } from "../app-paths";
import { dbPath } from "../db/core";
import { getErrorCollector } from "../error-collector";
import { appendAuditRecord } from "../routes/audit-log";
import { flushLogSinkSync } from "../../../bun-shared/log-sink";
import { sessionMemoryDir } from "../../../bun-sidecar/src/tools/memory";
import { clearSessionExperienceMemories } from "../../../bun-sidecar/src/tools/experience-memories";
import { canvasCommandBroker } from "../../../bun-sidecar/src/tools/canvas-broker";
import { deckCommandBroker } from "../../../bun-sidecar/src/tools/deck-broker";
import { deleteSessionDeckSnapshots, deleteSessionMaterials, openAgentStoreDb } from "../../../bun-sidecar/src/store/agent-store";
import { deleteSessionEvidence } from "../../../bun-sidecar/src/evidence/store";
import { deleteSessionDocuments } from "../../../bun-sidecar/src/store/doc-store";
import { deleteSessionObjects, forgetSessionEvents } from "../../../bun-sidecar/src/store/object-store";
import { deleteSessionRuns } from "../../../bun-sidecar/src/store/run-store";
import { runRegistry } from "../../../bun-sidecar/src/runtime/run-registry";
import { clearMaterialResearch } from "../../../bun-sidecar/src/tools/material-research-ledger";
import { cancelSessionMaterialJobs } from "../../../bun-sidecar/src/tools/session-material-jobs";
import { clearResearchLedger } from "../../../bun-sidecar/src/tools/web-ledger";
import { workbenchPresenceStore } from "./workbench-presence";
import { getExistingSessionWorkerRunner } from "./session-worker-runner";

export interface SessionCleanupResult {
  sessionId: string;
  materials: number;
  decks: number;
  documents: number;
  objects: number;
  runs: number;
  events: number;
  errors: string[];
}

function hasTable(db: Database, name: string): boolean {
  return Boolean(db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function withExistingDb(file: string, action: (db: Database) => void): void {
  if (!existsSync(file)) return;
  const db = new Database(file, { readwrite: true, create: false });
  try {
    db.exec("PRAGMA busy_timeout=5000");
    action(db);
  } finally {
    db.close();
  }
}

function deleteAnnotations(file: string, sessionId: string): void {
  withExistingDb(file, (db) => db.transaction(() => {
    if (!hasTable(db, "annotation_threads")) return;
    if (hasTable(db, "annotation_messages")) db.run("DELETE FROM annotation_messages WHERE thread_id IN (SELECT id FROM annotation_threads WHERE session_id=?)", [sessionId]);
    db.run("DELETE FROM annotation_threads WHERE session_id=?", [sessionId]);
  })());
}

/** 清理会话数据；stepOverrides 仅供故障注入测试。 */
export function cleanupSessionData(sessionId: string, options?: { stepOverrides?: Record<string, () => number | void> }): SessionCleanupResult {
  const result: SessionCleanupResult = { sessionId, materials: 0, decks: 0, documents: 0, objects: 0, runs: 0, events: 0, errors: [] };
  const counted = {
    materials: () => deleteSessionMaterials(sessionId),
    decks: () => deleteSessionDeckSnapshots(sessionId),
    documents: () => deleteSessionDocuments(sessionId),
    objects: () => deleteSessionObjects(sessionId),
    runs: () => deleteSessionRuns(sessionId),
    events: () => forgetSessionEvents(sessionId),
  };
  const step = (name: string, action: () => number | void) => {
    try {
      return (options?.stepOverrides?.[name] ?? action)();
    } catch (error) {
      result.errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  step("cancel-jobs", () => { cancelSessionMaterialJobs(sessionId); });
  step("deck-broker", () => { deckCommandBroker.cancelSession(sessionId); });
  step("canvas-broker", () => { canvasCommandBroker.cancelSession(sessionId); });
  for (const name of Object.keys(counted) as Array<keyof typeof counted>) {
    const count = step(name, counted[name]);
    if (typeof count === "number") result[name] = count;
  }
  step("runtime", () => { runRegistry.clearSession(sessionId); });
  step("presence", () => { workbenchPresenceStore.clear(sessionId); });
  step("worker-process", () => { void getExistingSessionWorkerRunner()?.stopWorker(sessionId, "session-cleanup"); });
  step("research-ledger", () => { clearMaterialResearch(sessionId); });
  step("evidence", () => deleteSessionEvidence(sessionId));
  step("web-ledger", () => { if (sessionId) clearResearchLedger(sessionId); });
  step("annotations", () => deleteAnnotations(dbPath(), sessionId));
  step("annotations-db", () => deleteAnnotations(join(getApiDataDir(), "annotations.db"), sessionId));
  step("collab-shares", () => withExistingDb(dbPath(), (db) => {
    if (hasTable(db, "collab_shares")) db.run("UPDATE collab_shares SET revoked=1 WHERE session_id=? AND revoked=0", [sessionId]);
  }));
  step("collab-snapshots", () => withExistingDb(dbPath(), (db) => {
    if (hasTable(db, "collab_snapshots")) db.run("DELETE FROM collab_snapshots WHERE session_id=?", [sessionId]);
  }));
  step("object-links", () => {
    const db = openAgentStoreDb();
    if (hasTable(db, "object_links")) db.run("DELETE FROM object_links WHERE session_id=?", [sessionId]);
  });
  step("session-memory", () => {
    if (/^[A-Za-z0-9_-]+$/.test(sessionId)) rmSync(join(sessionMemoryDir(), `${sessionId}.jsonl`), { force: true });
  });
  step("experience-memory", () => { clearSessionExperienceMemories(sessionId); });
  if (result.errors.length) {
    const exception = result.errors.join("; ");
    try {
      getErrorCollector().addError("ERROR", "session-cleanup", `会话 ${sessionId} 清理部分失败：${exception}`, { session_id: sessionId, exception });
    } catch { /* Diagnostics must not mask cleanup results. */ }
    try {
      const now = new Date();
      const offset = -now.getTimezoneOffset();
      const pad = (value: number) => String(value).padStart(2, "0");
      const zone = `${offset >= 0 ? "+" : "-"}${pad(Math.floor(Math.abs(offset) / 60))}${pad(Math.abs(offset) % 60)}`;
      const timestamp = new Date(now.getTime() + offset * 60_000).toISOString().slice(0, 19) + zone;
      appendAuditRecord({ timestamp, epoch: Math.floor(now.getTime() / 1000), type: "session", target: "session-cleanup",
        target_id: sessionId, detail: "会话清理部分失败：" + exception.slice(0, 600), status: "error" });
      flushLogSinkSync();
    } catch { /* Audit failures must not mask cleanup results. */ }
  }
  return result;
}
