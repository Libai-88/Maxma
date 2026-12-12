/**
 * routes/collab.ts — 协作分享 / 快照（api/routes/collab.py 的 Bun 直译，2.2h）。
 *
 * 数据：maxma.db 的 collab_shares / collab_snapshots 表（bun:sqlite 同库）。
 *
 * ## 分享链接的三道闸（此前全都没上锁）
 *
 * 旧实现只把 `password_protected` 存成布尔、`max_access` 存进库，**读取时一个
 * 都不判**：设了密码照样能读，`max_access: 1` 连读三次全是 200。数据库里那些
 * 字段看着像做了，实际只是记账。现在三闸都在 `GET /api/shares/:shareId` 上：
 *
 * 1. **密码** — 创建时 scrypt 派生（每行独立 salt），读取时比对。
 *    缺失或不匹配一律 401，不区分「没设密码」和「密码错了」以外的细节。
 * 2. **次数** — `max_access` 到顶后 410，且**先判后计数**：超额的那次不消耗额度。
 * 3. **过期** — `expires_at` 已过则 410。
 *
 * 计数只在**校验通过之后**自增，否则一次失败的猜测会把正常访问的额度吃掉。
 *
 * ## 快照存的是叶子指针，不是消息副本
 *
 * 旧实现 `content` 硬编码空串：快照存不下任何东西，也没有恢复端点——UI 上叫
 * 「快照」、提示语写「改动前先存一份」，实际上什么都恢复不了。
 *
 * 现在记录会话树上的 `leaf_id`。恢复时走引擎自带的分支导航（`navigate_tree`），
 * 条目原样保留（append-only），与 `/checkpoint restore` 同一机制。消息本体本来
 * 就在引擎的 JSONL 里，这里不存第二份——存副本反而会跟引擎的真实状态分叉。
 */

import { Hono } from "hono";
import * as crypto from "node:crypto";

import { getConnection, withTransaction } from "../db/core";
import type { PiSessionRecord } from "../../../bun-sidecar/src/kernel/bridge-pi";

interface CollabDeps {
  sessions: Map<string, PiSessionRecord>;
  /** 走内核 RPC（快照恢复要挪会话树的叶子）。 */
  callRpc: (method: string, params: Record<string, unknown>) => Promise<{
    ok: boolean;
    result?: unknown;
    error?: string;
  }>;
}

// ── 密码派生 ──────────────────────────────────────────────

const SCRYPT_KEYLEN = 32;

/** `scrypt$<salt-hex>$<hash-hex>`；每行独立 salt，不存明文也不存可逆值。 */
export function hashSharePassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

/** 恒定时间比对；格式不认识的派生值一律判失败（老数据没有 hash）。 */
export function verifySharePassword(password: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  let expected: Buffer;
  try {
    expected = Buffer.from(parts[2]!, "hex");
  } catch {
    return false;
  }
  if (expected.length !== SCRYPT_KEYLEN) return false;
  let actual: Buffer;
  try {
    actual = crypto.scryptSync(password, Buffer.from(parts[1]!, "hex"), SCRYPT_KEYLEN);
  } catch {
    return false;
  }
  return crypto.timingSafeEqual(actual, expected);
}

// ── 行映射 ────────────────────────────────────────────────

function shareRowToDict(row: Record<string, unknown>): Record<string, unknown> {
  return {
    share_id: row.id,
    session_id: row.session_id,
    created_by: row.created_by,
    created_at: row.created_at,
    expires_at: row.expires_at,
    access_mode: row.permission,
    password_protected: Boolean(row.password_protected),
    access_count: row.access_count,
    max_access: row.max_access,
    revoked: Boolean(row.revoked),
  };
}

function snapshotRowToDict(row: Record<string, unknown>): Record<string, unknown> {
  let contextUsage: unknown = { used: 0, capacity: 0 };
  try {
    contextUsage = JSON.parse(String(row.context_usage ?? "{}"));
  } catch {
    // 保持默认
  }
  return {
    snapshot_id: row.id,
    session_id: row.session_id,
    title: row.title,
    created_at: row.created_at,
    turn_count: row.turn_count,
    context_usage: contextUsage,
    leaf_id: row.leaf_id ?? null,
    /** 有没有可恢复的锚点：老快照（v14 之前）没有 leaf_id，只能看不能恢复。 */
    restorable: Boolean(row.leaf_id),
  };
}

/** 分享页在前端的真实路由（`web/src/router.tsx` 的 `/share/:id`）。 */
function shareUrlFor(shareId: string): string {
  return `/share/${shareId}`;
}

