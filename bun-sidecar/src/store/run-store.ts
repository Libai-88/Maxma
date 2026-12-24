import { randomUUID } from "node:crypto";
import { openAgentStoreDb } from "./agent-store";
import type { AgentRun, AgentRunKind, AgentRunState, CreateAgentRunInput, UpdateAgentRunInput } from "../contracts/agent-run";
import { canTransitionRun } from "../contracts/agent-run";
import { sqliteAll, sqliteGet } from "./sqlite-statements";

export function toolRunId(sessionId: string, callId: string): string {
  return `chat:${encodeURIComponent(sessionId)}:${encodeURIComponent(callId)}`;
}

function ensureSchema(): void {
  const db = openAgentStoreDb();
  db.exec(`CREATE TABLE IF NOT EXISTS agent_runs (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, state TEXT NOT NULL, title TEXT NOT NULL,
    summary TEXT NOT NULL, input_ref TEXT, output_ref TEXT, error TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, started_at INTEGER, finished_at,
    kind TEXT NOT NULL DEFAULT 'task', material_ids TEXT NOT NULL DEFAULT '[]', object_ids TEXT NOT NULL DEFAULT '[]', receipt_json TEXT, run_id TEXT
  ); CREATE INDEX IF NOT EXISTS idx_agent_runs_session ON agent_runs(session_id, updated_at DESC);`);
  const columns = sqliteAll<{ name?: string }>(db, "PRAGMA table_info(agent_runs)");
  const names = new Set(columns.map((column) => column.name));
  if (!names.has("kind")) db.exec("ALTER TABLE agent_runs ADD COLUMN kind TEXT NOT NULL DEFAULT 'task'");
  if (!names.has("material_ids")) db.exec("ALTER TABLE agent_runs ADD COLUMN material_ids TEXT NOT NULL DEFAULT '[]'");
  if (!names.has("object_ids")) db.exec("ALTER TABLE agent_runs ADD COLUMN object_ids TEXT NOT NULL DEFAULT '[]'");
  if (!names.has("receipt_json")) db.exec("ALTER TABLE agent_runs ADD COLUMN receipt_json TEXT");
  if (!names.has("run_id")) db.exec("ALTER TABLE agent_runs ADD COLUMN run_id TEXT");
}

function ids(value: unknown): string[] {
  if (typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? [...new Set(parsed.filter((item): item is string => typeof item === "string" && Boolean(item.trim())))].slice(0, 50) : [];
  } catch { return []; }
}

function receipt(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch { return null; }
}

function rowToRun(row: Record<string, unknown> | null): AgentRun | null {
  if (!row || typeof row.id !== "string") return null;
  const state = row.state as AgentRunState;
  return {
    id: row.id,
    runId: typeof row.run_id === "string" ? row.run_id : row.id,
    sessionId: String(row.session_id ?? ""),
    kind: (typeof row.kind === "string" ? row.kind : "task") as AgentRunKind,
    state,
    status: state,
    title: String(row.title ?? ""),
    summary: String(row.summary ?? ""),
    inputRef: typeof row.input_ref === "string" ? row.input_ref : null,
    outputRef: typeof row.output_ref === "string" ? row.output_ref : null,
    error: typeof row.error === "string" ? row.error : null,
    materialIds: ids(row.material_ids),
    objectIds: ids(row.object_ids),
    receipt: receipt(row.receipt_json),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
    startedAt: typeof row.started_at === "number" ? row.started_at : null,
    finishedAt: typeof row.finished_at === "number" ? row.finished_at : null,
  };
}

