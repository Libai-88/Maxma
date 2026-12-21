/**
 * tests/collab.test.ts — 协作分享与快照的完整性。
 *
 * 这一层此前**一条测试都没有**，而它恰好是安全相关的：分享链接带密码、限次数、
 * 会过期，全部由这里判。旧实现的实测行为是——设了密码不校验、`max_access: 1`
 * 连读三次全是 200。所以这里的重点不是 CRUD，而是「这三道闸真的关上了」。
 *
 * 快照那半边同理：旧实现把 `content` 写死成空串且没有恢复端点，UI 却写着
 * 「改动前先存一份」。现在存的是会话树叶子指针，恢复走 `navigate_tree`。
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Hono } from "hono";
import type { PiSessionRecord } from "../../bun-sidecar/src/kernel/bridge-pi";

import { authHeaderFor } from "./_helpers/auth";
import { createCollabRoutes, hashSharePassword, verifySharePassword } from "../src/routes/collab";

let dataDir = "";
let prevDataDir: string | undefined;
let prevBundleDir: string | undefined;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-collab-"));
  prevDataDir = process.env.MAXMA_DATA_DIR;
  prevBundleDir = process.env.MAXMA_BUNDLE_DIR;
  process.env.MAXMA_DATA_DIR = dataDir;
  process.env.MAXMA_BUNDLE_DIR = dataDir;
  fs.mkdirSync(path.join(dataDir, "api", "data"), { recursive: true });
  // 建表（含 v14 的 password_hash / leaf_id 两列）。测试直接打路由、不经过
  // createApp()，所以这里要自己跑一遍迁移——顺带把 v14 的幂等性也覆盖到。
  const { initializeDatabase } = require("../src/db/core") as typeof import("../src/db/core");
  initializeDatabase();
});

afterEach(() => {
  if (prevDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = prevDataDir;
  if (prevBundleDir === undefined) delete process.env.MAXMA_BUNDLE_DIR;
  else process.env.MAXMA_BUNDLE_DIR = prevBundleDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const SESSION_ID = "a".repeat(32);

/** 只带 collab 路由的 app：不拉起整个后端，也不需要真实会话。 */
function makeApp(opts: {
  sessions?: Map<string, PiSessionRecord>;
  callRpc?: (method: string, params: Record<string, unknown>) => Promise<{
    ok: boolean;
    result?: unknown;
    error?: string;
  }>;
} = {}): Hono {
  return createCollabRoutes({
    sessions: opts.sessions ?? new Map(),
    callRpc: opts.callRpc ?? (async () => ({ ok: true })),
  });
}

function sessionRecord(leafId: string | null, messageCount = 3): PiSessionRecord {
  return {
    session: {
      sessionManager: { getLeafId: () => leafId },
      messages: Array.from({ length: messageCount }, (_, i) => ({ role: "user", content: `m${i}` })),
    },
  } as unknown as PiSessionRecord;
}

function liveSessions(messageCount = 2): Map<string, PiSessionRecord> {
  return new Map([[SESSION_ID, sessionRecord("leaf-live", messageCount)]]);
}

