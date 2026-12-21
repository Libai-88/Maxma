/**
 * activity-hub.ts — 全局活动事件中心。
 *
 * 内存环形缓冲（MAX_IN_MEMORY=1000）负责实时推送与「最近 N 条」查询；
 * 同时异步落库（activity_events 表），让重启后的历史可查。
 *
 * 为什么两边都留：内存缓冲是 SSE 的即时来源，查询历史走数据库。
 * 只落库会让每次 SSE 推送都读盘；只留内存则重启即失——这正是此前的缺陷，
 * 用户排查「昨天那次失败」时无据可查。
 */

import { withConnection } from "./db/core";

export interface ActivityRecord {
  timestamp: number;
  category: string; // turn / tool / plan / compression / approval / memory / system
  event_type: string; // turn_start / tool_end / compact / startup ...
  session_id: string;
  turn_id: string;
  tool_name: string;
  level: string; // info / warn / error
  message: string;
  payload: Record<string, unknown>;
}

export type ActivityListener = (record: ActivityRecord) => void;

const MAX_IN_MEMORY = 1000;
/** message 字段最大长度——防止超长文本撑爆内存环形缓冲。 */
const MAX_MESSAGE_LEN = 120;
/** 落库时 payload 的体积上限：超过就截断，避免单条事件把库撑大。 */
const MAX_PAYLOAD_JSON = 8 * 1024;
/** 库内保留天数：与用量账本同节奏，超期在启动时清理。 */
const RETENTION_DAYS = 30;

/**
 * payload 来自任意工具输出，可能是循环引用、BigInt 或带函数的对象。
 * 这些值留在内存缓冲里会让 /api/activity/recent 整体 JSON 序列化失败、
 * 接口 500——一条坏遥测拖垮整页。入口处做一次 JSON 往返，坏值降级为空对象。
 *
 * 超限时按字段逐个截断而不是整体丢弃：只留一句「payload 过大」等于把
 * 排查所需的上下文全部删掉，而落库的历史正要用它回溯「昨天那次失败」。
 */
function sanitizePayload(payload: Record<string, unknown> | undefined): Record<string, unknown> {
  try {
    const raw = JSON.stringify(payload ?? {});
    const parsed = JSON.parse(raw) as unknown;
    const source = parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
    if (raw.length <= MAX_PAYLOAD_JSON) return source;
    const keys = Object.keys(source);
    if (keys.length === 0) return {};
    const budget = Math.max(64, Math.floor(MAX_PAYLOAD_JSON / keys.length) - 32);
    const trimmed: Record<string, unknown> = { _truncated: true };
    for (const key of keys) {
      const value = source[key];
      const asText = typeof value === "string" ? value : JSON.stringify(value ?? null);
      trimmed[key] = typeof asText === "string" && asText.length > budget
        ? `${asText.slice(0, budget)}…`
        : value;
    }
    return trimmed;
  } catch {
    return {};
  }
}

