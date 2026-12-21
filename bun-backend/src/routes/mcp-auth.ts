/**
 * routes/mcp-auth.ts — M2：把 Maxma 旧的 MCP OAuth token 存储对齐到 pi 原生
 * `mcp-auth.json`。
 *
 * 背景：pi 的 MCP 扩展只认 `<agentDir>/mcp-auth.json`，键是
 * `mcp__<server>|<规范化 url>`；Maxma 历史 token 存在
 * `api/data/mcp_oauth_tokens.yaml`，按 server_id 索引。两边不打通时会出现
 * “界面显示已授权，pi 仍 401 要求登录”。
 *
 * 本模块做三件事：
 *   1. 旧 YAML token → pi state 的单向同步（保留 pi 已写入的 clientInformation
 *      等原生字段，不覆盖整个条目）；
 *   2. OAuth 回调成功后双写（YAML 兼容旧界面 + pi 原生可用）；
 *   3. 状态查询优先读 pi，旧 YAML 作为迁移期兜底。
 *
 * pi state 形状（pi-mcp `McpOAuthState`）：
 *   { serverUrl, tokens: { access_token, token_type, refresh_token?, scope?,
 *     expires_in? }, tokensExpireAt?, clientInformation?, ... }
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { getMcpConfigPath } from "../app-paths";
import { defaultAgentDir } from "../../../bun-sidecar/src/kernel/extensions";
import { BunYamlSafeParse } from "../yaml-store";
import type { OauthTokenInfo } from "./mcp-oauth";

export interface PiMcpAuthState {
  serverUrl?: string;
  clientInformation?: Record<string, unknown>;
  tokens?: {
    access_token?: string;
    token_type?: string;
    refresh_token?: string;
    scope?: string;
    expires_in?: number;
    id_token?: string;
    [key: string]: unknown;
  };
  tokensExpireAt?: number;
  codeVerifier?: string;
  oauthState?: string;
  discovery?: Record<string, unknown>;
  [key: string]: unknown;
}

type PiMcpAuthFile = Record<string, PiMcpAuthState>;

/** pi 原生 MCP OAuth 凭据文件。 */
export function getPiMcpAuthPath(): string {
  return path.join(defaultAgentDir(), "mcp-auth.json");
}

/** pi 的 server 命名空间：`mcp__foo_bar`（连字符替换为下划线）。 */
export function mcpNamespace(serverName: string): string {
  return `mcp__${serverName.replace(/-/g, "_")}`;
}

/** 与 pi `McpOAuthCredentialStore.storeKeys` 完全一致。 */
export function piMcpAuthKey(serverName: string, serverUrl: string): string {
  return `${mcpNamespace(serverName)}|${new URL(serverUrl).toString()}`;
}

export function readPiMcpAuth(): PiMcpAuthFile {
  const file = getPiMcpAuthPath();
  if (!fs.existsSync(file)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as PiMcpAuthFile)
      : {};
  } catch {
    // 损坏文件不阻断：调用方退回旧 YAML；下一次写入会重建可用文件。
    return {};
  }
}

