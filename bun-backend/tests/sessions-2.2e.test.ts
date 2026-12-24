/**
 * tests/sessions-2.2e.test.ts — 会话门面路由单测（阶段 2.2e）。
 *
 * 覆盖：创建/列表/详情/权限模式/消息 role 映射/undo 409/context-usage/
 * 清空/删除。kernel in-process（跨目录 import），无端口绑定。
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { authHeaderFor } from "./_helpers/auth";
import { resetDbInitForTest } from "../src/db/core";
import { addMaterial, closeAgentStoreDbs, listMaterials } from "../../bun-sidecar/src/store/agent-store";

let dataDir = "";
let prevDataDir: string | undefined;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-sess-"));
  prevDataDir = process.env.MAXMA_DATA_DIR;
  process.env.MAXMA_DATA_DIR = dataDir;
  fs.mkdirSync(path.join(dataDir, "api", "data"), { recursive: true });
});

afterEach(() => {
  closeAgentStoreDbs();
  resetDbInitForTest();
  if (prevDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = prevDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function makeApp() {
  const { createApp } = await import("../src/server");
  return createApp();
}
/** 读 auth token 生成鉴权头（实现见 tests/_helpers/auth.ts，勿再手搓 sqlite 类型桩）。 */
function authHeader(): Record<string, string> {
  return authHeaderFor(dataDir);
}

