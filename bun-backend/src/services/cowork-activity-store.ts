/** 跨任务活动流（活动中心/通知）；只读查询，不改任务状态。 */
import type { Database } from "bun:sqlite";

import type { CoworkEvent } from "./cowork-store";

export const COWORK_NOTICE_TYPES = [
  "cowork.approval.requested", "cowork.run.completed", "cowork.deck.submitted", "cowork.run.failed",
  "cowork.schedule.triggered", "cowork.schedule.failed",
] as const;

export type CoworkNotice = Pick<CoworkEvent, "id" | "task_id" | "run_id" | "type" | "created_at"> & {
  task_title: string;
  delivery_count: number | null;
};

export function listNotices(db: Database, after: number, through?: number): CoworkNotice[] {
  const placeholders = COWORK_NOTICE_TYPES.map(() => "?").join(",");
  return db.query(
    `SELECT e.id, e.task_id, e.run_id, e.type, e.created_at, t.title AS task_title,
            CASE WHEN e.type = 'cowork.run.completed' AND json_valid(e.payload_json)
              THEN json_extract(e.payload_json, '$.delivery_count') END AS delivery_count
       FROM cowork_task_events e JOIN cowork_tasks t ON t.id = e.task_id
      WHERE e.id > ? AND e.id <= ? AND e.type IN (${placeholders})
        AND e.created_at >= ? ORDER BY e.id ASC LIMIT 200`,
  ).all(after, through ?? Number.MAX_SAFE_INTEGER, ...COWORK_NOTICE_TYPES,
    new Date(Date.now() - 300_000).toISOString()) as CoworkNotice[];
}

export function listActivity(
  db: Database,
  limit = 60,
): Array<CoworkEvent & { task_title: string; project_id: string | null }> {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  return db
    .query(
      `SELECT e.id, e.task_id, e.run_id, e.type, e.payload_json, e.created_at,
              t.title AS task_title, t.project_id AS project_id
       FROM cowork_task_events e
       JOIN cowork_tasks t ON t.id = e.task_id
       ORDER BY e.id DESC
       LIMIT ?`,
    )
    .all(safeLimit) as Array<CoworkEvent & { task_title: string; project_id: string | null }>;
}