function writePiMcpAuth(next: PiMcpAuthFile): void {
  const file = getPiMcpAuthPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** 从 `mcp_servers.yaml` 找 server 的 url；找不到返回 undefined。 */
export function lookupMcpServerUrl(serverName: string): string | undefined {
  const file = getMcpConfigPath();
  if (!fs.existsSync(file)) return undefined;
  try {
    const raw = BunYamlSafeParse(fs.readFileSync(file, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const entries = (raw as Record<string, unknown>).mcp_servers;
    if (!Array.isArray(entries)) return undefined;
    const entry = entries.find((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return false;
      return (item as Record<string, unknown>).server_id === serverName;
    }) as Record<string, unknown> | undefined;
    const url = entry?.url;
    return typeof url === "string" && URL.canParse(url) ? new URL(url).toString() : undefined;
  } catch {
    return undefined;
  }
}

/** 旧 YAML token → pi state（只映射 token 字段，不动 clientInformation）。 */
function tokenInfoToPiState(serverUrl: string, tokenInfo: OauthTokenInfo): PiMcpAuthState {
  const expiresAtMs = Number(tokenInfo.expires_at ?? 0) > 0
    ? Number(tokenInfo.expires_at) * 1000
    : undefined;
  const expiresIn = expiresAtMs !== undefined
    ? Math.max(0, Math.round((expiresAtMs - Date.now()) / 1000))
    : undefined;
  return {
    serverUrl,
    tokens: {
      access_token: String(tokenInfo.access_token ?? ""),
      token_type: String(tokenInfo.token_type ?? "Bearer"),
      ...(tokenInfo.refresh_token ? { refresh_token: String(tokenInfo.refresh_token) } : {}),
      ...(tokenInfo.scope ? { scope: String(tokenInfo.scope) } : {}),
      ...(expiresIn !== undefined ? { expires_in: expiresIn } : {}),
    },
    ...(expiresAtMs !== undefined ? { tokensExpireAt: expiresAtMs } : {}),
  };
}

/**
 * 把一条旧 token 写进 pi 原生存储。已存在的 pi state 会保留
 * clientInformation / discovery / codeVerifier 等原生命名空间字段。
 */
export function writePiMcpToken(serverName: string, serverUrl: string, tokenInfo: OauthTokenInfo): void {
  const auth = readPiMcpAuth();
  const key = piMcpAuthKey(serverName, serverUrl);
  const next = tokenInfoToPiState(serverUrl, tokenInfo);
  auth[key] = { ...(auth[key] ?? {}), ...next };
  writePiMcpAuth(auth);
}

/** 删除 pi 原生 token；返回是否真的删了条目。 */
export function removePiMcpToken(serverName: string, serverUrl?: string): boolean {
  const auth = readPiMcpAuth();
  const prefix = `${mcpNamespace(serverName)}|`;
  const keys = Object.keys(auth).filter((key) => key.startsWith(prefix));
  if (serverUrl) {
    try {
      const exact = piMcpAuthKey(serverName, serverUrl);
      if (exact in auth && !keys.includes(exact)) keys.push(exact);
    } catch {
      /* 非法 URL 不阻断按命名空间清理 */
    }
  }
  if (keys.length === 0) return false;
  for (const key of keys) delete auth[key];
  writePiMcpAuth(auth);
  return true;
}

/** 读取 pi 原生 token，并转回旧的 OauthTokenInfo 形状供状态接口复用。 */
export function loadPiMcpToken(serverName: string): OauthTokenInfo | undefined {
  const url = lookupMcpServerUrl(serverName);
  if (!url) return undefined;
  const state = readPiMcpAuth()[piMcpAuthKey(serverName, url)];
  const tokens = state?.tokens;
  if (!tokens?.access_token) return undefined;
  const expiresAtMs = Number(state?.tokensExpireAt ?? 0);
  return {
    access_token: String(tokens.access_token),
    ...(tokens.refresh_token ? { refresh_token: String(tokens.refresh_token) } : {}),
    token_type: String(tokens.token_type ?? "Bearer"),
    ...(tokens.scope ? { scope: String(tokens.scope) } : {}),
    ...(Number.isFinite(expiresAtMs) && expiresAtMs > 0 ? { expires_at: expiresAtMs / 1000 } : {}),
  };
}

/**
 * 迁移期同步：把旧 YAML 里有、pi 里还没有的 token 补进 `mcp-auth.json`。
 * 返回迁移条数。幂等，可在每次状态查询/回调后调用。
 */
export function syncLegacyMcpTokens(tokens: Record<string, OauthTokenInfo>): number {
  let migrated = 0;
  for (const [serverName, tokenInfo] of Object.entries(tokens)) {
    if (!tokenInfo?.access_token) continue;
    const url = lookupMcpServerUrl(serverName);
    if (!url) continue;
    const key = piMcpAuthKey(serverName, url);
    if (readPiMcpAuth()[key]?.tokens?.access_token) continue;
    writePiMcpToken(serverName, url, tokenInfo);
    migrated += 1;
  }
  return migrated;
}
