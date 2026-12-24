import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { getApiDataDir } from "../app-paths";
import { flushLogSinkSync } from "../../../bun-shared/log-sink";
import { withConnection } from "../db/core";
import { appendAuditRecord } from "../routes/audit-log";

export type RemoteScope = "runtime:read" | "runtime:write";
const VALID_SCOPES: readonly RemoteScope[] = ["runtime:read", "runtime:write"];

export interface RemoteDevice {
  id: string;
  label: string;
  scopes: RemoteScope[];
  createdAt: number;
  expiresAt: number;
  revokedAt: number | null;
  lastUsedAt: number | null;
}

export interface PairExchangeSuccess {
  ok: true;
  deviceToken: string;
  device: RemoteDevice;
}

export type PairExchangeResult =
  | PairExchangeSuccess
  | { ok: false; status: 400 | 401 | 403 | 429; code: string; message: string };

export const PAIRING_CODE_TTL_MS = 5 * 60_000;
const DEFAULT_DEVICE_TTL_MS = 30 * 24 * 60 * 60_000;
const LAST_USED_UPDATE_INTERVAL_MS = 5_000;
const PAIR_FAIL_WINDOW_MS = 60_000;
const PAIR_MAX_FAILURES_PER_WINDOW = 5;

const pairFailures = new Map<string, number[]>();

export function remoteAccessEnabled(): boolean {
  const raw = (process.env.MAXMA_REMOTE_ACCESS ?? "off").trim().toLowerCase();
  return raw === "on" || raw === "true" || raw === "1";
}

export function remoteTokenTtlMs(): number {
  const raw = Number(process.env.MAXMA_REMOTE_TOKEN_TTL_MS);
  return Number.isFinite(raw) && raw >= 1_000 ? Math.floor(raw) : DEFAULT_DEVICE_TTL_MS;
}

