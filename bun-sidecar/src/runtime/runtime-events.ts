import type { RuntimeEvent, RuntimeEventResult } from "../contracts/runtime-event";
import { openAgentStoreDb } from "../store/agent-store";
import { ensureObjectStoreSchema, putObject, putObjectLink } from "../store/object-store";
import { updateAgentRun } from "../store/run-store";

import { graphEnabled } from "./graph-mode";

export function replayRuntimeEvent(event: RuntimeEvent): RuntimeEventResult & { disabled?: true } {
  if (!graphEnabled()) return { applied: false, duplicate: false, disabled: true };
  if (!event || !event.id?.trim()) throw new Error("Runtime event id is required");
  ensureObjectStoreSchema();
  const db = openAgentStoreDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const sessionId = event.sessionId ?? "";
    const claim = db.run("INSERT OR IGNORE INTO object_event_dedup (event_id, session_id, applied_at) VALUES (?, ?, ?)",
      [event.id, sessionId, Date.now()]);
    if (Number(claim.changes ?? 0) === 0) {
      db.exec("COMMIT");
      return { applied: false, duplicate: true };
    }
    if (event.type === "object.upsert") putObject({ ...event.object, sessionId: event.object.sessionId ?? event.sessionId });
    else if (event.type === "object.link") putObjectLink({ ...event.link, sessionId: event.link.sessionId ?? event.sessionId });
    else updateAgentRun(event.runId, event.update, event.sessionId);
    db.exec("COMMIT");
    return { applied: true, duplicate: false };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
