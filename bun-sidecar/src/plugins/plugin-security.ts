/**
 * 插件目录权限校验与插件密钥加密存取。
 *
 * 目录权限：插件代码目录不允许其他用户写入（否则等于任意本机用户可替换插件代码）。
 *   - POSIX：`stat.mode & 0o022` 必须为 0（去掉 group/other 写位）。
 *   - Windows：用 `icacls` 读 ACE。只有**显式授予**（非 `(I)` 继承）的写权限才判违规，
 *     继承项另行记录在 `detail.inheritedWritable`——它们由父目录（如系统临时目录）
 *     决定，插件安装器无权改，判违规会让所有装在用户配置目录下的插件都失败。
 *     平台限制：`icacls` 输出按本地化文本解析，解析不到条目时 `detail.entries` 为空并
 *     标记 `verified: false`；目录所有者用 `cmd /c dir /q` 旁路读取，读不到即视为不可判定。
 *
 * 密钥：`plugin_secrets` 表存 AES-256-GCM 密文，每插件密钥由宿主密钥经 HKDF 派生，
 * 并以插件 id 作为 AAD——跨插件搬行无法解密。宿主密钥与后端的 `credential.key`
 * 相互独立（`<dataRoot>/api/data/.plugin-secrets.key`，0600，可用
 * `MAXMA_PLUGIN_SECRET_KEY` 显式注入），因此 sidecar 侧测试不需要加载后端代码。
 */

import { execFileSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { Database } from "bun:sqlite";

import { maxmaDataRoot } from "../kernel/project-paths";
import { openAgentStoreDb } from "../store/agent-store";
import { sqliteGet } from "../store/sqlite-statements";
import type { PluginCheckIssue } from "./plugin-boundary";

export interface PluginDirectoryPermissionResult {
  ok: boolean;
  issues: PluginCheckIssue[];
  detail: Record<string, unknown>;
}

// ── 目录权限 ────────────────────────────────────────────────

export interface PosixModeVerdict {
  ok: boolean;
  groupWritable: boolean;
  otherWritable: boolean;
  mode: number;
}

/** POSIX 权限位判定（纯函数，便于在任意平台单测同一套规则）。 */
export function checkPosixMode(mode: number): PosixModeVerdict {
  const groupWritable = (mode & 0o020) !== 0;
  const otherWritable = (mode & 0o002) !== 0;
  return { ok: !groupWritable && !otherWritable, groupWritable, otherWritable, mode: mode & 0o7777 };
}

const WRITE_RIGHT_FLAGS = new Set([
  "F", "M", "W", "D", "WD", "AD", "WEA", "WA", "DC", "WDAC", "WO", "GA", "GW", "MA",
]);

/** 受信任可写主体：系统、管理员组与当前登录用户。 */
const TRUSTED_PRINCIPALS = new Set([
  "nt authority\\system", "system", "s-1-5-18",
  "builtin\\administrators", "administrators", "s-1-5-32-544",
  "nt authority\\creator owner", "creator owner", "s-1-3-0",
]);

export interface WindowsAclEntry {
  principal: string;
  flags: string[];
  inherited: boolean;
  deny: boolean;
}

/**
 * 解析 `icacls <dir>` 输出。首行带目录前缀，先按目录字符串裁掉再逐行解析；
 * 主体名允许含空格（`NT AUTHORITY\SYSTEM`），因此按「最后一个冒号后全是括号段」切分。
 */
export function parseIcaclsOutput(output: string, dir: string): WindowsAclEntry[] {
  const escaped = dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const stripped = dir ? output.replace(new RegExp(`${escaped}\\\\?`, "gi"), "") : output;
  const entries: WindowsAclEntry[] = [];
  for (const line of stripped.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^(successfully processed|成功处理)/i.test(trimmed)) continue;
    const match = /^(.*?):((?:\([^()]+\))+)$/.exec(trimmed);
    if (!match) continue;
    const principal = match[1]!.trim();
    if (!principal) continue;
    const flags = [...match[2]!.matchAll(/\(([^()]+)\)/g)].map((item) => item[1]!.toUpperCase());
    entries.push({ principal, flags, inherited: flags.includes("I"), deny: flags.includes("DENY") });
  }
  return entries;
}

let cachedWindowsUserAliases: string[] | undefined;

function windowsUserAliases(): string[] {
  if (cachedWindowsUserAliases !== undefined) return cachedWindowsUserAliases;
  const aliases = new Set<string>();
  // 必须走系统 whoami.exe 绝对路径：Git Bash/MSYS PATH 里的 whoami 只输出裸用户名（如 Libai），
  // 与 `dir /q` 的 `DOMAIN\Libai` 格式不一致会导致当前用户所有者被误判为外部用户。
  const systemRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  try {
    const out = execFileSync(path.join(systemRoot, "System32", "whoami.exe"), { encoding: "utf8", windowsHide: true, timeout: 3000 }).trim().toLowerCase();
    if (out) {
      aliases.add(out);
      const bare = out.split("\\").pop();
      if (bare) aliases.add(bare);
    }
  } catch { /* fall back to os.userInfo */ }
  try {
    const uname = os.userInfo().username.trim().toLowerCase();
    if (uname) aliases.add(uname);
  } catch { /* ignore */ }
  cachedWindowsUserAliases = [...aliases];
  return cachedWindowsUserAliases;
}

