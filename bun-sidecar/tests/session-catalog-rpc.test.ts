/**
 * tests/session-catalog-rpc.test.ts — `list_sessions` / `delete_persisted_session`
 * 两个全局 RPC 的直接测试。
 *
 * 为什么补：`session-catalog-rpc.ts` 挂在覆盖率 DEBT 名单（下限 7%），
 * 而它的覆盖完全靠 `session-bridge.ts` 间接带出来。间接覆盖对平台/调用顺序
 * 敏感：Windows 开发机 7.69%，ubuntu CI 只剩 4.55%，跌破下限。
 * 这两个函数本身是纯逻辑（参数校验 + io.send/sendError），直接测最省事，
 * 也不该指望别的测试顺带覆盖。
 */

import { beforeEach, afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { PiBridgeIo } from "../src/kernel/bridge-pi";
import { handleDeletePersistedSession, handleListPersistedSessions } from "../src/kernel/session-catalog-rpc";
import { sessionDir } from "../src/kernel/session-catalog";

let root = "";
const prevPiDir = process.env.PI_CODING_AGENT_DIR;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-cat-rpc-"));
  process.env.PI_CODING_AGENT_DIR = path.join(root, "pi");
});

afterEach(() => {
  if (prevPiDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = prevPiDir;
  fs.rmSync(root, { recursive: true, force: true });
});

/** 记录 io 调用的假桥。 */
function fakeIo() {
  const sent: Array<{ id: number | null; result: unknown }> = [];
  const errors: Array<{ id: number | null; message: string }> = [];
  const io: PiBridgeIo = {
    send: (id, result) => void sent.push({ id, result }),
    sendError: (id, message) => void errors.push({ id, message }),
    sendEvent: () => {},
  };
  return { io, sent, errors };
}

/** 从 `{ sessions: [...] }` 回包里取出会话数组；形状不对直接抛，避免静默读错。 */
function sessionsOf(result: unknown): Array<Record<string, unknown>> {
  if (!result || typeof result !== "object" || !("sessions" in result)) {
    throw new Error(`期望 { sessions: [] }，实际 ${JSON.stringify(result)}`);
  }
  const raw = result.sessions;
  if (!Array.isArray(raw)) throw new Error("sessions 不是数组");
  return raw.filter(
    (item): item is Record<string, unknown> => !!item && typeof item === "object" && !Array.isArray(item),
  );
}

const SID = "0123456789abcdef0123456789abcdef";

/** 在 pi 的会话目录里写一个最小可读的会话文件。 */
function writeSession(id = SID, preview = "你好世界", cwd?: string) {
  const dir = sessionDir(cwd);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  const header = { type: "session", id, cwd: cwd ?? root, timestamp: "2026-12-07T00:00:00.000Z" };
  const msg = { type: "message", message: { role: "user", content: preview } };
  fs.writeFileSync(file, `${JSON.stringify(header)}\n${JSON.stringify(msg)}\n`, "utf8");
  return file;
}

describe("handleListPersistedSessions", () => {
  test("无会话时返回空数组，且仍然 send 一次", () => {
    const { io, sent, errors } = fakeIo();
    handleListPersistedSessions({ io }, {}, 1);
    expect(errors).toHaveLength(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.id).toBe(1);
    expect(sessionsOf(sent[0]!.result)).toEqual([]);
  });

  test("列出磁盘会话，且不外泄 file 路径", () => {
    writeSession();
    const { io, sent } = fakeIo();
    handleListPersistedSessions({ io }, {}, 7);
    const sessions = sessionsOf(sent[0]!.result);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.session_id).toBe(SID);
    // file 是后端内部 resume 用的，绝不能下发给前端
    expect(sessions[0]).not.toHaveProperty("file");
  });

  test("limit 缺省/非数字时回落 50，id 原样回传", () => {
    writeSession();
    const { io, sent } = fakeIo();
    handleListPersistedSessions({ io }, { limit: "abc" }, null);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.id).toBeNull();
    expect(sessionsOf(sent[0]!.result)).toHaveLength(1);
  });

  test("limit 越界被夹到 [1,200]，不抛错", () => {
    writeSession();
    for (const limit of [0, -99, 9999, 3.7]) {
      const { io, sent } = fakeIo();
      handleListPersistedSessions({ io }, { limit }, 1);
      expect(sessionsOf(sent[0]!.result)).toHaveLength(1);
    }
  });

  test("传入 cwds 时跨工作区列出，并回传实际工作区 cwd", () => {
    const workspaceA = path.join(root, "rpc-a");
    const workspaceB = path.join(root, "rpc-b");
    fs.mkdirSync(workspaceA, { recursive: true });
    fs.mkdirSync(workspaceB, { recursive: true });
    const otherId = "fedcba9876543210fedcba9876543210";
    writeSession(SID, "A 会话", workspaceA);
    writeSession(otherId, "B 会话", workspaceB);

    const { io, sent } = fakeIo();
    handleListPersistedSessions({ io }, { cwds: [workspaceA, workspaceB] }, 9);
    const sessions = sessionsOf(sent[0]!.result);
    expect(sessions).toHaveLength(2);
    expect(sessions.find((item) => item.session_id === SID)?.cwd).toBe(workspaceA);
    expect(sessions.find((item) => item.session_id === otherId)?.cwd).toBe(workspaceB);
  });
});

describe("handleDeletePersistedSession", () => {
  test("session_id 非法时 sendError，不删任何东西", () => {
    const { io, sent, errors } = fakeIo();
    handleDeletePersistedSession({ io }, { session_id: "not-hex" }, 3);
    expect(sent).toHaveLength(0);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toContain("32 位十六进制");
  });

  test("session_id 缺失时同样拒绝", () => {
    const { io, errors } = fakeIo();
    handleDeletePersistedSession({ io }, {}, 4);
    expect(errors).toHaveLength(1);
  });

  test("会话不存在时 sendError 带 id", () => {
    const { io, sent, errors } = fakeIo();
    handleDeletePersistedSession({ io }, { session_id: SID }, 5);
    expect(sent).toHaveLength(0);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toContain("Persisted session not found");
    expect(errors[0]!.id).toBe(5);
  });

  test("删除成功时回 {deleted:true} 且文件真的没了", () => {
    const file = writeSession();
    expect(fs.existsSync(file)).toBe(true);

    const { io, sent, errors } = fakeIo();
    handleDeletePersistedSession({ io }, { session_id: SID }, 6);

    expect(errors).toHaveLength(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.result).toEqual({ deleted: true, session_id: SID });
    expect(fs.existsSync(file)).toBe(false);
  });

  test("uuid 形式（带连字符/大写）也能删", () => {
    writeSession();
    const upper = "01234567-89AB-CDEF-0123-456789ABCDEF";
    const { io, sent, errors } = fakeIo();
    handleDeletePersistedSession({ io }, { session_id: upper }, 8);
    expect(errors).toHaveLength(0);
    expect(sent[0]!.result).toEqual({ deleted: true, session_id: SID });
  });

  test("传入 cwds 时可删除非默认工作区的历史会话", () => {
    const workspace = path.join(root, "rpc-delete");
    fs.mkdirSync(workspace, { recursive: true });
    const file = writeSession(SID, "待删", workspace);
    const { io, sent, errors } = fakeIo();
    handleDeletePersistedSession({ io }, { session_id: SID, cwds: [workspace] }, 10);
    expect(errors).toHaveLength(0);
    expect(sent[0]!.result).toEqual({ deleted: true, session_id: SID });
    expect(fs.existsSync(file)).toBe(false);
  });
});