export function normalizeRemoteScopes(input: unknown, fallback: RemoteScope[] = ["runtime:read", "runtime:write"]): RemoteScope[] {
  if (!Array.isArray(input)) return [...fallback];
  const out = [...new Set(input.filter((item): item is RemoteScope => VALID_SCOPES.includes(item as RemoteScope)))];
  return out.length ? out : [...fallback];
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function ensureSchema(): void {
  mkdirSync(getApiDataDir(), { recursive: true });
  withConnection((db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS remote_devices (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        label TEXT NOT NULL,
        scopes_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER,
        last_used_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_remote_devices_token_hash ON remote_devices(token_hash);
      CREATE TABLE IF NOT EXISTS remote_pairing_codes (
        code_hash TEXT PRIMARY KEY,
        scopes_json TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER
      );
    `);
  });
}

interface DeviceRow {
  id: string;
  token_hash: string;
  label: string;
  scopes_json: string;
  created_at: number;
  expires_at: number;
  revoked_at: number | null;
  last_used_at: number | null;
}

function rowToDevice(row: DeviceRow): RemoteDevice {
  let scopes: RemoteScope[] = [];
  try { scopes = normalizeRemoteScopes(JSON.parse(row.scopes_json)); } catch { scopes = []; }
  return {
    id: row.id,
    label: row.label,
    scopes,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    lastUsedAt: row.last_used_at,
  };
}

export function writeRemoteAudit(action: string, targetId: string, detail: string, status: "ok" | "error" = "ok", flush = true): void {
  try {
    const now = new Date();
    const offsetMin = -now.getTimezoneOffset();
    const pad = (n: number) => String(n).padStart(2, "0");
    const zone = `${offsetMin >= 0 ? "+" : "-"}${pad(Math.floor(Math.abs(offsetMin) / 60))}${pad(Math.abs(offsetMin) % 60)}`;
    const localIso = new Date(now.getTime() + offsetMin * 60_000).toISOString().slice(0, 19) + zone;
    appendAuditRecord({
      timestamp: localIso,
      epoch: Math.floor(now.getTime() / 1000),
      type: "auth",
      target: action,
      target_id: targetId,
      detail: detail.slice(0, 600),
      status,
    });
    if (flush) { try { flushLogSinkSync(); } catch { /* ignore */ } }
  } catch { /* 审计失败不阻断安全拒绝 */ }
}

/** 生成一次性 128 bit 配对码（仅返回一次明文，库中只存 SHA-256 哈希）。 */
export function createPairingCode(options: { scopes?: RemoteScope[]; label?: string } = {}, now = Date.now()): { pairingCode: string; expiresAt: number } {
  ensureSchema();
  const pairingCode = randomBytes(16).toString("hex");
  const expiresAt = now + PAIRING_CODE_TTL_MS;
  const scopes = normalizeRemoteScopes(options.scopes);
  withConnection((db) => {
    db.run("INSERT INTO remote_pairing_codes(code_hash, scopes_json, label, created_at, expires_at, used_at) VALUES(?,?,?,?,?,NULL)",
      [sha256Hex(pairingCode), JSON.stringify(scopes), String(options.label ?? "").slice(0, 120), now, expiresAt]);
  });
  return { pairingCode, expiresAt };
}

export function isPairRateLimited(ip: string, now = Date.now()): boolean {
  const list = (pairFailures.get(ip) ?? []).filter((t) => now - t < PAIR_FAIL_WINDOW_MS);
  pairFailures.set(ip, list);
  return list.length >= PAIR_MAX_FAILURES_PER_WINDOW;
}

function recordPairFailure(ip: string, now: number): void {
  const list = (pairFailures.get(ip) ?? []).filter((t) => now - t < PAIR_FAIL_WINDOW_MS);
  list.push(now);
  pairFailures.set(ip, list);
}

export function resetPairRateLimitsForTests(): void {
  pairFailures.clear();
}

export function exchangePairingCode(input: { code: string; label?: string; ip: string; now?: number }): PairExchangeResult {
  const now = input.now ?? Date.now();
  if (!remoteAccessEnabled()) {
    return { ok: false, status: 403, code: "REMOTE_ACCESS_DISABLED", message: "远程访问未开启（MAXMA_REMOTE_ACCESS=off）" };
  }
  if (isPairRateLimited(input.ip, now)) {
    writeRemoteAudit("remote_pair_rate_limited", input.ip, "配对失败次数超限，触发每分钟限流", "error");
    return { ok: false, status: 429, code: "PAIR_RATE_LIMITED", message: "配对尝试过于频繁，请 1 分钟后再试" };
  }
  ensureSchema();
  const code = (input.code ?? "").trim().toLowerCase();
  const hash = sha256Hex(code);
  return withConnection((db): PairExchangeResult => {
    const row = db.query("SELECT scopes_json, label, expires_at, used_at FROM remote_pairing_codes WHERE code_hash=?").get(hash) as
      { scopes_json: string; label: string; expires_at: number; used_at: number | null } | null;
    if (!row || row.used_at !== null || row.expires_at <= now || !/^[0-9a-f]{32}$/.test(code)) {
      recordPairFailure(input.ip, now);
      writeRemoteAudit("remote_pair_failed", input.ip, "配对码无效、过期或已被使用", "error");
      return { ok: false, status: 401, code: "PAIR_CODE_INVALID", message: "配对码无效或已过期" };
    }
    // 单次使用原子占位：并发两个请求只有一个能 UPDATE 成功
    const claimed = db.run("UPDATE remote_pairing_codes SET used_at=? WHERE code_hash=? AND used_at IS NULL", [now, hash]);
    if (Number(claimed.changes ?? 0) !== 1) {
      recordPairFailure(input.ip, now);
      return { ok: false, status: 401, code: "PAIR_CODE_INVALID", message: "配对码已被使用" };
    }
    const tokenBytes = randomBytes(32).toString("hex");
    const deviceToken = `maxma_rt_${tokenBytes}`;
    const id = randomUUID().replace(/-/g, "");
    const label = String(input.label || row.label || "remote-device").trim().slice(0, 120) || "remote-device";
    const scopes = normalizeRemoteScopes(JSON.parse(row.scopes_json));
    const device: RemoteDevice = {
      id, label, scopes, createdAt: now, expiresAt: now + remoteTokenTtlMs(), revokedAt: null, lastUsedAt: null,
    };
    db.run("INSERT INTO remote_devices(id, token_hash, label, scopes_json, created_at, expires_at, revoked_at, last_used_at) VALUES(?,?,?,?,?,?,NULL,NULL)",
      [id, sha256Hex(deviceToken), label, JSON.stringify(scopes), device.createdAt, device.expiresAt]);
    pairFailures.delete(input.ip);
    writeRemoteAudit("remote_pair_succeeded", id, `设备 ${label} 配对成功 scopes=${scopes.join(",")}`);
    return { ok: true, deviceToken, device };
  });
}

export type DeviceVerifyResult =
  | { ok: true; device: RemoteDevice }
  | { ok: false; reason: "not_found" | "expired" | "revoked" };

export function verifyDeviceToken(token: string, now = Date.now()): DeviceVerifyResult {
  if (!token || !token.startsWith("maxma_rt_") || !/^maxma_rt_[0-9a-f]{64}$/.test(token)) return { ok: false, reason: "not_found" };
  ensureSchema();
  const hash = sha256Hex(token);
  return withConnection((db): DeviceVerifyResult => {
    const row = db.query("SELECT * FROM remote_devices WHERE token_hash=?").get(hash) as DeviceRow | null;
    if (!row) return { ok: false, reason: "not_found" };
    if (row.revoked_at !== null) return { ok: false, reason: "revoked" };
    if (row.expires_at <= now) return { ok: false, reason: "expired" };
    if (row.last_used_at === null || now - row.last_used_at >= LAST_USED_UPDATE_INTERVAL_MS) {
      db.run("UPDATE remote_devices SET last_used_at=? WHERE id=?", [now, row.id]);
    }
    return { ok: true, device: rowToDevice(row) };
  });
}

export function listRemoteDevices(): RemoteDevice[] {
  ensureSchema();
  return withConnection((db) =>
    (db.query("SELECT * FROM remote_devices ORDER BY created_at DESC").all() as DeviceRow[]).map(rowToDevice));
}

export function revokeRemoteDevice(id: string): boolean {
  if (!id) return false;
  ensureSchema();
  const revoked = withConnection((db) =>
    Number(db.run("UPDATE remote_devices SET revoked_at=? WHERE id=? AND revoked_at IS NULL", [Date.now(), id]).changes ?? 0) > 0);
  if (revoked) writeRemoteAudit("remote_device_revoked", id, "远程设备令牌已吊销", "ok", true);
  return revoked;
}
