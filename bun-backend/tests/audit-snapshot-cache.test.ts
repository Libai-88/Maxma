/**
 * 快照列表缓存：目录签名不变时复用，新增文件（目录 mtime 变化）后必须刷新。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { listSnapshots, resetSnapshotCacheForTest } from "../src/routes/audit-log";

let dataDir = "";
let previousDataDir: string | undefined;

function writeSnapshot(session: string, id: string, createdAt: number): void {
  const dir = path.join(dataDir, "api", "data", "agent_snapshots", session);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${id}.json`),
    JSON.stringify({
      id,
      session_id: session,
      tool_name: "write",
      path: "D:/tmp/x.txt",
      existed: false,
      size: 3,
      created_at: createdAt,
      truncated: false,
      content_base64: "YWJj",
    }),
    "utf8",
  );
}

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-snapshot-cache-"));
  previousDataDir = process.env.MAXMA_DATA_DIR;
  process.env.MAXMA_DATA_DIR = dataDir;
  resetSnapshotCacheForTest();
});

afterEach(() => {
  if (previousDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = previousDataDir;
  resetSnapshotCacheForTest();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("快照列表缓存", () => {
  test("签名不变时复用同一份结果", () => {
    writeSnapshot("s1", "snap_a", 1);
    const first = listSnapshots();
    const second = listSnapshots();
    expect(first).toHaveLength(1);
    expect(second).toBe(first);
  });

  test("新增快照后目录 mtime 变化，缓存失效", () => {
    writeSnapshot("s1", "snap_a", 1);
    expect(listSnapshots()).toHaveLength(1);
    writeSnapshot("s1", "snap_b", 2);
    const refreshed = listSnapshots();
    expect(refreshed).toHaveLength(2);
    expect(refreshed[0]?.id).toBe("snap_b");
  });

  test("不返回快照内容本体", () => {
    writeSnapshot("s1", "snap_a", 1);
    const [item] = listSnapshots();
    expect(item).toBeDefined();
    expect(item).not.toHaveProperty("content_base64");
  });
});
