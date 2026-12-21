/**
 * routes/audit-log.ts — 审计日志（api/routes/audit_log.py 的 Bun 直译，2.2）。
 *
 * 数据：api/data/audit_log.jsonl（追加写，经 bun-shared/log-sink 批量落盘）。
 * 旧版 audit_log.json 数组只读兼容：首次追加时迁移，不再整读整写。
 */

import { Hono } from "hono";
import type { Context } from "hono";
import * as fs from "node:fs";
import * as path from "node:path";

import { enqueueLogLine, flushLogSinkSync, setLogRotationLimit } from "../../../bun-shared/log-sink";
import { requestIsLoopback } from "../middleware/loopback";
import { getApiDataDir } from "../app-paths";
import { listWorkspaceRoots } from "../services/workspace-store";
import { listPathAllowlist } from "../services/path-allowlist";
import { PathPolicy } from "../../../bun-sidecar/src/kernel/path-policy";

const MAX_AUDIT_BYTES = 16 * 1024 * 1024;

function logPath(): string {
  return path.join(getApiDataDir(), "audit_log.json");
}

function jsonlPath(): string {
  return path.join(getApiDataDir(), "audit_log.jsonl");
}

function agentLogPath(): string {
  return path.join(getApiDataDir(), "agent_audit.jsonl");
}

function snapshotsDir(): string {
  return path.join(getApiDataDir(), "agent_snapshots");
}

function loadAgentRecords(limit = 2000): AuditRecord[] {
  try {
    const file = agentLogPath();
    if (!fs.existsSync(file)) return [];
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean);
    const records: AuditRecord[] = [];
    const selected = !Number.isFinite(limit) || limit <= 0 || limit >= lines.length
      ? lines
      : lines.slice(-limit);
    for (const line of selected) {
      try {
        const parsed = JSON.parse(line) as unknown;
        if (parsed && typeof parsed === "object") records.push(parsed as AuditRecord);
      } catch {
        // 单行损坏不拖垮整个审计页。
      }
    }
    return records;
  } catch {
    return [];
  }
}

type AuditRecord = Record<string, unknown>;

function loadLegacyRecords(): AuditRecord[] {
  try {
    const file = logPath();
    if (!fs.existsSync(file)) return [];
    const data = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return Array.isArray(data) ? (data as AuditRecord[]) : [];
  } catch {
    return [];
  }
}

function loadRecords(): AuditRecord[] {
  try {
    // API 是 read-after-write：把 50ms 批量窗口里的行先落盘，再读。
    flushLogSinkSync();
    const file = jsonlPath();
    if (!fs.existsSync(file)) return loadLegacyRecords();
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    const records: AuditRecord[] = [];
    for (const line of lines) {
      if (!line) continue;
      try {
        const parsed = JSON.parse(line) as unknown;
        if (parsed && typeof parsed === "object") records.push(parsed as AuditRecord);
      } catch {
        // 单行损坏不拖垮整页审计。
      }
    }
    return records;
  } catch {
    return [];
  }
}

function saveRecords(records: AuditRecord[]): void {
  flushLogSinkSync();
  const file = jsonlPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join("\n") + (records.length ? "\n" : ""), "utf8");
  try { fs.rmSync(logPath(), { force: true }); } catch { /* best effort */ }
  try { fs.rmSync(`${file}.1`, { force: true }); } catch { /* best effort */ }
}

/** 唯一的审计追加入口：REST 与会话门面都走这条追加写路径。 */
export function appendAuditRecord(record: AuditRecord): void {
  const file = jsonlPath();
  try {
    // 首次追加把旧 JSON 数组迁成 JSONL，历史记录不丢。
    if (!fs.existsSync(file)) {
      const legacy = loadLegacyRecords();
      if (legacy.length > 0) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, legacy.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
      }
    }
  } catch {
    // 迁移失败不阻断新记录。
  }
  // 轮转阈值在 sink 的 flush 里检查，热路径只剩入队一次内存写。
  setLogRotationLimit(file, MAX_AUDIT_BYTES);
  enqueueLogLine(file, JSON.stringify(record));
}

interface SnapshotMetadata {
  id: string;
  session_id: string;
  tool_call_id?: string;
  tool_name: string;
  path: string;
  existed: boolean;
  size: number;
  sha256?: string;
  created_at: number;
  truncated: boolean;
  content_base64?: string;
}

/**
 * 快照列表缓存：每次请求都递归 readdir + 解析全部 JSON 是 O(历史) 开销。
 * 目录签名（会话目录名 + mtime）不变、且未超过 TTL 时直接复用上次结果。
 */
const SNAPSHOT_CACHE_TTL_MS = 2000;
type SnapshotList = Array<Omit<SnapshotMetadata, "content_base64">>;
const snapshotCache = new Map<string, { sig: string; at: number; items: SnapshotList }>();

