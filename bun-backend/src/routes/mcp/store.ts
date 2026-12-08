/**
 * routes/mcp/store.ts — MCP 服务器配置的 YAML 读写。
 *
 * 从 `routes/mcp.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * 独立成文件是因为 `loadRaw` 有外部消费者（`services/connector-registry.ts`
 * 与测试），而 YAML 读写与 HTTP 路由无关。`reloadView` / `findEntry` 也在这里，
 * 因为它们都只对 `Entry[]` 操作。
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { getMcpConfigPath } from "../../app-paths";
import { BunYamlSafeParse, writeYamlAtomic } from "../../yaml-store";
import { redactSensitive } from "../mcp-validation";

export type Entry = Record<string, unknown>;

// ── YAML 读写（MCP-CORRUPT-001 损坏拒绝）──

export function mcpYamlPath(): string {
  return getMcpConfigPath();
}

export function loadRaw(): Entry[] {
  const file = mcpYamlPath();
  if (!fs.existsSync(file)) return [];
  const raw = BunYamlSafeParse(fs.readFileSync(file, "utf8"));
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const servers = (raw as Record<string, unknown>).mcp_servers;
  return Array.isArray(servers) ? (servers.filter((e) => e && typeof e === "object") as Entry[]) : [];
}

export class McpYamlCorruptedError extends Error {}

export function saveRaw(servers: Entry[]): void {
  const file = mcpYamlPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) {
    try {
      Bun.YAML.parse(fs.readFileSync(file, "utf8"));
    } catch (exc) {
      throw new McpYamlCorruptedError(`YAML 解析失败: ${file}: ${String(exc)}`);
    }
  }
  writeYamlAtomic(file, { mcp_servers: servers });
}

export function findEntry(entries: Entry[], serverId: string): Entry | null {
  return entries.find((e) => e.server_id === serverId) ?? null;
}

// ── _do_reload 归一化视图 ──

export function reloadView(entries: Entry[]) {
  const servers = entries
    .filter((e) => e && typeof e === "object")
    .map((entry) => ({
      id: String(entry.server_id ?? ""),
      name: String(entry.name ?? entry.server_id ?? ""),
      status: entry.enabled === false ? "disabled" : "unknown",
      transport: String(entry.transport ?? "unknown"),
      command: String(entry.command ?? ""),
    }));
  return {
    status: "configured",
    servers: redactSensitive(servers) as unknown[],
    tool_count: 0,
  };
}