/** 把一条记录写入数据库；失败只告警，不影响主流程。 */
function persist(record: ActivityRecord): void {
  try {
    const payload = JSON.stringify(record.payload ?? {});
    withConnection((db) =>
      db
        .query(
          `INSERT INTO activity_events
             (timestamp, category, event_type, session_id, turn_id, tool_name, level, message, payload)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          record.timestamp,
          record.category,
          record.event_type,
          record.session_id,
          record.turn_id,
          record.tool_name,
          record.level,
          record.message,
          payload,
        ),
    );
  } catch (error) {
    // 遥测落库失败绝不影响业务：这是观测数据。
    console.warn(`[activity] 落库失败（非致命）：${String(error)}`);
  }
}

/** 启动时清理超期记录，避免库无限增长。 */
export function pruneActivityEvents(retentionDays = RETENTION_DAYS): number {
  try {
    const cutoff = Date.now() / 1000 - retentionDays * 24 * 3600;
    const result = withConnection((db) =>
      db.query("DELETE FROM activity_events WHERE timestamp < ?").run(cutoff),
    );
    return Number(result.changes ?? 0);
  } catch (error) {
    console.warn(`[activity] 清理超期记录失败（非致命）：${String(error)}`);
    return 0;
  }
}

let retentionTimer: ReturnType<typeof setInterval> | null = null;

/**
 * 启动活动记录的保留期任务：立刻清一次，之后每 24 小时一次。
 *
 * 此前只有 pruneActivityEvents 的定义而没有任何调用方——30 天保留策略
 * 是死代码，activity_events 只增不减。
 */
export function startActivityRetentionTask(): void {
  if (retentionTimer) return;
  pruneActivityEvents();
  retentionTimer = setInterval(() => {
    try {
      pruneActivityEvents();
    } catch (error) {
      console.warn(`[activity] 保留期清理失败：${String(error)}`);
    }
  }, 24 * 60 * 60 * 1000);
  retentionTimer.unref?.();
}

export interface ClearActivityResult {
  purged: number;
  error: string | null;
}

/**
 * 用户主动清空：连库一起清，否则刷新后历史又冒出来。
 *
 * 失败要报出去：此前 catch 后返回 0，与「库里本来就是空的」不可区分，
 * 接口回 200、界面显示已清空，刷新后记录全回来。
 */
export function clearActivityHistory(): ClearActivityResult {
  try {
    const purged = withConnection((db) => {
      const result = db.query("DELETE FROM activity_events").run();
      // 自增序号一起归零，清空后第一条记录的 id 不会接着之前的编号。
      try {
        db.query("DELETE FROM sqlite_sequence WHERE name = 'activity_events'").run();
      } catch {
        // sqlite_sequence 只在存在 AUTOINCREMENT 表时才有，缺表不影响清空
      }
      return Number(result.changes ?? 0);
    });
    return { purged, error: null };
  } catch (error) {
    console.warn(`[activity] 清空历史失败：${String(error)}`);
    return { purged: 0, error: error instanceof Error ? error.message : String(error) };
  }
}

interface ActivityDbRow {
  timestamp: number;
  category: string;
  event_type: string;
  session_id: string;
  turn_id: string;
  tool_name: string;
  level: string;
  message: string;
  payload: string;
}

function rowToRecord(row: ActivityDbRow): ActivityRecord {
  let payload: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.payload) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
  } catch {
    // 坏 payload 按空对象处理
  }
  return {
    timestamp: row.timestamp,
    category: row.category,
    event_type: row.event_type,
    session_id: row.session_id,
    turn_id: row.turn_id,
    tool_name: row.tool_name,
    level: row.level,
    message: row.message,
    payload,
  };
}

/**
 * 从数据库读历史活动。
 *
 * 支持游标（before 时间戳）以便前端「加载更早」：内存缓冲只有 1000 条，
 * 想看更早的记录必须走这里。
 */
export function readActivityHistory(options: {
  limit?: number;
  before?: number;
  category?: string;
  sessionId?: string;
  level?: string;
} = {}): { records: ActivityRecord[]; hasMore: boolean } {
  const limit = Math.max(1, Math.min(500, options.limit ?? 100));
  try {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (typeof options.before === "number" && Number.isFinite(options.before)) {
      where.push("timestamp < ?");
      params.push(options.before);
    }
    if (options.category) { where.push("category = ?"); params.push(options.category); }
    if (options.sessionId) { where.push("session_id = ?"); params.push(options.sessionId); }
    if (options.level) { where.push("level = ?"); params.push(options.level); }
    const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    // 多取一条用于判断是否还有更早的记录。
    const rows = withConnection((db) =>
      db
        .query(`SELECT timestamp, category, event_type, session_id, turn_id, tool_name, level, message, payload
                FROM activity_events ${clause}
               ORDER BY timestamp DESC, id DESC
               LIMIT ?`)
        .all(...params, limit + 1),
    ) as ActivityDbRow[];
    const hasMore = rows.length > limit;
    return { records: rows.slice(0, limit).map(rowToRecord), hasMore };
  } catch (error) {
    console.warn(`[activity] 读取历史失败（非致命）：${String(error)}`);
    return { records: [], hasMore: false };
  }
}

class ActivityHub {
  private buffer: ActivityRecord[] = [];
  private startedAt = Date.now() / 1000;
  private listeners = new Set<ActivityListener>();

  add(
    category: string,
    eventType: string,
    opts: {
      session_id?: string;
      turn_id?: string;
      tool_name?: string;
      level?: string;
      message?: string;
      payload?: Record<string, unknown>;
    } = {},
  ): ActivityRecord {
    const record: ActivityRecord = {
      timestamp: Date.now() / 1000,
      category,
      event_type: eventType,
      session_id: opts.session_id ?? "",
      turn_id: opts.turn_id ?? "",
      tool_name: opts.tool_name ?? "",
      level: opts.level ?? "info",
      message: opts.message ?? "",
      payload: sanitizePayload(opts.payload),
    };
    this.buffer.push(record);
    if (this.buffer.length > MAX_IN_MEMORY) this.buffer.shift();
    // 落库放在内存写入之后：即使数据库异常，实时推送与内存查询也不受影响。
    persist(record);
    for (const listener of this.listeners) {
      try {
        listener(record);
      } catch {
        // 订阅器失败不影响记录本身（与 record() 遥测安全同语义）
      }
    }
    return record;
  }

  recent(limit = 100, category?: string): ActivityRecord[] {
    let records = this.buffer;
    if (category) records = records.filter((r) => r.category === category);
    return records.slice(-Math.max(0, limit));
  }

  listBySession(sessionId: string, limit = 100): ActivityRecord[] {
    return this.buffer.filter((r) => r.session_id === sessionId).slice(-Math.max(0, limit));
  }

  clear(): number {
    const count = this.buffer.length;
    this.buffer = [];
    return count;
  }

  clearBySession(sessionId: string): number {
    const before = this.buffer.length;
    this.buffer = this.buffer.filter((r) => r.session_id !== sessionId);
    return before - this.buffer.length;
  }

  stats(): Record<string, unknown> {
    const byCategory: Record<string, number> = {};
    for (const r of this.buffer) {
      byCategory[r.category] = (byCategory[r.category] ?? 0) + 1;
    }
    const now = Date.now() / 1000;
    return {
      total: this.buffer.length,
      by_category: byCategory,
      started_at: this.startedAt,
      uptime_seconds: now - this.startedAt,
    };
  }

  /** 新记录回调（SSE 推送用）。返回取消订阅函数。 */
  subscribe(listener: ActivityListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

let instance: ActivityHub | null = null;

export function getActivityHub(): ActivityHub {
  if (!instance) instance = new ActivityHub();
  return instance;
}

/**
 * [遥测安全] 统一埋点入口——吞掉所有异常（遥测失败绝不影响主流程），
 * message 超长自动截断加省略号（对齐 Python record()）。
 */
export function record(
  category: string,
  eventType: string,
  kwargs: {
    session_id?: string;
    turn_id?: string;
    tool_name?: string;
    level?: string;
    message?: string;
    payload?: Record<string, unknown>;
  } = {},
): void {
  try {
    const msg = kwargs.message;
    if (typeof msg === "string" && msg.length > MAX_MESSAGE_LEN) {
      kwargs = { ...kwargs, message: msg.slice(0, MAX_MESSAGE_LEN) + "…" };
    }
    getActivityHub().add(category, eventType, kwargs);
  } catch {
    // 静默：与 Python 版 except Exception 同语义
  }
}