function isTrustedPrincipal(principal: string): boolean {
  const key = principal.trim().toLowerCase();
  if (TRUSTED_PRINCIPALS.has(key)) return true;
  return windowsUserAliases().includes(key);
}

const ownerCache = new Map<string, string | null>();

/** 所有者：`icacls` 不输出所有者，用 `cmd /c dir /q <父目录>` 旁路取得（不可判定时返回 null）。 */
function windowsOwner(dir: string): string | null {
  const parent = path.dirname(dir);
  const leaf = path.basename(dir);
  const cacheKey = `${parent}|${leaf}`;
  if (ownerCache.has(cacheKey)) return ownerCache.get(cacheKey) ?? null;
  let owner: string | null = null;
  try {
    const out = execFileSync("cmd.exe", ["/d", "/c", "dir", "/q", parent], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 5000,
    });
    for (const line of out.split(/\r?\n/)) {
      const tokens = line.trim().split(/\s+/);
      if (tokens.length < 3 || tokens[tokens.length - 1] !== leaf) continue;
      owner = tokens[tokens.length - 2] ?? null;
      break;
    }
  } catch {
    owner = null;
  }
  ownerCache.set(cacheKey, owner);
  return owner;
}

function checkWindowsDirectory(dir: string): PluginDirectoryPermissionResult {
  const issues: PluginCheckIssue[] = [];
  const detail: Record<string, unknown> = { platform: "win32", mechanism: "icacls", dir };
  let raw = "";
  try {
    raw = execFileSync("icacls", [dir], { encoding: "utf8", windowsHide: true, timeout: 5000 });
  } catch (error) {
    detail.verified = false;
    detail.error = error instanceof Error ? error.message : String(error);
    issues.push({
      code: "PLUGIN_DIR_WRITABLE",
      message: `无法读取插件目录 ACL（icacls 失败），拒绝不可验证的目录：${String(detail.error)}`,
    });
    return { ok: false, issues, detail };
  }
  const entries = parseIcaclsOutput(raw, dir);
  const inheritedWritable: Array<{ principal: string; flags: string[] }> = [];
  for (const entry of entries) {
    if (entry.deny) continue;
    if (!entry.flags.some((flag) => WRITE_RIGHT_FLAGS.has(flag))) continue;
    if (isTrustedPrincipal(entry.principal)) continue;
    if (entry.inherited) {
      inheritedWritable.push({ principal: entry.principal, flags: entry.flags });
      continue;
    }
    issues.push({
      code: "PLUGIN_DIR_WRITABLE",
      message: `插件目录被 ${entry.principal} 显式授予写权限（${entry.flags.join("")}），请移除共享可写权限`,
    });
  }
  const owner = windowsOwner(dir);
  const ownerTrusted = owner ? isTrustedPrincipal(owner) : null;
  if (owner && ownerTrusted === false) {
    issues.push({
      code: "PLUGIN_DIR_WRITABLE",
      message: `插件目录所有者 ${owner} 既非当前用户也非管理员/系统，所有者可自行改写目录 ACL`,
    });
  }
  detail.entries = entries;
  detail.inheritedWritable = inheritedWritable;
  detail.owner = owner;
  detail.ownerTrusted = ownerTrusted;
  detail.verified = entries.length > 0;
  if (entries.length === 0) {
    issues.push({ code: "PLUGIN_DIR_WRITABLE", message: "无法解析插件目录 ACL 输出，拒绝不可验证的目录" });
  }
  return { ok: issues.length === 0, issues, detail };
}

function checkPosixDirectory(dir: string): PluginDirectoryPermissionResult {
  const stat = fs.statSync(dir);
  const verdict = checkPosixMode(stat.mode);
  const issues: PluginCheckIssue[] = [];
  if (!verdict.ok) {
    issues.push({
      code: "PLUGIN_DIR_WRITABLE",
      message: `插件目录权限 ${verdict.mode.toString(8)} 允许${verdict.groupWritable ? "同组" : ""}${verdict.otherWritable ? "其他" : ""}用户写入，要求 0700/0755`,
    });
  }
  return {
    ok: issues.length === 0,
    issues,
    detail: { platform: process.platform, mechanism: "stat.mode", dir, ...verdict },
  };
}