export function resetSnapshotCacheForTest(): void {
  snapshotCache.clear();
}

function snapshotDirSig(dir: string): string {
  const sessions = fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  return sessions
    .map((session) => {
      const full = path.join(dir, session.name);
      try {
        // 只用目录 mtime 不够：同一毫秒内写入的两个快照签名相同，2 秒缓存窗口里
        // 新快照会「看不见」。把文件数与最新文件 mtime 一起纳入签名。
        const files = fs.readdirSync(full);
        let newest = 0;
        for (const file of files) {
          try {
            newest = Math.max(newest, fs.statSync(path.join(full, file)).mtimeMs);
          } catch {
            // 文件正在被替换/删除，跳过即可，下一轮签名会重新计算
          }
        }
        return `${session.name}:${files.length}:${newest}`;
      } catch {
        return session.name;
      }
    })
    .sort()
    .join("|");
}

/**
 * 只读取快照 JSON 的元数据前缀，遇到 content_base64 就截断；绝不把 8 MiB
 * 级别的正文本体读进内存。agent-audit 写出的字段顺序里元数据总在正文之前。
 */
const SNAPSHOT_META_LIMIT = 64 * 1024;

function readSnapshotMeta(file: string): Omit<SnapshotMetadata, "content_base64"> | null {
  let fd: number;
  try {
    fd = fs.openSync(file, "r");
  } catch {
    return null;
  }
  try {
    const size = fs.fstatSync(fd).size;
    const toRead = Math.min(size, SNAPSHOT_META_LIMIT);
    if (toRead === 0) return null;
    const buffer = Buffer.allocUnsafe(toRead);
    const bytes = fs.readSync(fd, buffer, 0, toRead, 0);
    const text = buffer.toString("utf8", 0, bytes);
    const marker = /,\s*"content_base64"\s*:/.exec(text);
    let json: string;
    if (marker) {
      json = `${text.slice(0, marker.index)}}`;
    } else if (bytes >= size) {
      // 新文件快照没有正文键，整个文件就是元数据。
      json = text;
    } else {
      // 元数据异常臃肿：跳过，避免为列表读整份正文。
      return null;
    }
    const parsed = JSON.parse(json) as SnapshotMetadata;
    if (!parsed.id || typeof parsed.path !== "string") return null;
    const { content_base64: _content, ...meta } = parsed;
    return meta;
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

export function listSnapshots(): SnapshotList {
  const dir = snapshotsDir();
  if (!fs.existsSync(dir)) return [];
  const sig = snapshotDirSig(dir);
  const now = Date.now();
  const cached = snapshotCache.get(dir);
  if (cached && cached.sig === sig && now - cached.at < SNAPSHOT_CACHE_TTL_MS) return cached.items;
  const result: SnapshotList = [];
  for (const session of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!session.isDirectory()) continue;
    const sessionDir = path.join(dir, session.name);
    for (const file of fs.readdirSync(sessionDir, { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith(".json")) continue;
      const meta = readSnapshotMeta(path.join(sessionDir, file.name));
      if (meta) result.push(meta);
    }
  }
  result.sort((a, b) => b.created_at - a.created_at);
  const items = result.slice(0, 100);
  snapshotCache.set(dir, { sig, at: now, items });
  return items;
}

function findSnapshot(id: string): SnapshotMetadata | null {
  if (!/^snap_[A-Za-z0-9_]+$/.test(id)) return null;
  const dir = snapshotsDir();
  if (!fs.existsSync(dir)) return null;
  for (const session of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!session.isDirectory()) continue;
    const file = path.join(dir, session.name, `${id}.json`);
    if (!fs.existsSync(file)) continue;
    try {
      return JSON.parse(fs.readFileSync(file, "utf8")) as SnapshotMetadata;
    } catch {
      return null;
    }
  }
  return null;
}

function computeStats(records: AuditRecord[]): Record<string, unknown> {
  const byType = new Map<string, number>();
  const byStatus = new Map<string, number>();
  const targets = new Map<string, number>();
  for (const r of records) {
    const type = String(r.type ?? "unknown");
    const status = String(r.status ?? "unknown");
    const target = String(r.target ?? "unknown");
    byType.set(type, (byType.get(type) ?? 0) + 1);
    byStatus.set(status, (byStatus.get(status) ?? 0) + 1);
    targets.set(target, (targets.get(target) ?? 0) + 1);
  }
  return {
    total: records.length,
    by_type: Object.fromEntries(byType),
    by_status: Object.fromEntries(byStatus),
    top_targets: [...targets.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([target, count]) => ({ target, count })),
  };
}

export function createAuditLogRoutes(): Hono {
  const app = new Hono();

  app.use("/api/audit-log/snapshots*", async (c, next) => {
    if (!requestIsLoopback(c)) {
      return c.json({ error: { code: "LOOPBACK_ONLY", message: "快照恢复仅允许本机访问" } }, 403);
    }
    return await next();
  });

  app.get("/api/audit-log", (c) => {
    let limit = 50;
    const limitRaw = c.req.query("limit");
    if (limitRaw !== undefined) {
      const n = Number(limitRaw);
      if (Number.isFinite(n) && n >= 1 && n <= 1000) limit = Math.floor(n);
    }
    const eventType = c.req.query("event_type");
    const since = c.req.query("since");

    let records = [...loadRecords(), ...loadAgentRecords()];
    if (eventType) records = records.filter((r) => r.type === eventType);
    if (since) records = records.filter((r) => String(r.timestamp ?? "") >= since);

    records = records.sort((a, b) => String(b.timestamp ?? "").localeCompare(String(a.timestamp ?? "")));
    return c.json({ records: records.slice(0, limit) });
  });

  app.get("/api/audit-log/stats", (c) => {
    return c.json({ stats: computeStats([...loadRecords(), ...loadAgentRecords(Number.POSITIVE_INFINITY)]) });
  });

  app.post("/api/audit-log/clear", (c) => {
    const records = loadRecords();
    const agentRecords = loadAgentRecords();
    const deleted = records.length + agentRecords.length;
    saveRecords([]);
    try { fs.rmSync(agentLogPath(), { force: true }); } catch { /* best effort */ }
    return c.json({ status: "ok", deleted });
  });

  app.get("/api/audit-log/snapshots", (c) => {
    return c.json({ snapshots: listSnapshots() });
  });

  app.post("/api/audit-log/snapshots/:id/restore", (c) => {
    const snapshot = findSnapshot(c.req.param("id"));
    if (!snapshot) return c.json({ error: { code: "SNAPSHOT_NOT_FOUND", message: "快照不存在" } }, 404);

    const roots = [
      ...listWorkspaceRoots().map((root) => root.realpath),
      ...listPathAllowlist().map((entry) => entry.realpath),
    ];
    if (roots.length === 0) {
      return c.json({ error: { code: "PATH_OUTSIDE_ROOT", message: "没有可用的授权工作区" } }, 403);
    }
    const policy = new PathPolicy({ roots });
    const decision = policy.check(snapshot.path, "write");
    if (!decision.allowed) {
      return c.json(
        { error: { code: decision.code ?? "PATH_OUTSIDE_ROOT", message: decision.reason ?? "快照目标不在授权工作区" } },
        403,
      );
    }

    try {
      fs.mkdirSync(path.dirname(snapshot.path), { recursive: true });
      if (!snapshot.existed) {
        const stat = fs.existsSync(snapshot.path) ? fs.lstatSync(snapshot.path) : null;
        if (stat?.isDirectory()) {
          return c.json({ error: { code: "RESTORE_BLOCKED", message: "目标已变成目录，拒绝删除" } }, 409);
        }
        fs.rmSync(snapshot.path, { force: true });
        return c.json({ restored: true, path: snapshot.path, existed: false });
      }
      if (typeof snapshot.content_base64 !== "string") {
        return c.json({ error: { code: "SNAPSHOT_INCOMPLETE", message: "快照缺少内容" } }, 409);
      }
      const content = Buffer.from(snapshot.content_base64, "base64");
      const tmp = `${snapshot.path}.maxma-restore-${process.pid}-${Date.now()}`;
      fs.writeFileSync(tmp, content);
      fs.renameSync(tmp, snapshot.path);
      return c.json({ restored: true, path: snapshot.path, existed: true, size: content.length });
    } catch (error) {
      return c.json(
        { error: { code: "RESTORE_FAILED", message: error instanceof Error ? error.message : String(error) } },
        500,
      );
    }
  });

  app.post("/api/audit-log/append", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const now = new Date();
    // 对齐 Python time.strftime("%Y-%m-%dT%H:%M:%S%z")：本地时间 + 数字时区偏移
    const p = (n: number) => String(n).padStart(2, "0");
    const offsetMin = -now.getTimezoneOffset();
    const sign = offsetMin >= 0 ? "+" : "-";
    const tz = `${sign}${p(Math.floor(Math.abs(offsetMin) / 60))}${p(Math.abs(offsetMin) % 60)}`;
    const timestamp =
      `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}` +
      `T${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}${tz}`;
    const record: AuditRecord = {
      timestamp,
      epoch: Math.floor(now.getTime() / 1000),
      type: typeof body.type === "string" ? body.type : "info",
      target: typeof body.target === "string" ? body.target : "system",
      detail: typeof body.detail === "string" ? body.detail : "",
      data_size: typeof body.data_size === "number" ? body.data_size : 0,
      status: typeof body.status === "string" ? body.status : "ok",
    };
    if (body.extra && typeof body.extra === "object") record.extra = body.extra;
    appendAuditRecord(record);
    return c.json({ ok: true, record });
  });

  return app;
}