async function createShare(
  app: Hono,
  body: Record<string, unknown>,
): Promise<{ id: string; body: { share_id: string; share_url: string } }> {
  const res = await app.request(`/api/sessions/${SESSION_ID}/shares`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as { share_id: string; share_url: string };
  return { id: json.share_id, body: json };
}

// ── 密码派生 ─────────────────────────────────────────────

describe("分享密码派生", () => {
  test("派生值不含明文，且能被验证", () => {
    const stored = hashSharePassword("s3cret");
    expect(stored.startsWith("scrypt$")).toBe(true);
    expect(stored.includes("s3cret")).toBe(false);
    expect(verifySharePassword("s3cret", stored)).toBe(true);
    expect(verifySharePassword("s3cre", stored)).toBe(false);
    expect(verifySharePassword("s3cret!", stored)).toBe(false);
  });

  test("同一密码两次派生的 salt 不同（不可复用彩虹表）", () => {
    const a = hashSharePassword("same");
    const b = hashSharePassword("same");
    expect(a).not.toBe(b);
    expect(verifySharePassword("same", a)).toBe(true);
    expect(verifySharePassword("same", b)).toBe(true);
  });

  test("缺失或格式异常的派生值一律判失败", () => {
    expect(verifySharePassword("x", null)).toBe(false);
    expect(verifySharePassword("x", "")).toBe(false);
    expect(verifySharePassword("x", "plaintext")).toBe(false);
    expect(verifySharePassword("x", "scrypt$zz$zz")).toBe(false);
  });
});

// ── 三道闸 ───────────────────────────────────────────────

describe("分享读取的三道闸", () => {
  test("没设密码：直接可读，返回前端的真实路由", async () => {
    const app = makeApp({ sessions: liveSessions() });
    const { id, body } = await createShare(app, { access_mode: "read" });
    // 后端曾经返回 /collab/shares/<id>，而前端路由是 /share/:id —— 复制出去 404。
    expect(body.share_url).toBe(`/share/${id}`);

    const res = await app.request(`/api/shares/${id}`);
    expect(res.status).toBe(200);
    const payload = (await res.json()) as { live: boolean; messages: unknown[] };
    expect(payload.live).toBe(true);
    expect(payload.messages).toHaveLength(2);
  });

  test("设了密码：不带密码 401，带错密码 401，带对密码 200", async () => {
    const app = makeApp({ sessions: liveSessions() });
    const { id } = await createShare(app, { password: "secret" });

    const noPassword = await app.request(`/api/shares/${id}`);
    expect(noPassword.status).toBe(401);
    expect(((await noPassword.json()) as { password_required?: boolean }).password_required).toBe(true);

    const wrong = await app.request(`/api/shares/${id}/unlock`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "nope" }),
    });
    expect(wrong.status).toBe(401);

    // 密码不再接受 URL query（避免留在访问日志里）；正确密码走 POST 解锁。
    const viaQuery = await app.request(`/api/shares/${id}?password=secret`);
    expect(viaQuery.status).toBe(401);

    const right = await app.request(`/api/shares/${id}/unlock`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "secret" }),
    });
    expect(right.status).toBe(200);

    const viaHeader = await app.request(`/api/shares/${id}`, {
      headers: { "x-share-password": "secret" },
    });
    expect(viaHeader.status).toBe(200);
  });

  test("密码错误的尝试不消耗访问额度", async () => {
    const app = makeApp({ sessions: liveSessions() });
    const { id } = await createShare(app, { password: "secret", max_access: 1 });

    // 先错三次，再对一次——那一次必须仍然成功。
    for (let i = 0; i < 3; i++) {
      const wrong = await app.request(`/api/shares/${id}/unlock`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "bad" }),
      });
      expect(wrong.status).toBe(401);
    }
    const right = await app.request(`/api/shares/${id}/unlock`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "secret" }),
    });
    expect(right.status).toBe(200);
  });

  test("max_access 到顶后 410，且超额那次不计数", async () => {
    const app = makeApp({ sessions: liveSessions() });
    const { id } = await createShare(app, { max_access: 2 });

    const first = await app.request(`/api/shares/${id}`);
    expect(first.status).toBe(200);
    expect(((await first.json()) as { share: { access_count: number } }).share.access_count).toBe(1);

    const second = await app.request(`/api/shares/${id}`);
    expect(second.status).toBe(200);
    expect(((await second.json()) as { share: { access_count: number } }).share.access_count).toBe(2);

    // 第三次被拦；重复被拦不应该把 access_count 推过上限。
    const third = await app.request(`/api/shares/${id}`);
    expect(third.status).toBe(410);
    const fourth = await app.request(`/api/shares/${id}`);
    expect(fourth.status).toBe(410);
  });

  test("过期后 410", async () => {
    const app = makeApp({ sessions: liveSessions() });
    const { id } = await createShare(app, { expires_in_hours: 1 });

    // 直接把过期时间改到过去（不 sleep 真实时间）。
    const { getConnection } = await import("../src/db/core");
    const db = getConnection();
    try {
      db.query("UPDATE collab_shares SET expires_at = ? WHERE id = ?").run(
        new Date(Date.now() - 60_000).toISOString(),
        id,
      );
    } finally {
      db.close();
    }

    expect((await app.request(`/api/shares/${id}`)).status).toBe(410);
  });

  test("撤销后 404", async () => {
    const app = makeApp({ sessions: liveSessions() });
    const { id } = await createShare(app, {});
    expect((await app.request(`/api/shares/${id}`)).status).toBe(200);

    const del = await app.request(`/api/shares/${id}`, { method: "DELETE" });
    expect(del.status).toBe(200);
    expect((await app.request(`/api/shares/${id}`)).status).toBe(404);
  });

  test("不存在的分享 404", async () => {
    const app = makeApp();
    expect((await app.request("/api/shares/nope")).status).toBe(404);
    expect((await app.request("/api/shares/nope", { method: "DELETE" })).status).toBe(404);
    expect((await app.request("/api/snapshots/nope", { method: "DELETE" })).status).toBe(404);
  });

  test("会话离线且无法恢复时返回 503，不空冒充也不消耗访问额度", async () => {
    const sessions = liveSessions();
    const app = makeApp({ sessions });
    const { id } = await createShare(app, { max_access: 1 });
    sessions.clear();
    const res = await app.request(`/api/shares/${id}`);
    expect(res.status).toBe(503);
    expect(((await res.json()) as { detail: string }).detail).toContain("暂不可读取");

    const { getConnection } = await import("../src/db/core");
    const db = getConnection();
    try {
      const row = db.query("SELECT access_count FROM collab_shares WHERE id = ?").get(id) as { access_count: number };
      expect(row.access_count).toBe(0);
    } finally {
      db.close();
    }
  });
});

