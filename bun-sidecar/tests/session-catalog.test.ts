/**
 * tests/session-catalog.test.ts — 磁盘历史会话的发现（kernel/session-catalog.ts）。
 *
 * 为什么补这份用例：`session-catalog.ts` 一直挂在覆盖率的 DEBT 名单里（下限 11%），
 * 但它同时是「重启后会话列表从哪来」的唯一来源。本轮给它加了 `name` 回读
 * （pi 把会话名存成一条 `session_info` 条目），只多一行就有 11% → 10.71% 的倒退；
 * 靠调低下限掩盖不值得，直接把这条路径测起来。
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  deletePersistedSessionAcross,
  deletePersistedSession,
  findPersistedSessionAcross,
  findPersistedSession,
  listPersistedSessionsAcross,
  listPersistedSessions,
  normalizeSessionId,
  sessionDir,
} from "../src/kernel/session-catalog";

let root = "";
const prevPiDir = process.env.PI_CODING_AGENT_DIR;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-catalog-"));
  process.env.PI_CODING_AGENT_DIR = path.join(root, "pi");
});

afterEach(() => {
  if (prevPiDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = prevPiDir;
  fs.rmSync(root, { recursive: true, force: true });
});

const SID = "0123456789abcdef0123456789abcdef";

type WriteOpts = { id?: string; preview?: string; name?: string; contentType?: "string" | "array" };

/** 写一个 pi 会话文件：header + 一条用户消息 + 一条助手消息（+ 可选的 session_info）。 */
function writeSession(opts: WriteOpts = {}): string {
  const id = opts.id ?? SID;
  const dir = sessionDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `2026-11-18T10-00-00-000Z_${id}.jsonl`);
  const content = opts.contentType === "array"
    ? [{ type: "text", text: opts.preview ?? "数组形式的问题" }]
    : (opts.preview ?? "重启前的问题");
  const lines = [
    JSON.stringify({ type: "session", version: 3, id, timestamp: "2026-11-18T10:00:00.000Z", cwd: root }),
    JSON.stringify({ type: "message", id: "m1", parentId: null, timestamp: "2026-11-18T10:00:01.000Z", message: { role: "user", content } }),
    JSON.stringify({ type: "message", id: "m2", parentId: "m1", timestamp: "2026-11-18T10:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "好的" }] } }),
  ];
  if (opts.name !== undefined) {
    lines.push(JSON.stringify({ type: "session_info", id: "m3", parentId: "m2", timestamp: "2026-11-18T10:00:03.000Z", name: opts.name }));
  }
  fs.writeFileSync(file, lines.join("\n") + "\n");
  return file;
}

function writeSessionIn(cwd: string, id: string, preview: string): string {
  const dir = sessionDir(cwd);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `2026-11-19T10-00-00-000Z_${id}.jsonl`);
  const lines = [
    JSON.stringify({ type: "session", version: 3, id, timestamp: "2026-11-19T10:00:00.000Z", cwd }),
    JSON.stringify({ type: "message", id: "m1", parentId: null, timestamp: "2026-11-19T10:00:01.000Z", message: { role: "user", content: preview } }),
  ];
  fs.writeFileSync(file, lines.join("\n") + "\n");
  return file;
}

