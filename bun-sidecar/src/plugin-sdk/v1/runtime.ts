/**
 * 插件运行时上下文 v1（`PluginContextV1`）。
 *
 * 插件拿到的是一组受限句柄，而不是宿主内部对象：
 *   - `logger`：统一 `[plugin:<id>]` 前缀，落宿主日志流；
 *   - `getSecret/setSecret`：密钥按插件 id 命名空间加密落盘，读不到别的插件与全局 env；
 *   - `getState/setState`：按插件 id 隔离的 JSON KV（`plugin_kv` 表），跨进程重启保留；
 *   - `fetch`：每一跳都过公网 SSRF 校验（复用 `tools/web.ts` 的 `assertPublicUrl`），
 *     私网/回环/云元数据地址默认拒绝。
 */

import type { Database } from "bun:sqlite";

import { openAgentStoreDb } from "../../store/agent-store";
import { sqliteGet } from "../../store/sqlite-statements";
import { assertPublicUrl } from "../../tools/web";
import { getPluginSecret, setPluginSecret } from "../../plugins/plugin-security";

export interface PluginLoggerV1 {
  info(msg: string, meta?: unknown): void;
  warn(msg: string, meta?: unknown): void;
  error(msg: string, meta?: unknown): void;
}

export interface PluginContextV1 {
  readonly pluginId: string;
  logger: PluginLoggerV1;
  getSecret(key: string): Promise<string | undefined>;
  setSecret(key: string, value: string): Promise<void>;
  getState<T = unknown>(key: string): Promise<T | undefined>;
  setState(key: string, value: unknown): Promise<void>;
  fetch(input: string, init?: RequestInit): Promise<Response>;
}

export interface PluginContextV1Options {
  logger?: PluginLoggerV1;
  /** 测试注入：替换真实网络请求（SSRF 校验仍然生效）。 */
  fetchImpl?: typeof fetch;
  /** 测试注入：替换 DNS 解析器（交由 `assertPublicUrl` 使用）。 */
  resolver?: Parameters<typeof assertPublicUrl>[1];
}

const PLUGIN_ID_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const STATE_KEY_RE = /^[A-Za-z0-9._:/-]{1,128}$/;
const MAX_REDIRECTS = 3;

const PLUGIN_KV_SCHEMA = `
CREATE TABLE IF NOT EXISTS plugin_kv (
  plugin_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(plugin_id, key)
)`;

const kvSchemaReady = new WeakSet<Database>();

function pluginKvDb(): Database {
  const db = openAgentStoreDb();
  if (!kvSchemaReady.has(db)) {
    db.exec(PLUGIN_KV_SCHEMA);
    kvSchemaReady.add(db);
  }
  return db;
}

function assertStateKey(key: string): void {
  if (typeof key !== "string" || !STATE_KEY_RE.test(key)) throw new Error(`插件状态键不合法：${String(key)}`);
}

function createLogger(pluginId: string, custom?: PluginLoggerV1): PluginLoggerV1 {
  if (custom) return custom;
  const prefix = `[plugin:${pluginId}]`;
  const write = (level: "info" | "warn" | "error", msg: string, meta?: unknown): void => {
    const line = `${prefix} ${msg}`;
    const sink = level === "info" ? console.log : level === "warn" ? console.warn : console.error;
    if (meta === undefined) sink(line);
    else sink(line, meta);
  };
  return {
    info: (msg, meta) => write("info", msg, meta),
    warn: (msg, meta) => write("warn", msg, meta),
    error: (msg, meta) => write("error", msg, meta),
  };
}

/** 构造某项能力插件的最小运行时上下文（宿主与测试共用同一实现）。 */
export function createPluginContextV1(pluginId: string, options: PluginContextV1Options = {}): PluginContextV1 {
  if (!PLUGIN_ID_RE.test(pluginId)) throw new Error(`插件 id 不合法：${pluginId}`);
  const fetchImpl = options.fetchImpl ?? fetch;
  const resolver = options.resolver;

  return {
    pluginId,
    logger: createLogger(pluginId, options.logger),

    async getSecret(key: string): Promise<string | undefined> {
      return getPluginSecret(pluginId, key);
    },

    async setSecret(key: string, value: string): Promise<void> {
      setPluginSecret(pluginId, key, value);
    },

    async getState<T = unknown>(key: string): Promise<T | undefined> {
      assertStateKey(key);
      const row = sqliteGet<{ value_json: string }>(
        pluginKvDb(),
        "SELECT value_json FROM plugin_kv WHERE plugin_id = ? AND key = ?",
        pluginId,
        key,
      );
      if (!row) return undefined;
      try {
        return JSON.parse(row.value_json) as T;
      } catch {
        return undefined;
      }
    },

    async setState(key: string, value: unknown): Promise<void> {
      assertStateKey(key);
      const json = JSON.stringify(value ?? null);
      if (typeof json !== "string") throw new Error("插件状态值必须可 JSON 序列化");
      pluginKvDb().run(
        `INSERT INTO plugin_kv (plugin_id, key, value_json, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(plugin_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        [pluginId, key, json, Date.now()],
      );
    },

    async fetch(input: string, init?: RequestInit): Promise<Response> {
      let url = await assertPublicUrl(input, resolver);
      // 一律手管重定向：跟随跳转也必须逐跳重新校验，不能让 fetch 自己跟到内网。
      const followRedirects = init?.redirect !== "error";
      const requestInit: RequestInit = { ...(init ?? {}), redirect: "manual" };
      for (let hop = 0; ; hop += 1) {
        const response = await fetchImpl(url.toString(), requestInit);
        if (!followRedirects || response.status < 300 || response.status >= 400) return response;
        const location = response.headers.get("location");
        if (!location) return response;
        if (hop >= MAX_REDIRECTS) throw new Error(`插件 ${pluginId} 的 fetch 重定向超过 ${MAX_REDIRECTS} 跳`);
        url = await assertPublicUrl(new URL(location, url).toString(), resolver);
      }
    },
  };
}
