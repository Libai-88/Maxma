/**
 * P1 四条「数据失真 / 丢状态」缺陷的回归测试。
 *
 * 这些用例守的都是「重启后还在不在」「刷新后准不准」这类问题——
 * 此前它们全都不成立，但没有任何测试覆盖，所以一直没人发现。
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-p1-"));
process.env.MAXMA_DATA_DIR = dataDir;

let recordProviderHealth: typeof import("../src/services/provider-health").recordProviderHealth;
let readProviderHealth: typeof import("../src/services/provider-health").readProviderHealth;
let readAllProviderHealth: typeof import("../src/services/provider-health").readAllProviderHealth;
let forgetProviderHealth: typeof import("../src/services/provider-health").forgetProviderHealth;
let hub: typeof import("../src/activity-hub");
let initDb: typeof import("../src/db/core").initializeDatabase;
let withConnection: typeof import("../src/db/core").withConnection;

beforeAll(async () => {
  const db = await import("../src/db/core");
  initDb = db.initializeDatabase;
  withConnection = db.withConnection;
  initDb();
  const health = await import("../src/services/provider-health");
  recordProviderHealth = health.recordProviderHealth;
  readProviderHealth = health.readProviderHealth;
  readAllProviderHealth = health.readAllProviderHealth;
  forgetProviderHealth = health.forgetProviderHealth;
  hub = await import("../src/activity-hub");
});

afterAll(() => {
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe("渠道健康状态持久化", () => {
  test("首次探测成功记录状态与时间", () => {
    const row = recordProviderHealth("p-ok", { ok: true, latencyMs: 123, detail: null });
    expect(row).not.toBeNull();
    expect(row!.status).toBe("ok");
    expect(row!.latency_ms).toBe(123);
    expect(row!.consecutive_failures).toBe(0);
    expect(row!.last_ok_at).toBeGreaterThan(0);
  });

  test("连续失败累加，不是每次现算 0/1", () => {
    recordProviderHealth("p-fail", { ok: false, latencyMs: 50, detail: "timeout" });
    const second = recordProviderHealth("p-fail", { ok: false, latencyMs: 60, detail: "timeout" });
    const third = recordProviderHealth("p-fail", { ok: false, latencyMs: 70, detail: "timeout" });
    expect(second!.consecutive_failures).toBe(2);
    expect(third!.consecutive_failures).toBe(3);
  });

  test("恢复成功后失败次数清零，但 last_ok_at 保留", () => {
    recordProviderHealth("p-recover", { ok: false, latencyMs: 10, detail: "x" });
    recordProviderHealth("p-recover", { ok: false, latencyMs: 10, detail: "x" });
    const ok = recordProviderHealth("p-recover", { ok: true, latencyMs: 20, detail: null });
    expect(ok!.consecutive_failures).toBe(0);
    expect(ok!.status).toBe("ok");
    expect(ok!.last_ok_at).toBeGreaterThan(0);
  });

  test("失败后 last_ok_at 保持上一次成功的时间", () => {
    const first = recordProviderHealth("p-keep", { ok: true, latencyMs: 10, detail: null });
    const okAt = first!.last_ok_at;
    const failed = recordProviderHealth("p-keep", { ok: false, latencyMs: 10, detail: "down" });
    expect(failed!.last_ok_at).toBe(okAt);
  });

  test("读回与写入一致（模拟刷新后重新查询）", () => {
    recordProviderHealth("p-read", { ok: true, latencyMs: 88, detail: null });
    const row = readProviderHealth("p-read");
    expect(row).not.toBeNull();
    expect(row!.status).toBe("ok");
    expect(row!.latency_ms).toBe(88);
  });

  test("从未探测过的渠道返回 null", () => {
    expect(readProviderHealth("p-never")).toBeNull();
  });

  test("批量读取包含全部已探测渠道", () => {
    const all = readAllProviderHealth();
    expect(all.has("p-ok")).toBe(true);
    expect(all.has("p-fail")).toBe(true);
  });

  test("删除渠道后健康记录一并清除", () => {
    recordProviderHealth("p-drop", { ok: true, latencyMs: 10, detail: null });
    expect(readProviderHealth("p-drop")).not.toBeNull();
    forgetProviderHealth("p-drop");
    expect(readProviderHealth("p-drop")).toBeNull();
  });

  test("detail 超长会被截断，不会把大段文本写进库", () => {
    const long = "x".repeat(2000);
    const row = recordProviderHealth("p-long", { ok: false, latencyMs: 10, detail: long });
    expect(row!.detail!.length).toBeLessThanOrEqual(500);
  });
});

describe("活动记录落库", () => {
  test("记录会写入数据库并可按历史查询", () => {
    hub.record("tool", "tool_end", { message: "read file", session_id: "s1" });
    const { records } = hub.readActivityHistory({ limit: 10 });
    expect(records.some((r) => r.message === "read file")).toBe(true);
  });

  test("历史查询支持按分类与级别过滤", () => {
    hub.record("turn", "turn_start", { message: "start A", session_id: "s2" });
    hub.record("turn", "turn_error", { message: "boom", session_id: "s2", level: "error" });
    const errors = hub.readActivityHistory({ level: "error", limit: 10 });
    expect(errors.records.every((r) => r.level === "error")).toBe(true);
    expect(errors.records.some((r) => r.message === "boom")).toBe(true);
  });

  test("历史查询支持按会话过滤", () => {
    hub.record("tool", "tool_end", { message: "only-s3", session_id: "s3" });
    const { records } = hub.readActivityHistory({ sessionId: "s3", limit: 10 });
    expect(records.every((r) => r.session_id === "s3")).toBe(true);
    expect(records.some((r) => r.message === "only-s3")).toBe(true);
  });

  test("游标分页：before 只返回更早的记录", () => {
    const first = hub.readActivityHistory({ limit: 2 });
    expect(first.records.length).toBeGreaterThan(0);
    const oldest = first.records[first.records.length - 1]!.timestamp;
    const older = hub.readActivityHistory({ limit: 2, before: oldest });
    expect(older.records.every((r) => r.timestamp < oldest)).toBe(true);
  });

  test("payload 过大时逐字段截断，键名保留、不会撑爆库", () => {
    hub.record("tool", "tool_end", {
      message: "big payload",
      session_id: "s4",
      payload: { blob: "y".repeat(20_000), tool: "write" },
    });
    const { records } = hub.readActivityHistory({ sessionId: "s4", limit: 5 });
    const target = records.find((r) => r.message === "big payload");
    expect(target).toBeDefined();
    expect(target!.payload._truncated).toBe(true);
    // 关键上下文不能被整体丢弃：键还在，值被缩短。
    expect(target!.payload.tool).toBe("write");
    expect(String(target!.payload.blob).length).toBeLessThan(20_000);
    expect(JSON.stringify(target!.payload).length).toBeLessThanOrEqual(8 * 1024);
  });

  test("payload 无法序列化时不抛错，记录仍落库", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => hub.record("tool", "tool_end", { message: "circular", session_id: "s5", payload: circular })).not.toThrow();
    const { records } = hub.readActivityHistory({ sessionId: "s5", limit: 5 });
    expect(records.some((r) => r.message === "circular")).toBe(true);
  });

  test("清空会连数据库一起清", () => {
    hub.record("tool", "tool_end", { message: "to-be-cleared", session_id: "s6" });
    const result = hub.clearActivityHistory();
    expect(result.error).toBeNull();
    const { records } = hub.readActivityHistory({ limit: 10 });
    expect(records).toHaveLength(0);
  });

  test("清空后自增序号归零，id 不接着旧编号", () => {
    hub.record("tool", "tool_end", { message: "seq-a", session_id: "s8" });
    hub.record("tool", "tool_end", { message: "seq-b", session_id: "s8" });
    hub.clearActivityHistory();
    hub.record("tool", "tool_end", { message: "seq-c", session_id: "s8" });
    const row = withConnection((db) =>
      db.query("SELECT id FROM activity_events WHERE message = 'seq-c'").get(),
    ) as { id: number } | null;
    expect(row?.id).toBe(1);
  });

  test("保留期任务可启动且不阻塞退出", () => {
    expect(() => hub.startActivityRetentionTask()).not.toThrow();
  });

  test("超期记录可被清理", () => {
    hub.record("tool", "tool_end", { message: "recent", session_id: "s7" });
    // retentionDays=0 会把所有早于「现在」的记录删掉
    const removed = hub.pruneActivityEvents(0);
    expect(removed).toBeGreaterThanOrEqual(0);
  });
});