// ── 快照 ─────────────────────────────────────────────────

describe("快照", () => {
  test("创建时记录真实叶子指针与轮次，而不是空内容", async () => {
    const sessions = new Map<string, PiSessionRecord>([[SESSION_ID, sessionRecord("leaf-7", 5)]]);
    const app = makeApp({ sessions });

    const res = await app.request(`/api/sessions/${SESSION_ID}/snapshots`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "动手前" }),
    });
    expect(res.status).toBe(200);
    const created = (await res.json()) as { leaf_id: string; turn_count: number; restorable: boolean };
    expect(created.leaf_id).toBe("leaf-7");
    expect(created.turn_count).toBe(5);
    expect(created.restorable).toBe(true);
  });

  test("会话不在运行时创建：没有锚点，标明不可恢复", async () => {
    const app = makeApp();
    const res = await app.request(`/api/sessions/${SESSION_ID}/snapshots`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "离线" }),
    });
    const created = (await res.json()) as { leaf_id: string | null; restorable: boolean };
    expect(created.leaf_id).toBeNull();
    expect(created.restorable).toBe(false);
  });

  test("恢复走 navigate_tree，把叶子挪回快照位置", async () => {
    const sessions = new Map<string, PiSessionRecord>([[SESSION_ID, sessionRecord("leaf-7")]]);
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const app = makeApp({
      sessions,
      callRpc: async (method, params) => {
        calls.push({ method, params });
        return { ok: true };
      },
    });

    const created = (await (
      await app.request(`/api/sessions/${SESSION_ID}/snapshots`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "回到这里" }),
      })
    ).json()) as { snapshot_id: string };

    const restored = await app.request(`/api/snapshots/${created.snapshot_id}/restore`, { method: "POST" });
    expect(restored.status).toBe(200);
    expect(calls).toEqual([
      { method: "navigate_tree", params: { session_id: SESSION_ID, target_id: "leaf-7" } },
    ]);
  });

  test("没有锚点的老快照恢复时 409，不会假装成功", async () => {
    const app = makeApp();
    const created = (await (
      await app.request(`/api/sessions/${SESSION_ID}/snapshots`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "无锚点" }),
      })
    ).json()) as { snapshot_id: string };

    const res = await app.request(`/api/snapshots/${created.snapshot_id}/restore`, { method: "POST" });
    expect(res.status).toBe(409);
  });

  test("会话已不在进程里时恢复 409，并说明原因", async () => {
    const sessions = new Map<string, PiSessionRecord>([[SESSION_ID, sessionRecord("leaf-7")]]);
    const app = makeApp({ sessions });
    const created = (await (
      await app.request(`/api/sessions/${SESSION_ID}/snapshots`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "会话后来关了" }),
      })
    ).json()) as { snapshot_id: string };

    sessions.clear();
    const res = await app.request(`/api/snapshots/${created.snapshot_id}/restore`, { method: "POST" });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { detail: string };
    expect(body.detail).toContain("会话不在运行中");
  });

  test("恢复失败时返回 500 并带上内核错误原文", async () => {
    const sessions = new Map<string, PiSessionRecord>([[SESSION_ID, sessionRecord("leaf-7")]]);
    const app = makeApp({
      sessions,
      callRpc: async () => ({ ok: false, error: "navigateTree failed: boom" }),
    });
    const created = (await (
      await app.request(`/api/sessions/${SESSION_ID}/snapshots`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "x" }),
      })
    ).json()) as { snapshot_id: string };

    const res = await app.request(`/api/snapshots/${created.snapshot_id}/restore`, { method: "POST" });
    expect(res.status).toBe(500);
    expect(((await res.json()) as { detail: string }).detail).toContain("boom");
  });

  test("Agent 正在处理中时拒绝恢复快照且不调用内核 RPC", async () => {
    const record = sessionRecord("leaf-7");
    const sessions = new Map<string, PiSessionRecord>([[SESSION_ID, record]]);
    const calls: string[] = [];
    const app = makeApp({
      sessions,
      callRpc: async (method) => {
        calls.push(method);
        return { ok: true };
      },
    });
    const created = (await (
      await app.request(`/api/sessions/${SESSION_ID}/snapshots`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "忙碌时" }),
      })
    ).json()) as { snapshot_id: string };

    (record as unknown as { currentGuard?: unknown }).currentGuard = "running";
    const res = await app.request(`/api/snapshots/${created.snapshot_id}/restore`, { method: "POST" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { detail: string }).detail).toContain("处理中");
    expect(calls).toHaveLength(0);
  });

  test("列表带 restorable 标记；删除后 404", async () => {
    const sessions = new Map<string, PiSessionRecord>([[SESSION_ID, sessionRecord("leaf-1")]]);
    const app = makeApp({ sessions });
    const created = (await (
      await app.request(`/api/sessions/${SESSION_ID}/snapshots`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "a" }),
      })
    ).json()) as { snapshot_id: string };

    const list = (await (await app.request(`/api/sessions/${SESSION_ID}/snapshots`)).json()) as Array<{
      restorable: boolean;
    }>;
    expect(list).toHaveLength(1);
    expect(list[0]!.restorable).toBe(true);

    expect((await app.request(`/api/snapshots/${created.snapshot_id}`, { method: "DELETE" })).status).toBe(200);
    expect((await app.request(`/api/snapshots/${created.snapshot_id}/restore`, { method: "POST" })).status).toBe(404);
  });
});

// ── 鉴权边界 ─────────────────────────────────────────────

describe("鉴权边界", () => {
  test("分享读取端点不在无需鉴权的白名单里", async () => {
    // 密码保护只有在「外人拿不到 token」的前提下才成立。如果 /api/shares 被
    // 放进白名单，任何人都能枚举 shareId 读别人的会话。
    const { isWhitelistedForTest } = await import("../src/middleware/auth");
    expect(isWhitelistedForTest("/api/shares/abc", "GET")).toBe(false);
    expect(isWhitelistedForTest(`/api/sessions/${SESSION_ID}/shares`, "POST")).toBe(false);
  });

  test("本文件不绕过鉴权：直接调用路由时也不应依赖 token 校验来保证密码闸", () => {
    // 上面那组测试是不带 token 直接打路由的——密码闸必须自己站得住，
    // 不能假设中间件永远挡在外面。这里只锁这个前提本身。
    const stored = hashSharePassword("p");
    expect(verifySharePassword("", stored)).toBe(false);
  });
});