export function createAgentRun(input: CreateAgentRunInput): AgentRun {
  if (!input.sessionId) throw new Error("Run sessionId is required");
  ensureSchema();
  const now = Date.now();
  const id = input.runId?.trim() || input.id?.trim() || `run_${randomUUID()}`;
  openAgentStoreDb().run(`INSERT INTO agent_runs
    (id, session_id, state, title, summary, input_ref, output_ref, error, created_at, updated_at, started_at, finished_at, kind, material_ids, object_ids, receipt_json, run_id)
    VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, input.sessionId, input.state ?? "queued", input.title?.trim().slice(0, 240) || "Agent run", input.summary?.trim().slice(0, 1200) || "",
      input.inputRef ?? null, now, now, input.state === "running" ? now : null, input.state && ["succeeded", "failed", "cancelled"].includes(input.state) ? now : null,
      input.kind ?? "task", JSON.stringify(input.materialIds ?? []), JSON.stringify(input.objectIds ?? []), input.receipt ? JSON.stringify(input.receipt) : null, input.runId?.trim() || id]);
  return getAgentRun(id)!;
}

export function getAgentRun(id: string): AgentRun | null {
  ensureSchema();
  return rowToRun(sqliteGet(openAgentStoreDb(), "SELECT * FROM agent_runs WHERE id=?", id));
}

export function listAgentRuns(sessionId: string, limit = 20): AgentRun[] {
  ensureSchema();
  const rows = sqliteAll(openAgentStoreDb(), "SELECT * FROM agent_runs WHERE session_id=? ORDER BY updated_at DESC, id DESC LIMIT ?", sessionId, Math.max(1, Math.min(50, Math.floor(limit))));
  return rows.map(rowToRun).filter((run): run is AgentRun => Boolean(run));
}

export function updateAgentRun(id: string, update: UpdateAgentRunInput, sessionId?: string): AgentRun {
  ensureSchema();
  const db = openAgentStoreDb();
  const row = sqliteGet(db, "SELECT * FROM agent_runs WHERE id=?", id);
  if (!row) throw new Error(`Run not found: ${id}`);
  if (sessionId !== undefined && row.session_id !== sessionId) throw new Error("Run session mismatch");
  const current = row.state as AgentRunState;
  const target = update.status ?? update.state ?? current;
  if (!canTransitionRun(current, target)) throw new Error(`Invalid run transition: ${current} -> ${target}`);
  const now = Date.now();
  const startedAt = target === "running" ? (typeof row.started_at === "number" ? row.started_at : now) : row.started_at;
  const finished = ["succeeded", "failed", "cancelled"].includes(target);
  const finishedAt = finished ? (typeof row.finished_at === "number" ? row.finished_at : now) : row.finished_at;
  const materialIds = update.materialIds === undefined ? ids(row.material_ids) : [...new Set(update.materialIds.filter((id): id is string => typeof id === "string" && Boolean(id.trim())))].slice(0, 50);
  const objectIds = update.objectIds === undefined ? ids(row.object_ids) : [...new Set(update.objectIds.filter((id): id is string => typeof id === "string" && Boolean(id.trim())))].slice(0, 50);
  const runReceipt = update.receipt === undefined ? receipt(row.receipt_json) : update.receipt;
  const summary = update.summary ?? String(row.summary ?? "");
  const outputRef = update.outputRef === undefined ? (typeof row.output_ref === "string" ? row.output_ref : null) : update.outputRef;
  const error = update.error === undefined ? (typeof row.error === "string" ? row.error : null) : update.error;
  db.run(`UPDATE agent_runs SET state=?, summary=?, output_ref=?, error=?, updated_at=?, started_at=?, finished_at=?, material_ids=?, object_ids=?, receipt_json=? WHERE id=?`,
    [target, summary, outputRef, error, now, startedAt as number | null, finishedAt as number | null,
      JSON.stringify(materialIds), JSON.stringify(objectIds), runReceipt ? JSON.stringify(runReceipt) : null, id]);
  return getAgentRun(id)!;
}

export function cancelSessionActiveRuns(sessionId: string): number {
  if (!sessionId) return 0;
  ensureSchema();
  const now = Date.now();
  return Number(openAgentStoreDb().run(`UPDATE agent_runs SET state='cancelled', finished_at=?, updated_at=?
    WHERE session_id=? AND state IN ('queued','running','waiting_network','waiting_user','committing')`,
  [now, now, sessionId]).changes ?? 0);
}

export function deleteSessionRuns(sessionId: string): number {
  ensureSchema();
  return Number(openAgentStoreDb().run("DELETE FROM agent_runs WHERE session_id=?", [sessionId]).changes ?? 0);
}