/** 插件目录写权限校验：其他用户可写即拒绝（错误码统一 PLUGIN_DIR_WRITABLE）。 */
export function checkPluginDirectoryPermissions(dir: string): PluginDirectoryPermissionResult {
  let realDir: string;
  try {
    realDir = fs.realpathSync.native(dir);
    if (!fs.statSync(realDir).isDirectory()) throw new Error("不是目录");
  } catch (error) {
    return {
      ok: false,
      issues: [{
        code: "PLUGIN_DIR_WRITABLE",
        message: `无法校验插件目录权限：${error instanceof Error ? error.message : String(error)}`,
      }],
      detail: { platform: process.platform, dir, verified: false },
    };
  }
  return process.platform === "win32" ? checkWindowsDirectory(realDir) : checkPosixDirectory(realDir);
}

// ── 插件密钥（加密落盘） ────────────────────────────────────

const PLUGIN_ID_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const SECRET_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const SECRET_PREFIX = "v1";

const PLUGIN_SECRETS_SCHEMA = `
CREATE TABLE IF NOT EXISTS plugin_secrets (
  plugin_id TEXT NOT NULL,
  key TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(plugin_id, key)
)`;

const secretsSchemaReady = new WeakSet<Database>();

function secretsDb(): Database {
  const db = openAgentStoreDb();
  if (!secretsSchemaReady.has(db)) {
    db.exec(PLUGIN_SECRETS_SCHEMA);
    secretsSchemaReady.add(db);
  }
  return db;
}

let cachedHostSecret: { source: string; key: Buffer } | null = null;

function pluginSecretKeyPath(): string {
  return path.join(maxmaDataRoot(), "api", "data", ".plugin-secrets.key");
}

function hostSecret(): Buffer {
  const injected = process.env.MAXMA_PLUGIN_SECRET_KEY?.trim();
  if (injected) {
    const key = /^[0-9a-f]+$/i.test(injected) && injected.length >= 64
      ? Buffer.from(injected, "hex")
      : Buffer.from(injected, "base64");
    if (key.length < 32) throw new Error("MAXMA_PLUGIN_SECRET_KEY 至少需要 32 字节（hex 或 base64）");
    return key.subarray(0, 32);
  }
  const file = pluginSecretKeyPath();
  if (cachedHostSecret?.source === file) return cachedHostSecret.key;
  let key: Buffer;
  if (fs.existsSync(file)) {
    key = Buffer.from(fs.readFileSync(file, "utf8").trim(), "hex");
    if (key.length < 32) throw new Error(`插件密钥文件 ${file} 内容无效（需要 32 字节 hex）`);
  } else {
    key = crypto.randomBytes(32);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      fs.writeFileSync(file, `${key.toString("hex")}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
      try { fs.chmodSync(file, 0o600); } catch { /* Windows 无 POSIX 位 */ }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      key = Buffer.from(fs.readFileSync(file, "utf8").trim(), "hex");
    }
  }
  cachedHostSecret = { source: file, key };
  return key;
}

function pluginKey(pluginId: string): Buffer {
  const derived = crypto.hkdfSync(
    "sha256",
    hostSecret(),
    Buffer.from(`plugin:${pluginId}`, "utf8"),
    Buffer.from("maxma-plugin-secrets-v1", "utf8"),
    32,
  );
  return Buffer.from(derived);
}

function assertSecretScope(pluginId: string, key: string): void {
  if (!PLUGIN_ID_RE.test(pluginId)) throw new Error(`插件 id 不合法：${pluginId}`);
  if (!SECRET_KEY_RE.test(key)) throw new Error(`插件密钥键名不合法：${key}`);
}

function encryptSecret(pluginId: string, plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", pluginKey(pluginId), iv);
  cipher.setAAD(Buffer.from(pluginId, "utf8"));
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [SECRET_PREFIX, iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join(":");
}

function decryptSecret(pluginId: string, payload: string): string | undefined {
  const [prefix, iv, tag, body] = payload.split(":");
  if (prefix !== SECRET_PREFIX || !iv || !tag || !body) return undefined;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", pluginKey(pluginId), Buffer.from(iv, "base64"));
    decipher.setAAD(Buffer.from(pluginId, "utf8"));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return undefined;
  }
}

/** 写入（或覆盖）本插件命名空间下的密钥，落盘为 AES-256-GCM 密文。 */
export function setPluginSecret(pluginId: string, key: string, value: string): void {
  assertSecretScope(pluginId, key);
  if (typeof value !== "string") throw new Error("插件密钥值必须是字符串");
  secretsDb().run(
    `INSERT INTO plugin_secrets (plugin_id, key, ciphertext, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(plugin_id, key) DO UPDATE SET ciphertext = excluded.ciphertext, updated_at = excluded.updated_at`,
    [pluginId, key, encryptSecret(pluginId, value), Date.now()],
  );
}

/** 只读本插件命名空间下的密钥；其他插件的同名 key 互不可见。 */
export function getPluginSecret(pluginId: string, key: string): string | undefined {
  assertSecretScope(pluginId, key);
  const row = sqliteGet<{ ciphertext: string }>(
    secretsDb(),
    "SELECT ciphertext FROM plugin_secrets WHERE plugin_id = ? AND key = ?",
    pluginId,
    key,
  );
  return row ? decryptSecret(pluginId, row.ciphertext) : undefined;
}