describe("session-catalog（磁盘发现）", () => {
  test("列出会话：id 归一化、消息数、预览（字符串与数组两种 content）", () => {
    writeSession({ preview: "重启前的问题" });
    writeSession({ id: "fedcba9876543210fedcba9876543210", preview: "数组形式的问题", contentType: "array" });

    const list = listPersistedSessions(50, root).sessions;
    expect(list).toHaveLength(2);
    const byId = new Map(list.map((s) => [s.session_id, s]));
    expect(byId.get(SID)?.message_count).toBe(2);
    expect(byId.get(SID)?.preview).toBe("重启前的问题");
    expect(byId.get("fedcba9876543210fedcba9876543210")?.preview).toBe("数组形式的问题");
  });

  test("会话名从 session_info 回读；没名字时为空串", () => {
    writeSession({ name: "排版与空态的收口" });
    writeSession({ id: "fedcba9876543210fedcba9876543210" });

    const list = listPersistedSessions(50, root).sessions;
    const byId = new Map(list.map((s) => [s.session_id, s]));
    // 名字不在 header 里，而在一条 session_info 条目里：漏读它，重命名过的会话
    // 一重启就退回「会话 <id 前 8 位>」。
    expect(byId.get(SID)?.name).toBe("排版与空态的收口");
    expect(byId.get("fedcba9876543210fedcba9876543210")?.name).toBe("");
  });

  test("find / delete 只碰目标文件；损坏文件不影响列表", () => {
    const file = writeSession({ name: "待删的会话" });
    fs.writeFileSync(path.join(sessionDir(root), "broken.jsonl"), '{"type":"session","vers');

    expect(listPersistedSessions(50, root).sessions.map((s) => s.session_id)).toEqual([SID]);
    expect(findPersistedSession(SID, root)?.name).toBe("待删的会话");
    // 带连字符的 uuid 用同一份归一化规则匹配。
    expect(findPersistedSession("01234567-89ab-cdef-0123-456789abcdef", root)?.session_id).toBe(SID);

    expect(deletePersistedSession(SID, root)).toBe(true);
    expect(fs.existsSync(file)).toBe(false);
    expect(deletePersistedSession(SID, root)).toBe(false);
    expect(findPersistedSession(SID, root)).toBeNull();
  });

  test("S3：offset/has_more 分页与 query 服务端搜索", () => {
    writeSession({ preview: "苹果采购清单", name: "水果" });
    writeSession({ id: "fedcba9876543210fedcba9876543210", preview: "香蕉库存", name: "仓库" });
    writeSession({ id: "00112233445566778899aabbccddeeff", preview: "橙子价格", name: "报价" });

    const first = listPersistedSessions(2, root);
    expect(first.sessions).toHaveLength(2);
    expect(first.hasMore).toBe(true);
    const second = listPersistedSessions(2, root, "", 2);
    expect(second.sessions).toHaveLength(1);
    expect(second.hasMore).toBe(false);
    expect(new Set([...first.sessions, ...second.sessions].map((s) => s.session_id)).size).toBe(3);

    const apple = listPersistedSessions(50, root, "苹果");
    expect(apple.sessions).toHaveLength(1);
    expect(apple.sessions[0]!.preview).toContain("苹果");
    expect(apple.hasMore).toBe(false);
    // 名字也参与搜索（重命名过的会话不该只能靠预览找）。
    const named = listPersistedSessions(50, root, "仓库");
    expect(named.sessions).toHaveLength(1);
    expect(named.sessions[0]!.name).toBe("仓库");
  });

  test("normalizeSessionId：只接受 32 位 hex 或其无损 uuid", () => {
    expect(normalizeSessionId(SID)).toBe(SID);
    expect(normalizeSessionId("01234567-89AB-CDEF-0123-456789ABCDEF")).toBe(SID);
    expect(normalizeSessionId("not-hex")).toBeNull();
    expect(normalizeSessionId(undefined)).toBeNull();
  });

  test("跨工作区列出、定位与删除磁盘会话", async () => {
    const workspaceA = path.join(root, "workspace-a");
    const workspaceB = path.join(root, "workspace-b");
    fs.mkdirSync(workspaceA, { recursive: true });
    fs.mkdirSync(workspaceB, { recursive: true });
    const otherId = "fedcba9876543210fedcba9876543210";
    const fileA = writeSessionIn(workspaceA, SID, "A 工作区的对话");
    const fileB = writeSessionIn(workspaceB, otherId, "B 工作区的对话");

    const listed = await listPersistedSessionsAcross(50, [workspaceA, workspaceB]);
    expect(listed.sessions.map((item) => item.session_id).sort()).toEqual([SID, otherId].sort());
    expect(listed.sessions.find((item) => item.session_id === SID)?.cwd).toBe(workspaceA);
    expect(listed.sessions.find((item) => item.session_id === otherId)?.cwd).toBe(workspaceB);
    expect((await listPersistedSessionsAcross(50, [workspaceA, workspaceB], "B 工作区")).sessions).toHaveLength(1);

    const located = findPersistedSessionAcross(otherId, [workspaceA, workspaceB]);
    expect(located?.root).toBe(workspaceB);
    expect(located?.info.cwd).toBe(workspaceB);

    expect(deletePersistedSessionAcross(SID, [workspaceA, workspaceB])).toBe(true);
    expect(fs.existsSync(fileA)).toBe(false);
    expect(fs.existsSync(fileB)).toBe(true);
  });

  test("跨工作区分页在相同时间戳下按 ID 排序，重复会话取最新的匹配", async () => {
    const firstRoot = path.join(root, "first");
    const secondRoot = path.join(root, "second");
    const duplicate = "aaaa0000000000000000000000000000";
    const lowerId = "bbbb0000000000000000000000000000";
    const upperId = "cccc0000000000000000000000000000";
    const lastId = "dddd0000000000000000000000000000";
    const writeAt = (cwd: string, id: string, preview: string, timestamp: number) => {
      const file = writeSessionIn(cwd, id, preview);
      fs.utimesSync(file, timestamp, timestamp);
    };
    const base = 1_780_000_000;
    writeAt(firstRoot, duplicate, "older copy", base);
    writeAt(firstRoot, upperId, "upper ID", base + 1);
    writeAt(firstRoot, lastId, "last ID", base + 1);
    writeAt(secondRoot, lowerId, "lower ID", base + 1);
    writeAt(secondRoot, duplicate, "newer copy", base + 2);

    const roots = [firstRoot, secondRoot];
    const first = await listPersistedSessionsAcross(2, roots);
    expect(first.sessions.map((item) => item.session_id)).toEqual([duplicate, lowerId]);
    expect(first.sessions[0]?.cwd).toBe(secondRoot);
    expect(first.hasMore).toBe(true);
    const next = await listPersistedSessionsAcross(2, roots, "", 2);
    expect(next.sessions.map((item) => item.session_id)).toEqual([upperId, lastId]);
    expect(next.hasMore).toBe(false);
    expect((await listPersistedSessionsAcross(2, roots, "older copy")).sessions[0]?.cwd).toBe(firstRoot);
  });

  test("已有会话更新后立即进入归档首位，即使目录清单刚缓存", async () => {
    const firstRoot = path.join(root, "first");
    const secondRoot = path.join(root, "second");
    const otherId = "bbbb0000000000000000000000000000";
    const older = writeSessionIn(firstRoot, SID, "older");
    const recent = writeSessionIn(secondRoot, otherId, "recent");
    const base = 1_780_000_000;
    fs.utimesSync(older, base, base);
    fs.utimesSync(recent, base + 1, base + 1);
    const roots = [firstRoot, secondRoot];
    expect((await listPersistedSessionsAcross(1, roots)).sessions[0]?.session_id).toBe(otherId);

    writeSessionIn(firstRoot, SID, "updated preview");
    fs.utimesSync(older, base + 2, base + 2);
    const next = await listPersistedSessionsAcross(1, roots);
    expect(next.sessions[0]).toMatchObject({ session_id: SID, preview: "updated preview" });
    expect(next.hasMore).toBe(true);
  });

  test("读取旧版会话摘要保持原文件内容，并识别清除后的空标题", async () => {
    const file = writeSession({ name: "旧标题" });
    const legacy = fs.readFileSync(file, "utf8").replace('"version":3', '"version":1')
      + JSON.stringify({ type: "session_info", id: "m4", parentId: "m3", name: "  " })
      + '\n{"type":"message"';
    fs.writeFileSync(file, legacy);

    const result = await listPersistedSessionsAcross(50, [root, path.join(root, "other")]);
    expect(result.sessions[0]).toMatchObject({ session_id: SID, name: "", preview: "重启前的问题", message_count: 2 });
    expect(fs.readFileSync(file, "utf8")).toBe(legacy);
  });
});

