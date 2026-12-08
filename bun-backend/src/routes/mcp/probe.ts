/**
 * routes/mcp/probe.ts — MCP 工具聚合与 Smithery Registry 代理。
 *
 * 从 `routes/mcp.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * 两块都是「网络/运行时探测」，与 HTTP 路由无关：
 * - `collectMcpTools` 从活跃 pi 会话的工具注册表读真实工具
 * - `fetchRegistry` 代理 Smithery Registry（15s 超时）
 *
 * `McpDeps` 放在这里而不是路由：它是 `collectMcpTools` 的入参形状，
 * 路由层只是把它透传下去。
 */

import type { PiSessionRecord } from "../../../../bun-sidecar/src/kernel/bridge-pi";

export interface McpDeps {
  /** 活跃 kernel 会话（reload 遍历）。 */
  sessions: Map<string, PiSessionRecord>;
  callRpc: (method: string, params: Record<string, unknown>) => Promise<{ ok: true; result: unknown } | { ok: false; error: string }>;
}

/** 从已绑定的 pi 会话读取真实 MCP 工具注册表。 */
export function collectMcpTools(deps: McpDeps, serverId?: string) {
  const prefix = serverId ? `mcp__${serverId}__` : "mcp__";
  const tools = new Map<string, Record<string, unknown>>();
  for (const record of deps.sessions.values()) {
    try {
      for (const tool of record.session.getAllTools()) {
        if (!tool.name.startsWith(prefix)) continue;
        tools.set(tool.name, {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
          exposure: tool.exposure,
          source: tool.sourceInfo,
        });
      }
    } catch {
      // 会话正在销毁时读取工具表可能失败，忽略该会话即可。
    }
  }
  return [...tools.values()];
}

export const SMITHERY_REGISTRY_URL = "https://registry.smithery.ai/servers";

// ── Registry 代理 ──

export interface RegistryFetchError {
  status: number;
  detail: string;
}

export async function fetchRegistry(url: string): Promise<{ data: unknown } | { error: RegistryFetchError }> {
  let resp: Response;
  try {
    resp = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      return { error: { status: 504, detail: "Smithery Registry 请求超时" } };
    }
    return { error: { status: 502, detail: `无法连接 Smithery Registry: ${String(err)}` } };
  }
  if (resp.status >= 400) {
    return { error: { status: resp.status === 404 ? 404 : 502, detail: resp.status === 404 ? "" : `Smithery Registry 返回错误: ${resp.status}` } };
  }
  try {
    return { data: await resp.json() };
  } catch {
    return { error: { status: 502, detail: "无法连接 Smithery Registry: invalid JSON" } };
  }
}