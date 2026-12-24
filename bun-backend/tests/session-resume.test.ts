/**
 * tests/session-resume.test.ts — 重启后历史会话的发现/恢复/删除（P1 修复回归锁）。
 *
 * 事故：`GET /api/sessions` 只遍历进程内 hub，重启后 pi 的 JSONL 还在磁盘，
 * 界面却"空列表"，历史会话既看不见也打不开。
 *
 * 这里锁三件事，全部对着**真实磁盘文件**验证，不 mock 目录规则：
 *   1. 目录来自 pi 官方 `SessionManager.create(cwd).getSessionDir()`，fixture
 *      写进去就能被列出（自己拼路径的实现在这条会红）。
 *   2. 损坏/半截文件静默跳过，不阻断列表（崩溃写盘是真实现场）。
 *   3. REST 契约：history 不外泄 `file`、active 标记正确；resume 校验 id、
 *      未知 id 404；DELETE 能把磁盘文件删掉（未恢复到 hub 的历史会话）。
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { createSessionsRoutes } from "../src/routes/sessions";
import { createResearchRoutes } from "../src/routes/research";
import { findPersistedSession, listPersistedSessions, normalizeSessionId, sessionDir } from "../../bun-sidecar/src/kernel/session-catalog";
import type { PiBridgeIo } from "../../bun-sidecar/src/kernel/bridge-pi";
import { addWorkspaceRoot } from "../src/services/workspace-store";
import { addMaterial, closeAgentStoreDbs, openAgentStoreDb, saveDeckSnapshot } from "../../bun-sidecar/src/store/agent-store";
import { saveDocument } from "../../bun-sidecar/src/store/doc-store";
import { claimEvent, deleteObject, putObject, putObjectLink } from "../../bun-sidecar/src/store/object-store";
import { createAgentRun } from "../../bun-sidecar/src/store/run-store";
import { runRegistry } from "../../bun-sidecar/src/runtime/run-registry";
import { pendingMaterialResearch, rememberMaterialResearch } from "../../bun-sidecar/src/tools/material-research-ledger";
import { clearResearchLedger, ledgerSize, recordWebFetch } from "../../bun-sidecar/src/tools/web-ledger";
import { cleanupSessionData } from "../src/services/session-cleanup";

let dataDir = "";
const prev = { data: process.env.MAXMA_DATA_DIR, pi: process.env.PI_CODING_AGENT_DIR };

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-resume-"));
  process.env.MAXMA_DATA_DIR = dataDir;
  process.env.PI_CODING_AGENT_DIR = path.join(dataDir, "pi");
  fs.mkdirSync(path.join(dataDir, "api", "data"), { recursive: true });
});

afterEach(async () => {
  closeAgentStoreDbs();
  if (prev.data === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = prev.data;
  if (prev.pi === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = prev.pi;
  let lastError: unknown;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
      lastError = undefined;
      break;
    } catch (error) {
      lastError = error;
      if ((error as NodeJS.ErrnoException).code !== "EBUSY") throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  if (lastError) throw lastError;
});

const SID = "0123456789abcdef0123456789abcdef";

function writeSession(id = SID, preview = "重启前的问题", name?: string): string {
  const dir = sessionDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `2026-11-12T10-00-00-000Z_${id}.jsonl`);
  const lines = [
    JSON.stringify({ type: "session", version: 3, id, timestamp: "2026-11-12T10:00:00.000Z", cwd: dataDir }),
    JSON.stringify({ type: "message", id: "m1", parentId: null, timestamp: "2026-11-12T10:00:01.000Z", message: { role: "user", content: preview } }),
    JSON.stringify({ type: "message", id: "m2", parentId: "m1", timestamp: "2026-11-12T10:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "好的" }] } }),
  ];
  // pi 把会话名存成一条 `session_info` 条目（取最后一条），所以"重启后名字还在"这条路
  // 只能靠回读文件验证；不加这条的话，重命名过的会话一重启就退回「会话 <id 前 8 位>」。
  if (name !== undefined) {
    lines.push(JSON.stringify({ type: "session_info", id: "m3", parentId: "m2", timestamp: "2026-11-12T10:00:03.000Z", name }));
  }
  fs.writeFileSync(file, lines.join("\n") + "\n");
  return file;
}

function writeSessionIn(cwd: string, id = SID, preview = "工作区里的历史"): string {
  const dir = sessionDir(cwd);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `2026-11-13T10-00-00-000Z_${id}.jsonl`);
  const lines = [
    JSON.stringify({ type: "session", version: 3, id, timestamp: "2026-11-13T10:00:00.000Z", cwd }),
    JSON.stringify({ type: "message", id: "m1", parentId: null, timestamp: "2026-11-13T10:00:01.000Z", message: { role: "user", content: preview } }),
  ];
  fs.writeFileSync(file, lines.join("\n") + "\n");
  return file;
}

function makeApp(sessions = new Map()) {
  const io: PiBridgeIo = { send: () => {}, sendError: () => {}, sendEvent: () => {} };
  return createSessionsRoutes({
    hub: { io, sessions: sessions as never, pendingPlans: new Map() },
    version: "test",
  });
}

describe("session catalog（磁盘发现）", () => {
  test("列出 fixture 会话：id 归一化、消息数、预览", () => {
    writeSession();
    const list = listPersistedSessions().sessions;
    expect(list).toHaveLength(1);
    expect(list[0]!.session_id).toBe(SID);
    expect(list[0]!.message_count).toBe(2);
    expect(list[0]!.preview).toBe("重启前的问题");
    expect(findPersistedSession(SID)?.session_id).toBe(SID);
  });

  test("uuid（带连字符）也能归一化匹配与恢复", () => {
    const dashed = "01234567-89ab-cdef-0123-456789abcdef";
    writeSession(dashed);
    expect(normalizeSessionId(dashed)).toBe(SID);
    expect(findPersistedSession(SID)?.session_id).toBe(SID);
  });

  test("会话名随文件回读：重启后标题不退回 id", async () => {
    writeSession(SID, "重启前的问题", "排版与空态的收口");
    const list = listPersistedSessions().sessions;
    expect(list).toHaveLength(1);
    expect(list[0]!.name).toBe("排版与空态的收口");
    // 同一份磁盘数据经 REST 出去也要带 name（历史列表用它当标题）。
    const body = (await (await makeApp().request("/api/sessions/history")).json()) as {
      sessions: Array<{ name?: string }>;
    };
    expect(body.sessions[0]!.name).toBe("排版与空态的收口");
  });

  test("损坏文件跳过，不影响其它会话", () => {
    writeSession();
    const dir = sessionDir();
    fs.writeFileSync(path.join(dir, "broken.jsonl"), '{"type":"session","vers');
    const list = listPersistedSessions().sessions;
    expect(list.map((s) => s.session_id)).toEqual([SID]);
  });
});

describe("REST：history / resume / delete", () => {
  test("history 列磁盘会话且不外泄 file 字段", async () => {
    writeSession();
    const res = await makeApp().request("/api/sessions/history");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { sessions: Array<Record<string, unknown>>; has_more: boolean };
    expect(body.sessions).toHaveLength(1);
    expect(body.sessions[0]!.session_id).toBe(SID);
    expect(body.sessions[0]!.active).toBe(false);
    expect("file" in body.sessions[0]!).toBe(false);
  });

  test("history 支持 offset/query，并返回 has_more（S3 抽屉分页搜索）", async () => {
    writeSession(SID, "苹果采购清单");
    writeSession("fedcba9876543210fedcba9876543210", "香蕉库存");
    const app = makeApp();

    const first = (await (await app.request("/api/sessions/history?limit=1&offset=0")).json()) as {
      sessions: Array<{ session_id: string }>;
      has_more: boolean;
    };
    expect(first.sessions).toHaveLength(1);
    expect(first.has_more).toBe(true);

    const searched = (await (await app.request("/api/sessions/history?query=%E8%8B%B9%E6%9E%9C")).json()) as {
      sessions: Array<{ preview: string }>;
      has_more: boolean;
    };
    expect(searched.sessions).toHaveLength(1);
    expect(searched.sessions[0]!.preview).toContain("苹果");
    expect(searched.has_more).toBe(false);

    expect((await app.request("/api/sessions/history?offset=-1")).status).toBe(400);
  });

  test("history 的 active 跟随 hub 状态", async () => {
    writeSession();
    const sessions = new Map([[SID, {} as never]]);
    const res = await makeApp(sessions).request("/api/sessions/history");
    const body = (await res.json()) as { sessions: Array<{ active: boolean }> };
    expect(body.sessions[0]!.active).toBe(true);
  });

  test("resume 拒绝非法 id；未知历史 404", async () => {
    const app = makeApp();
    expect((await app.request("/api/sessions/not-hex/resume", { method: "POST" })).status).toBe(400);
    const missing = await app.request(`/api/sessions/${"0".repeat(32)}/resume`, { method: "POST" });
    expect(missing.status).toBe(404);
  });

  test("DELETE removes persisted session data and keeps another session intact", async () => {
    const other = "fedcba9876543210fedcba9876543210";
    const file = writeSession();
    const otherFile = writeSession(other);
    const source = "https://example.com/evidence";
    function seed(sessionId: string) {
      const material = addMaterial({ sessionId, kind: "text", title: "历史材料", content: "正文" });
      const runId = `run:${sessionId}`;
      const researchId = `research:${sessionId}`;
      const finding = { kind: "fact" as const, question: "Q", finding: "F", source, materialIds: [material.id], researchId, runId };
      putObject({ id: researchId, type: "research", sessionId, title: "R13", metadata: {
        runId, status: "reused", materialIds: [material.id], newMaterialIds: [], findings: [], sourceRefs: [],
      } });
      putObjectLink({ sessionId, fromId: researchId, toId: material.id, relation: "uses_material", runId });
      const scratchId = `memory:${sessionId}:scratch`;
      putObject({ id: scratchId, type: "memory", sessionId, title: "Temporary memory" });
      putObject({ id: `file:${sessionId}:removed`, type: "file", sessionId, title: "Removed" });
      expect(deleteObject(`file:${sessionId}:removed`, sessionId)).toBe(true);
      expect(saveDeckSnapshot(sessionId, { id: `snapshot:${sessionId}`, revision: 1 }).saved).toBe(true);
      expect(saveDocument({ sessionId, kind: "deck", payload: { slides: [], runbook: {} } }).saved).toBe(true);
      expect(saveDocument({ sessionId, kind: "canvas", payload: { elements: [], runbook: {} } }).saved).toBe(true);
      runRegistry.register(createAgentRun({ runId, sessionId, kind: "research", receipt: { researchId } }));
      runRegistry.register(createAgentRun({ runId: `task:${sessionId}`, sessionId, kind: "task", receipt: { researchId } }));
      expect(claimEvent(`event:${sessionId}`, sessionId)).toBe(true);
      rememberMaterialResearch(sessionId, [finding]);
      recordWebFetch(sessionId, source);
      return runId;
    }
    try {
      const run = seed(SID);
      const otherRun = seed(other);
      const tables = ["materials", "docs", "decks", "session_decks", "objects", "object_links", "agent_runs", "object_event_dedup", "object_tombstones"];
      const count = (table: string, sessionId: string) => openAgentStoreDb()
        .query<{ count: number }, [string]>(`SELECT count(*) AS count FROM ${table} WHERE session_id=?`).get(sessionId)!.count;
      for (const table of tables) expect(count(table, SID)).toBeGreaterThan(0);
      const otherCounts = tables.map((table) => count(table, other));
      const res = await makeApp().request(`/api/sessions/${SID}`, { method: "DELETE" });
      expect(res.status).toBe(200);
      expect(fs.existsSync(file)).toBe(false);
      expect(fs.existsSync(otherFile)).toBe(true);
      closeAgentStoreDbs();
      for (const table of tables) expect(count(table, SID)).toBe(0);
      expect(tables.map((table) => count(table, other))).toEqual(otherCounts);
      expect(runRegistry.get(run)).toBeNull();
      expect(runRegistry.get(`task:${SID}`)).toBeNull();
      expect(runRegistry.get(otherRun)).not.toBeNull();
      expect(pendingMaterialResearch(SID, "deck")).toBeNull();
      expect(pendingMaterialResearch(other, "deck")).not.toBeNull();
      expect(ledgerSize(SID)).toBe(0);
      expect(ledgerSize(other)).toBe(1);
      expect(cleanupSessionData(SID)).toEqual({ sessionId: SID, materials: 0, decks: 0, documents: 0, objects: 0, runs: 0, events: 0, errors: [] });
    } finally {
      cleanupSessionData(other);
      clearResearchLedger(SID);
    }
  });

  test("research POST reuses materials and GET reads bounded records after reopening SQLite", async () => {
    const other = "fedcba9876543210fedcba9876543210";
    writeSession("01234567-89ab-cdef-0123-456789abcdef");
    writeSession(other);
    const material = addMaterial({ sessionId: SID, kind: "text", title: "Budget", summary: "Budget evidence", content: "Budget source text" });
    const researchApp = createResearchRoutes();
    const call = (url: string, init?: RequestInit, remote = "127.0.0.1") => researchApp.fetch(
      new Request(`http://localhost${url}`, init), { server: { requestIP: () => ({ address: remote }) } },
    );
    const response = await call("/api/research?session_id=01234567-89AB-CDEF-0123-456789ABCDEF", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ task: "Budget", needs: ["Budget"], sourcePolicy: { allowWeb: false } }),
    });
    expect(response.status).toBe(200);
    const result = await response.json() as { researchId: string; runId: string; status: string; materialIds: string[]; receipt: unknown };
    try {
      expect(result).toMatchObject({ status: "reused", materialIds: [material.id], receipt: { materialIds: [material.id] } });
      closeAgentStoreDbs();
      const url = `/api/research/${result.researchId}`;
      const loaded = await call(`${url}?session_id=${SID}`);
      expect(loaded.status).toBe(200);
      expect(loaded.headers.get("Cache-Control")).toBe("no-store");
      const payload = await loaded.text();
      expect(payload.length).toBeLessThanOrEqual(8_000);
      const stored = JSON.parse(payload);
      expect(stored).toMatchObject({ session_id: SID, research: {
        researchId: result.researchId, runId: result.runId, status: "reused", materialIds: [material.id], newMaterialIds: [],
        findings: [{ materialIds: [material.id], source: { kind: "material", value: material.id } }],
        sourceRefs: [{ kind: "material", value: material.id }],
      } });
      for (const kind of ["deck", "canvas"] as const) {
        const pending = pendingMaterialResearch(SID, kind);
        expect(pending?.findings[0]?.researchId).toBe(result.researchId);
        expect(saveDocument({ sessionId: SID, kind, payload: { runbook: { research: pending?.findings } } }).saved).toBe(true);
      }
      expect(await (await call(`${url}?session_id=${SID}`)).json()).toEqual(stored);
      expect((await call(url)).status).toBe(400);
      expect((await call(`${url}?session_id=${SID}`, {}, "192.0.2.1")).status).toBe(403);
      expect((await call(`${url}?session_id=${other}`)).status).toBe(404);
      expect((await call(`/api/research/${material.id}?session_id=${SID}`)).status).toBe(404);
      putObject({ id: "legacy-research", type: "research", sessionId: SID, title: "Legacy research", metadata: { materialIds: [material.id] } });
      expect((await call(`/api/research/legacy-research?session_id=${SID}`)).status).toBe(404);
      expect((await makeApp().request(`/api/sessions/${SID}`, { method: "DELETE" })).status).toBe(200);
      expect((await call(`${url}?session_id=${SID}`)).status).toBe(404);
    } finally {
      cleanupSessionData(SID);
    }
  });

  test("已授权工作区中的历史会话会被列出，并可在该工作区删除", async () => {
    const workspace = path.join(dataDir, "project-workspace");
    fs.mkdirSync(workspace, { recursive: true });
    addWorkspaceRoot(workspace);
    const file = writeSessionIn(workspace);
    const app = makeApp();

    const history = (await (await app.request("/api/sessions/history")).json()) as {
      sessions: Array<{ session_id: string; cwd?: string }>;
    };
    const row = history.sessions.find((session) => session.session_id === SID);
    expect(row?.cwd).toBe(fs.realpathSync.native(workspace));

    const removed = await app.request(`/api/sessions/${SID}`, { method: "DELETE" });
    expect(removed.status).toBe(200);
    expect(fs.existsSync(file)).toBe(false);
  });
});
