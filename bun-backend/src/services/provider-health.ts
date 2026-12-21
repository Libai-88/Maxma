/**
 * services/provider-health.ts — 渠道健康状态的持久化。
 *
 * ## 为什么需要它
 *
 * 此前健康状态是「当场探一次、当场算 consecutive_failures = 0/1、返回给前端」，
 * 前端存在 useState 里，刷新即丢。用户看到「某渠道挂了」想确认「挂了多久、
 * 失败了几次」时，后端答不出来——它从来没记过。
 *
 * ## 设计要点
 *
 * 1. **只追加不推断**：每次探测结果写一行（按 provider_id upsert），
 *    失败次数由数据库里的历史累加，不靠调用方传。
 * 2. **保留 last_ok_at**：用户最关心的其实是「上次成功是什么时候」，
 *    这比「当前 ok/error」更能说明问题。
 * 3. 读不到数据库时降级为「未知」，绝不让健康查询影响渠道本身的可用性。
 */
import { withConnection } from "../db/core";

export interface ProviderHealthRow {
  provider_id: string;
  status: "ok" | "error" | "unknown";
  latency_ms: number | null;
  detail: string | null;
  consecutive_failures: number;
  last_ok_at: number | null;
  last_checked_at: number;
}

interface HealthDbRow {
  provider_id: string;
  status: string;
  latency_ms: number | null;
  detail: string | null;
  consecutive_failures: number | null;
  last_ok_at: number | null;
  last_checked_at: number | null;
}

function normalizeStatus(value: unknown): ProviderHealthRow["status"] {
  return value === "ok" || value === "error" ? value : "unknown";
}

/** 记录一次探测结果：成功清零失败次数并更新 last_ok_at，失败则累加。 */
export function recordProviderHealth(
  providerId: string,
  result: { ok: boolean; latencyMs?: number | null; detail?: string | null },
): ProviderHealthRow | null {
  if (!providerId) return null;
  // 截断只做一次，写库与返回值共用同一个值——否则会出现「库里有 500 字、
  // 返回值有 2000 字」的不一致，前端拿到的和落库的不是同一份数据。
  const detail = typeof result.detail === "string" ? result.detail.slice(0, 500) : null;
  const latency = typeof result.latencyMs === "number" && Number.isFinite(result.latencyMs)
    ? Math.round(result.latencyMs)
    : null;
  try {
    const now = Date.now() / 1000;
    return withConnection((db) => {
      // 累加放在 SQL 里做（读-改-写在两条并发探测间会互相覆盖：
      // 两次失败都读到 n，最终写 n+1 而不是 n+2，用户看到的次数偏小）。
      const row = db
        .query(
          `INSERT INTO provider_health
             (provider_id, status, latency_ms, detail, consecutive_failures, last_ok_at, last_checked_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, julianday('now'))
           ON CONFLICT(provider_id) DO UPDATE SET
             status = excluded.status,
             latency_ms = excluded.latency_ms,
             detail = excluded.detail,
             consecutive_failures = CASE WHEN excluded.status = 'ok'
               THEN 0 ELSE provider_health.consecutive_failures + 1 END,
             last_ok_at = CASE WHEN excluded.status = 'ok'
               THEN excluded.last_ok_at ELSE provider_health.last_ok_at END,
             last_checked_at = excluded.last_checked_at,
             updated_at = julianday('now')
           RETURNING provider_id, status, latency_ms, detail, consecutive_failures,
                     last_ok_at, last_checked_at`,
        )
        .get(
          providerId,
          result.ok ? "ok" : "error",
          latency,
          detail,
          result.ok ? 0 : 1,
          result.ok ? now : null,
          now,
        ) as HealthDbRow | null;
      if (!row) return null;
      return {
        provider_id: row.provider_id,
        status: normalizeStatus(row.status),
        latency_ms: row.latency_ms,
        detail: row.detail,
        consecutive_failures: Number(row.consecutive_failures ?? 0),
        last_ok_at: row.last_ok_at,
        last_checked_at: Number(row.last_checked_at ?? now),
      } satisfies ProviderHealthRow;
    });
  } catch (error) {
    // 健康记录失败不影响渠道可用性：这是观测数据，不是业务数据。
    console.warn(`[provider-health] 写入失败（非致命）：${String(error)}`);
    return null;
  }
}

/** 读取单个渠道的持久化健康状态；从未探测过返回 null。 */
export function readProviderHealth(providerId: string): ProviderHealthRow | null {
  if (!providerId) return null;
  try {
    const row = withConnection((db) =>
      db
        .query(
          `SELECT provider_id, status, latency_ms, detail, consecutive_failures,
                  last_ok_at, last_checked_at
             FROM provider_health WHERE provider_id = ?`,
        )
        .get(providerId),
    ) as HealthDbRow | null;
    if (!row) return null;
    return {
      provider_id: row.provider_id,
      status: normalizeStatus(row.status),
      latency_ms: row.latency_ms,
      detail: row.detail,
      consecutive_failures: Number(row.consecutive_failures ?? 0),
      last_ok_at: row.last_ok_at,
      last_checked_at: Number(row.last_checked_at ?? 0),
    };
  } catch (error) {
    console.warn(`[provider-health] 读取失败（非致命）：${String(error)}`);
    return null;
  }
}

/** 批量读取，供渠道列表一次带出全部健康状态（避免 N 次查询）。 */
export function readAllProviderHealth(): Map<string, ProviderHealthRow> {
  const out = new Map<string, ProviderHealthRow>();
  try {
    const rows = withConnection((db) =>
      db
        .query(
          `SELECT provider_id, status, latency_ms, detail, consecutive_failures,
                  last_ok_at, last_checked_at
             FROM provider_health`,
        )
        .all(),
    ) as HealthDbRow[];
    for (const row of rows) {
      out.set(row.provider_id, {
        provider_id: row.provider_id,
        status: normalizeStatus(row.status),
        latency_ms: row.latency_ms,
        detail: row.detail,
        consecutive_failures: Number(row.consecutive_failures ?? 0),
        last_ok_at: row.last_ok_at,
        last_checked_at: Number(row.last_checked_at ?? 0),
      });
    }
  } catch (error) {
    console.warn(`[provider-health] 批量读取失败（非致命）：${String(error)}`);
  }
  return out;
}

/** 渠道删除时清掉它的健康记录，避免残留成孤儿行。 */
export function forgetProviderHealth(providerId: string): void {
  if (!providerId) return;
  try {
    withConnection((db) => db.query("DELETE FROM provider_health WHERE provider_id = ?").run(providerId));
  } catch (error) {
    console.warn(`[provider-health] 清理失败（非致命）：${String(error)}`);
  }
}