export function createCollabRoutes(deps: CollabDeps): Hono {
  const app = new Hono();

  // ── 分享链接 ──

  app.get("/api/sessions/:sessionId/shares", (c) => {
    const sessionId = c.req.param("sessionId");
    const db = getConnection();
    try {
      const rows = db
        .query(
          "SELECT * FROM collab_shares WHERE session_id = ? AND revoked = 0 ORDER BY created_at DESC",
        )
        .all(sessionId) as Array<Record<string, unknown>>;
      return c.json(rows.map(shareRowToDict));
    } finally {
      db.close();
    }
  });

  app.post("/api/sessions/:sessionId/shares", async (c) => {
    const sessionId = c.req.param("sessionId");
    const body = (await c.req.json().catch(() => ({}))) as {
      session_id?: string;
      access_mode?: string;
      expires_in_hours?: number | null;
      password?: string | null;
      max_access?: number | null;
    };
    const shareId = crypto.randomBytes(16).toString("base64url").slice(0, 22);
    const now = new Date();
    let expiresAt: string | null = null;
    if (body.expires_in_hours) {
      expiresAt = new Date(now.getTime() + body.expires_in_hours * 3600 * 1000).toISOString();
    }
    const passwordHash = body.password ? hashSharePassword(body.password) : null;
    const maxAccess =
      typeof body.max_access === "number" && Number.isFinite(body.max_access) && body.max_access > 0
        ? Math.floor(body.max_access)
        : null;

    withTransaction((db) => {
      db.query(
        "INSERT INTO collab_shares (id, session_id, share_url, created_at, expires_at, revoked, permission, created_by, password_protected, password_hash, access_count, max_access) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 0, ?)",
      ).run(
        shareId,
        sessionId,
        shareUrlFor(shareId),
        now.toISOString(),
        expiresAt,
        body.access_mode ?? "read",
        "current_user",
        passwordHash ? 1 : 0,
        passwordHash,
        maxAccess,
      );
    });

    return c.json({
      share_id: shareId,
      share_url: shareUrlFor(shareId),
      session_id: sessionId,
      created_by: "current_user",
      created_at: now.toISOString(),
      expires_at: expiresAt,
      access_mode: body.access_mode ?? "read",
      password_protected: Boolean(passwordHash),
      access_count: 0,
      max_access: maxAccess,
    });
  });

  app.get("/api/shares/:shareId", (c) => {
    const shareId = c.req.param("shareId");
    // 密码走 query 而不是头：分享页是浏览器直接打开的链接，不能带自定义头。
    const providedPassword = c.req.query("password") ?? "";
    const db = getConnection();
    try {
      const row = db
        .query("SELECT * FROM collab_shares WHERE id = ? AND revoked = 0")
        .get(shareId) as Record<string, unknown> | undefined;
      if (!row) return c.json({ detail: "Share not found or revoked" }, 404);

      // 闸 3：过期
      if (row.expires_at) {
        const expires = new Date(String(row.expires_at));
        if (Number.isFinite(expires.getTime()) && expires.getTime() < Date.now()) {
          return c.json({ detail: "Share has expired" }, 410);
        }
      }

      // 闸 1：密码
      if (row.password_protected) {
        if (!providedPassword) {
          return c.json({ detail: "Password required", password_required: true }, 401);
        }
        if (!verifySharePassword(providedPassword, row.password_hash as string | null)) {
          return c.json({ detail: "Password incorrect", password_required: true }, 401);
        }
      }

      // 闸 2：次数。先判后计数——超额那次不消耗额度。
      const maxAccess = typeof row.max_access === "number" ? row.max_access : null;
      const accessCount = typeof row.access_count === "number" ? row.access_count : 0;
      if (maxAccess !== null && accessCount >= maxAccess) {
        return c.json({ detail: "Share access limit reached" }, 410);
      }

      // 三闸都过了才计数。
      db.query("UPDATE collab_shares SET access_count = access_count + 1 WHERE id = ?").run(shareId);
      const share = shareRowToDict({ ...row, access_count: accessCount + 1 });

      // 会话消息：pi 会话 in-process 直查。后端重启后会话不在内存里，不能再用
      // 空数组冒充"空会话"——那是读不到，不是没有消息。
      const record = deps.sessions.get(row.session_id as string);
      const messages = record ? record.session.messages : [];
      return c.json({
        share,
        session_id: row.session_id,
        messages,
        live: Boolean(record),
        ...(record ? {} : { live_reason: '会话未在当前进程中驻留，消息暂不可读' }),
      });
    } finally {
      db.close();
    }
  });

  app.delete("/api/shares/:shareId", (c) => {
    const shareId = c.req.param("shareId");
    withTransaction((db) => {
      const row = db.query("SELECT id FROM collab_shares WHERE id = ?").get(shareId);
      if (!row) {
        throw Object.assign(new Error("Share not found"), { status: 404 });
      }
      db.query("UPDATE collab_shares SET revoked = 1 WHERE id = ?").run(shareId);
    });
    return c.json({ ok: true });
  });

  // ── 快照 ──

  app.get("/api/sessions/:sessionId/snapshots", (c) => {
    const sessionId = c.req.param("sessionId");
    const db = getConnection();
    try {
      const rows = db
        .query("SELECT * FROM collab_snapshots WHERE session_id = ? ORDER BY created_at DESC")
        .all(sessionId) as Array<Record<string, unknown>>;
      return c.json(rows.map(snapshotRowToDict));
    } finally {
      db.close();
    }
  });

  app.post("/api/sessions/:sessionId/snapshots", async (c) => {
    const sessionId = c.req.param("sessionId");
    const body = (await c.req.json().catch(() => ({}))) as { title?: string };
    const snapshotId = crypto.randomBytes(16).toString("base64url").slice(0, 22);
    const now = new Date();

    // 叶子指针来自真实会话状态；会话不在进程里时没有可恢复的锚点，
    // 只记元数据（restorable=false），不假装存了什么。
    const record = deps.sessions.get(sessionId);
    const leafId = record ? record.session.sessionManager.getLeafId() : null;
    const turnCount = record ? record.session.messages.length : 0;

    const contextUsage = { used: 0, capacity: 0 };
    withTransaction((db) => {
      db.query(
        "INSERT INTO collab_snapshots (id, session_id, title, content, created_at, turn_count, context_usage, leaf_id) VALUES (?, ?, ?, '', ?, ?, ?, ?)",
      ).run(snapshotId, sessionId, body.title ?? "", now.toISOString(), turnCount, JSON.stringify(contextUsage), leafId);
    });

    return c.json({
      snapshot_id: snapshotId,
      session_id: sessionId,
      title: body.title ?? "",
      created_at: now.toISOString(),
      turn_count: turnCount,
      context_usage: contextUsage,
      leaf_id: leafId,
      restorable: Boolean(leafId),
    });
  });

  /**
   * 恢复到某个快照。
   *
   * 走引擎的 `navigate_tree`：把叶子挪回快照记录的条目，后续追加形成新分支。
   * 条目不删除（append-only），所以「恢复」本身也可以再被恢复到——不会因为
   * 一次误操作把历史抹掉。
   */
  app.post("/api/snapshots/:snapshotId/restore", async (c) => {
    const snapshotId = c.req.param("snapshotId");
    const db = getConnection();
    let row: Record<string, unknown> | undefined;
    try {
      row = db.query("SELECT * FROM collab_snapshots WHERE id = ?").get(snapshotId) as
        | Record<string, unknown>
        | undefined;
    } finally {
      db.close();
    }
    if (!row) return c.json({ detail: "Snapshot not found" }, 404);

    const sessionId = String(row.session_id);
    const leafId = row.leaf_id ? String(row.leaf_id) : "";
    if (!leafId) {
      return c.json(
        { detail: "该快照没有可恢复的位置（创建时会话不在运行中），只能查看" },
        409,
      );
    }
    if (!deps.sessions.has(sessionId)) {
      return c.json({ detail: "会话不在运行中，先打开该会话再恢复" }, 409);
    }

    const result = await deps.callRpc("navigate_tree", { session_id: sessionId, target_id: leafId });
    if (!result.ok) {
      return c.json({ detail: `恢复失败：${result.error ?? "未知错误"}` }, 500);
    }
    return c.json({ ok: true, snapshot_id: snapshotId, session_id: sessionId, leaf_id: leafId });
  });

  app.delete("/api/snapshots/:snapshotId", (c) => {
    const snapshotId = c.req.param("snapshotId");
    withTransaction((db) => {
      const row = db.query("SELECT id FROM collab_snapshots WHERE id = ?").get(snapshotId);
      if (!row) {
        throw Object.assign(new Error("Snapshot not found"), { status: 404 });
      }
      db.query("DELETE FROM collab_snapshots WHERE id = ?").run(snapshotId);
    });
    return c.json({ ok: true });
  });

  return app;
}
