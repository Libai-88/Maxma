/** audit-log 追加写 JSONL 与快照元数据读取的回归测试。 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Hono } from "hono";

import { authHeaderFor } from "./_helpers/auth";
import { resetDbInitForTest } from "../src/db/core";
import { appendAuditRecord, listSnapshots, resetSnapshotCacheForTest } from "../src/routes/audit-log";

let dataDir = "";
let prevDataDir: string | undefined;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-audit-jsonl-"));
  prevDataDir = process.env.MAXMA_DATA_DIR;
  process.env.MAXMA_DATA_DIR = dataDir;
  fs.mkdirSync(path.join(dataDir, "api", "data"), { recursive: true });
  resetSnapshotCacheForTest();
});

afterEach(() => {
  if (prevDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = prevDataDir;
  resetDbInitForTest();
  resetSnapshotCacheForTest();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/** createApp 在模块初始化时读取 MAXMA_DATA_DIR，必须等 beforeEach 设好环境变量后再加载。 */
async function makeApp(): Promise<Hono> {
  const { createApp } = await import("../src/server");
  return createApp();
}

function dataPath(name: string): string {
  return path.join(dataDir, "api", "data", name);
}

describe("审计日志 JSONL 追加写", () => {
  test("旧 JSON 可读；首次追加迁移历史行且新记录进 JSONL", async () => {
    fs.writeFileSync(
      dataPath("audit_log.json"),
      JSON.stringify([
        { timestamp: "2026-01-01T00:00:00.000Z", epoch: 1, type: "legacy", target: "old", status: "ok" },
      ]),
      "utf8",
    );
    const app = await makeApp();
    const headers = { "x-maxma-token": authHeaderFor(dataDir)["x-maxma-token"] ?? "" };
    const before = (await (await app.request("/api/audit-log", { headers })).json()) as {
      records: Array<{ type: string }>;
    };
    expect(before.records.map((r) => r.type)).toEqual(["legacy"]);

    appendAuditRecord({ timestamp: "2026-02-01T00:00:00.000Z", epoch: 2, type: "jsonl", target: "new", status: "ok" });

    // 走一次列表接口触发 sink 落盘后再检查磁盘形状。
    const after = (await (await app.request("/api/audit-log", { headers })).json()) as {
      records: Array<{ type: string }>;
    };
    expect(after.records.map((r) => r.type).sort()).toEqual(["jsonl", "legacy"]);

    const jsonl = fs.readFileSync(dataPath("audit_log.jsonl"), "utf8");
    const lines = jsonl.split(/\r?\n/).filter(Boolean);
    expect(lines).toHaveLength(2);
    expect(lines.every((line) => line.startsWith("{"))).toBe(true);
  });

  test("clear 后 JSONL 与旧 JSON 都不再返回历史记录", async () => {
    appendAuditRecord({ timestamp: "2026-03-01T00:00:00.000Z", epoch: 3, type: "a", target: "a", status: "ok" });
    const app = await makeApp();
    const headers = {
      "content-type": "application/json",
      "x-maxma-token": authHeaderFor(dataDir)["x-maxma-token"] ?? "",
    };
    const cleared = (await (
      await app.request("/api/audit-log/clear", { method: "POST", headers, body: "{}" })
    ).json()) as { deleted: number };
    expect(cleared.deleted).toBe(1);

    const after = (await (await app.request("/api/audit-log", { headers })).json()) as { records: unknown[] };
    expect(after.records).toEqual([]);
    expect(fs.readFileSync(dataPath("audit_log.jsonl"), "utf8")).toBe("");
  });
});

describe("快照列表只取元数据", () => {
  test("大体积 base64 正文不进入列表结果", () => {
    const dir = path.join(dataDir, "api", "data", "agent_snapshots", "s1");
    fs.mkdirSync(dir, { recursive: true });
    const content = "A".repeat(3 * 1024 * 1024);
    const file = path.join(dir, "snap_big.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        id: "snap_big",
        session_id: "s1",
        tool_name: "write",
        path: "D:/tmp/big.txt",
        existed: true,
        size: content.length,
        created_at: 42,
        truncated: false,
        content_base64: Buffer.from(content).toString("base64"),
      }),
      "utf8",
    );
    expect(fs.statSync(file).size).toBeGreaterThan(3 * 1024 * 1024);

    const [item] = listSnapshots();
    expect(item).toMatchObject({ id: "snap_big", path: "D:/tmp/big.txt", size: content.length });
    expect(item).not.toHaveProperty("content_base64");
  });

  test("缩进 JSON 同样只解析元数据", () => {
    const dir = path.join(dataDir, "api", "data", "agent_snapshots", "s1");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "snap_pretty.json"),
      JSON.stringify(
        {
          id: "snap_pretty",
          session_id: "s1",
          tool_name: "write",
          path: "D:/tmp/pretty.txt",
          existed: true,
          size: 1024,
          created_at: 8,
          truncated: false,
          content_base64: Buffer.alloc(1024).toString("base64"),
        },
        null,
        2,
      ),
      "utf8",
    );
    expect(listSnapshots().map((s) => s.id)).toEqual(["snap_pretty"]);
  });

  test("existed=false 的无正文快照仍可列出", () => {
    const dir = path.join(dataDir, "api", "data", "agent_snapshots", "s1");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "snap_new.json"),
      JSON.stringify({
        id: "snap_new",
        session_id: "s1",
        tool_name: "write",
        path: "D:/tmp/new.txt",
        existed: false,
        size: 0,
        created_at: 7,
        truncated: false,
      }),
      "utf8",
    );
    expect(listSnapshots().map((s) => s.id)).toEqual(["snap_new"]);
  });
});