describe("sessions 门面（阶段 2.2e）", () => {
  test("POST /api/sessions 创建 → 列表/详情/消息", async () => {
    const app = await makeApp();
    const h = authHeader();

    const created = (await (
      await app.request("/api/sessions", { method: "POST", headers: h })
    ).json()) as { session_id: string; engine: string };
    expect(created.session_id).toBeTruthy();
    expect(created.engine).toBe("pi");

    const list = (await (await app.request("/api/sessions", { headers: h })).json()) as {
      sessions: Array<{ session_id: string; engine: string }>;
    };
    expect(list.sessions.some((s) => s.session_id === created.session_id)).toBe(true);

    const detail = await app.request(`/api/sessions/${created.session_id}`, { headers: h });
    const d = (await detail.json()) as { message_count: number; has_active_agent: boolean };
    expect(d.has_active_agent).toBe(false);

    const msgs = (await (
      await app.request(`/api/sessions/${created.session_id}/messages?limit=10`, { headers: h })
    ).json()) as { messages: unknown[]; total: number; source: string };
    expect(msgs.source).toBe("sidecar");
    expect(Array.isArray(msgs.messages)).toBe(true);

    // limit 越界 → 400（PARAM-RANGE-001）
    const bad = await app.request(`/api/sessions/${created.session_id}/messages?limit=0`, { headers: h });
    expect(bad.status).toBe(400);

    // HISTORY-CURSOR-001：before 必须是非负整数；合法值透传并回 start_index/has_more
    const badBefore = await app.request(`/api/sessions/${created.session_id}/messages?before=-1`, { headers: h });
    expect(badBefore.status).toBe(400);
    const badBeforeText = await app.request(`/api/sessions/${created.session_id}/messages?before=abc`, { headers: h });
    expect(badBeforeText.status).toBe(400);
    const paged = (await (
      await app.request(`/api/sessions/${created.session_id}/messages?limit=5&before=0`, { headers: h })
    ).json()) as { messages: unknown[]; start_index: number; has_more: boolean };
    expect(paged.messages).toEqual([]);
    expect(paged.start_index).toBe(0);
    expect(paged.has_more).toBe(false);
  });

  test("POST /api/sessions 支持显式工作区，并在创建/列表/详情返回真实 cwd", async () => {
    const app = await makeApp();
    const h = { "content-type": "application/json", ...authHeader() };
    const workspace = fs.mkdtempSync(path.join(dataDir, "workspace-"));
    const expectedCwd = fs.realpathSync.native(workspace);

    const createdResp = await app.request("/api/sessions", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ cwd: workspace }),
    });
    expect(createdResp.status).toBe(200);
    const created = (await createdResp.json()) as { session_id: string; cwd?: string };
    expect(created.cwd).toBe(expectedCwd);

    const list = (await (await app.request("/api/sessions", { headers: h })).json()) as {
      sessions: Array<{ session_id: string; cwd?: string }>;
      default_cwd?: string;
    };
    expect(list.default_cwd).toBeTruthy();
    expect(list.sessions.find((session) => session.session_id === created.session_id)?.cwd).toBe(expectedCwd);

    const detail = (await (
      await app.request(`/api/sessions/${created.session_id}`, { headers: h })
    ).json()) as { cwd?: string };
    expect(detail.cwd).toBe(expectedCwd);

    const invalid = await app.request("/api/sessions", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ cwd: path.join(workspace, "missing") }),
    });
    expect(invalid.status).toBe(400);
    expect(((await invalid.json()) as { detail?: string }).detail).toContain("不存在");

    const notFolder = path.join(workspace, "note.txt");
    fs.writeFileSync(notFolder, "x");
    const invalidFile = await app.request("/api/sessions", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ cwd: notFolder }),
    });
    expect(invalidFile.status).toBe(400);

    await app.request(`/api/sessions/${created.session_id}`, { method: "DELETE", headers: h });
  });

  test("POST /api/sessions {cwd:null} 明确使用应用默认目录，不受旧设置影响", async () => {
    const app = await makeApp();
    const h = { "content-type": "application/json", ...authHeader() };
    const custom = path.join(dataDir, "custom-workspace");
    fs.mkdirSync(custom, { recursive: true });
    const set = await app.request("/api/settings", {
      method: "PUT",
      headers: h,
      body: JSON.stringify({ path: "workspace.root", value: custom }),
    });
    expect(set.status).toBe(200);

    const createdResp = await app.request("/api/sessions", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ cwd: null }),
    });
    expect(createdResp.status).toBe(200);
    const created = (await createdResp.json()) as { session_id: string; cwd?: string };
    expect(created.cwd).toBe(fs.realpathSync.native(dataDir));

    await app.request(`/api/sessions/${created.session_id}`, { method: "DELETE", headers: h });
    await app.request("/api/settings", {
      method: "PUT",
      headers: h,
      body: JSON.stringify({ path: "workspace.root", value: "" }),
    });
  });

  test("权限模式：GET/PUT 4 档 + 非法值 422", async () => {
    const app = await makeApp();
    const h = { "content-type": "application/json", ...authHeader() };
    const created = (await (
      await app.request("/api/sessions", { method: "POST", headers: h })
    ).json()) as { session_id: string };

    const get = await app.request(`/api/sessions/${created.session_id}/permission-mode`, { headers: h });
    const g = (await get.json()) as {
      session_id: string;
      permission_mode: string;
      available_permission_modes: string[];
    };
    // 可用性由清单表达，不再有恒为 true 的 `enabled`（那个字段以前和前端读的
    // `permission_modes_enabled` 对不上，控件因此恒禁用——见
    // tests/permission-mode-contract.test.ts）。
    expect(g.available_permission_modes.length).toBeGreaterThan(0);
    expect(["read_only", "ask", "operate", "auto"]).toContain(g.permission_mode);

    const put = await app.request(`/api/sessions/${created.session_id}/permission-mode`, {
      method: "PUT",
      headers: h,
      body: JSON.stringify({ permission_mode: "operate" }),
    });
    expect(((await put.json()) as { permission_mode: string }).permission_mode).toBe("operate");
    const bad = await app.request(`/api/sessions/${created.session_id}/permission-mode`, {
      method: "PUT",
      headers: h,
      body: JSON.stringify({ permission_mode: "god" }),
    });
    expect(bad.status).toBe(422);
  });

  test("context-usage / 清空 / 删除", async () => {
    const app = await makeApp();
    const h = authHeader();
    const created = (await (
      await app.request("/api/sessions", { method: "POST", headers: h })
    ).json()) as { session_id: string };
    const sid = created.session_id;

    const usage = (await (
      await app.request(`/api/sessions/${sid}/context-usage`, { headers: h })
    ).json()) as { estimated_tokens: number; max_tokens: number; message_count: number; source?: string };
    // CTX-USAGE-001：上下文用量改由引擎的 getContextUsage() 提供权威值，
    // 不再无条件用"字符数/2"估算。所以这里的窗口大小是**引擎给的**（随模型变化），
    // 不再是写死的 256000 —— 旧断言把估算口径当成了契约。
    //
    // 新不变量：窗口必须来自引擎（正数），且新会话的已用 token 为 0。
    expect(usage.source).toBe("engine");
    expect(usage.max_tokens).toBeGreaterThan(0);
    expect(usage.estimated_tokens).toBe(0);

    const cleared = (await (
      await app.request(`/api/sessions/${sid}/messages`, { method: "DELETE", headers: h })
    ).json()) as { status: string };
    expect(cleared.status).toBe("cleared");

    const deleted = (await (
      await app.request(`/api/sessions/${sid}`, { method: "DELETE", headers: h })
    ).json()) as { status: string };
    expect(deleted.status).toBe("deleted");

    const gone = await app.request(`/api/sessions/${sid}`, { headers: h });
    expect(gone.status).toBe(404);
  });

  test("会话名：PUT 后列表与详情都带 name；空串即清除", async () => {
    const app = await makeApp();
    const h = { "content-type": "application/json", ...authHeader() };
    const created = (await (
      await app.request("/api/sessions", { method: "POST", headers: h })
    ).json()) as { session_id: string };
    const sid = created.session_id;

    // 新会话没有名字，也没有消息：两个字段都要有，且都是空串（不是 undefined）。
    const listBefore = (await (await app.request("/api/sessions", { headers: h })).json()) as {
      sessions: Array<{ session_id: string; name?: string; preview?: string }>;
    };
    const row = listBefore.sessions.find((s) => s.session_id === sid);
    expect(row?.name).toBe("");
    expect(row?.preview).toBe("");

    const renamed = (await (
      await app.request(`/api/sessions/${sid}/name`, {
        method: "PUT",
        headers: h,
        body: JSON.stringify({ name: "排版与空态的收口" }),
      })
    ).json()) as { session_id: string; name: string | null };
    expect(renamed.name).toBe("排版与空态的收口");

    // 改完之后列表与详情必须立刻回读得到——否则前端刷新一次就又退回 id。
    const listAfter = (await (await app.request("/api/sessions", { headers: h })).json()) as {
      sessions: Array<{ session_id: string; name?: string }>;
    };
    expect(listAfter.sessions.find((s) => s.session_id === sid)?.name).toBe("排版与空态的收口");
    const detail = (await (await app.request(`/api/sessions/${sid}`, { headers: h })).json()) as { name?: string };
    expect(detail.name).toBe("排版与空态的收口");

    // 空串 = 清除（官方语义：写 undefined），读回来必须是空串。
    const cleared = (await (
      await app.request(`/api/sessions/${sid}/name`, {
        method: "PUT",
        headers: h,
        body: JSON.stringify({ name: "" }),
      })
    ).json()) as { name: string | null };
    expect(cleared.name).toBeNull();
    const listCleared = (await (await app.request("/api/sessions", { headers: h })).json()) as {
      sessions: Array<{ session_id: string; name?: string }>;
    };
    expect(listCleared.sessions.find((s) => s.session_id === sid)?.name).toBe("");
  });

  test("import：JSONL 落成新会话并立即 resume，不覆盖当前会话", async () => {
    const app = await makeApp();
    const h = { "content-type": "application/json", ...authHeader() };

    const content = [
      JSON.stringify({
        type: "session",
        version: 3,
        id: "source-import-session",
        timestamp: "2026-12-13T00:00:00.000Z",
        cwd: path.join(dataDir, "project"),
      }),
      JSON.stringify({
        type: "message",
        id: "u1",
        parentId: null,
        timestamp: "2026-12-13T00:00:01.000Z",
        message: { role: "user", content: "从 JSONL 导入的历史" },
      }),
    ].join("\n");
    fs.mkdirSync(path.join(dataDir, "project"), { recursive: true });

    const importResp = await app.request("/api/sessions/import", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ content }),
    });
    const imported = (await importResp.json()) as { session_id: string; entry_count: number; active: boolean; detail?: string };
    expect(imported.detail).toBeUndefined();
    expect(imported.session_id).toBeTruthy();
    expect(imported.entry_count).toBe(1);
    expect(imported.active).toBe(true);

    const detail = (await (
      await app.request(`/api/sessions/${imported.session_id}`, { headers: h })
    ).json()) as { has_active_agent: boolean; message_count: number };
    expect(detail.message_count).toBe(1);
    await app.request(`/api/sessions/${imported.session_id}`, { method: "DELETE", headers: h });
  });

  test("shell：前端新会话 id 尚不在内核时也能直接执行", async () => {
    const app = await makeApp();
    const h = { "content-type": "application/json", ...authHeader() };
    const sid = crypto.randomUUID().replace(/-/g, "");

    const resp = await app.request(`/api/sessions/${sid}/shell`, {
      method: "POST",
      headers: h,
      body: JSON.stringify({ command: "echo maxma-lazy-shell-ok" }),
    });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { session_id: string; ok: boolean; output: string; exit_code: number | null };
    expect(body.session_id).toBe(sid);
    expect(body.ok).toBe(true);
    expect(body.output).toContain("maxma-lazy-shell-ok");
    expect(body.exit_code).toBe(0);

    // 没有命令在跑时 abort 是幂等的：返回 aborted=false，而不是 503/404。
    const abort = await app.request(`/api/sessions/${sid}/shell/abort`, {
      method: "POST",
      headers: h,
      body: "{}",
    });
    expect(abort.status).toBe(200);
    const abortBody = (await abort.json()) as { ok: boolean; aborted: boolean; running: boolean };
    expect(abortBody).toMatchObject({ ok: true, aborted: false, running: false });

    await app.request(`/api/sessions/${sid}`, { method: "DELETE", headers: h });
  });

  test("batch-delete：best-effort 批量删除", async () => {
    const app = await makeApp();
    const h = { "content-type": "application/json", ...authHeader() };
    const s1 = (await (
      await app.request("/api/sessions", { method: "POST", headers: h })
    ).json()) as { session_id: string };
    const s2 = (await (
      await app.request("/api/sessions", { method: "POST", headers: h })
    ).json()) as { session_id: string };
    addMaterial({ sessionId: s1.session_id, kind: "text", title: "batch", content: "content" });
    addMaterial({ sessionId: s2.session_id, kind: "image", title: "batch image", content: "data:image/png;base64,AA==" });

    const batch = (await (
      await app.request("/api/sessions/batch-delete", {
        method: "POST",
        headers: h,
        body: JSON.stringify({ session_ids: [s1.session_id, s2.session_id, "ghost"] }),
      })
    ).json()) as { deleted: string[]; count: number };
    expect(batch.count).toBe(2);
    expect(batch.deleted).toContain(s1.session_id);
    expect(batch.deleted).not.toContain("ghost");
    expect(listMaterials(s1.session_id)).toEqual([]);
    expect(listMaterials(s2.session_id)).toEqual([]);
  });

  test("clear-temp removes materials for every in-memory session", async () => {
    const app = await makeApp();
    const h = authHeader();
    const first = (await (await app.request("/api/sessions", { method: "POST", headers: h })).json()) as { session_id: string };
    const second = (await (await app.request("/api/sessions", { method: "POST", headers: h })).json()) as { session_id: string };
    addMaterial({ sessionId: first.session_id, kind: "text", title: "first", content: "content" });
    addMaterial({ sessionId: second.session_id, kind: "text", title: "second", content: "content" });

    const cleared = (await (await app.request("/api/sessions/clear-temp", { method: "POST", headers: h })).json()) as { deleted: string[]; count: number };
    expect(cleared.count).toBe(cleared.deleted.length);
    expect(cleared.count).toBeGreaterThanOrEqual(2);
    expect(cleared.deleted).toContain(first.session_id);
    expect(cleared.deleted).toContain(second.session_id);
    expect(listMaterials(first.session_id)).toEqual([]);
    expect(listMaterials(second.session_id)).toEqual([]);
  });

  test("single delete also removes the session materials", async () => {
    const app = await makeApp();
    const h = authHeader();
    const created = (await (await app.request("/api/sessions", { method: "POST", headers: h })).json()) as { session_id: string };
    addMaterial({ sessionId: created.session_id, kind: "text", title: "single", content: "content" });

    const deleted = await app.request(`/api/sessions/${created.session_id}`, { method: "DELETE", headers: h });
    expect(deleted.status).toBe(200);
    expect(listMaterials(created.session_id)).toEqual([]);
  });

  test("batch-delete 同时删除磁盘持久化会话，避免重启后复活", async () => {
    const app = await makeApp();
    const h = { "content-type": "application/json", ...authHeader() };
    const workspace = path.join(dataDir, "project");
    fs.mkdirSync(workspace, { recursive: true });
    const { addWorkspaceRoot } = await import("../src/services/workspace-store");
    addWorkspaceRoot(workspace, "批量删除测试工作区");
    const content = [
      JSON.stringify({
        type: "session",
        version: 3,
        id: "source-batch-delete",
        timestamp: "2026-12-13T00:00:00.000Z",
        cwd: workspace,
      }),
      JSON.stringify({
        type: "message",
        id: "m1",
        parentId: null,
        timestamp: "2026-12-13T00:00:01.000Z",
        message: { role: "user", content: "导入后应被批量删除" },
      }),
    ].join("\n");
    const importedResp = await app.request("/api/sessions/import", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ content, cwd: workspace }),
    });
    expect(importedResp.status).toBe(200);
    const imported = (await importedResp.json()) as { session_id: string; session_file: string };
    expect(fs.existsSync(imported.session_file)).toBe(true);
    const persistedPath = imported.session_file;

    const batch = (await (
      await app.request("/api/sessions/batch-delete", {
        method: "POST",
        headers: h,
        body: JSON.stringify({ session_ids: [imported.session_id] }),
      })
    ).json()) as { deleted: string[]; count: number };
    expect(batch.count).toBe(1);
    expect(batch.deleted).toContain(imported.session_id);
    expect(fs.existsSync(persistedPath)).toBe(false);
  });
});
