/**
 * routes/mcp/routes.ts — MCP 服务器配置 CRUD + 热加载 + Registry + OAuth。
 *
 * 从 `routes/mcp.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * 这一层只做 HTTP 编解码与状态码：请求体交给 validate.ts，存储交给
 * store.ts，工具聚合交给 probe.ts，OAuth 5 端点交给 oauth-routes.ts。
 * 领域逻辑一律不在这一层。
 *
 * 存储：api/data/mcp_servers.yaml（与 Python MCP_CONFIG_PATH 同文件）。
 * mcp_tools 状态源：从活跃 pi 会话的工具注册表读取真实工具。
 * discovered/reload：配置由 YAML 提供，工具状态从当前会话聚合；
 * pi 会话的 MCP 配置在创建时绑定，配置变更后需重建会话。
 *
 * 校验分工：Pydantic 422（字段类型）先行，transport 级 400（业务）在后——
 * 与 FastAPI 先校验 body 再进 handler 的顺序对齐。
 */

import { Hono, type Context } from "hono";
import {
  McpHttpError,
  mergeRedactedMapping,
  redactSensitive,
  validateEnvVars,
  validateStdioCommand,
} from "../mcp-validation";

// ── 存储层 ────────────────────────────────────────────────
import {
  McpYamlCorruptedError,
  findEntry,
  loadRaw,
  reloadView,
  saveRaw,
  type Entry,
} from "./store";

export { McpYamlCorruptedError, findEntry, loadRaw, reloadView, saveRaw, type Entry };

const TRANSPORTS = new Set(["stdio", "streamable_http"]);

// ── 请求体校验 ────────────────────────────────────────────
// 已抽到 routes/mcp/validate.ts（体量棘轮）。validateCreateBody 与
// validateUpdateBody 共用全部 coerce / check 与错误构造函数，所以两块必须同文件。
import {
  buildServerDict,
  validateCreateBody,
  validateUpdateAgainstTransport,
  validateUpdateBody,
  type DetailEntry,
  type ValidationError,
} from "./validate";
// ── 工具聚合 / Registry 代理 ──────────────────────────────
// 已抽到 routes/mcp/probe.ts（体量棘轮）。McpDeps 也一并移过去：
// 它是 collectMcpTools 的入参形状，路由层只做透传。
import { SMITHERY_REGISTRY_URL, collectMcpTools, fetchRegistry, type McpDeps } from "./probe";
import { registerOAuthRoutes } from "./oauth-routes";
// ── OAuth 授权端点辅助 ──


// ── 路由装配 ──

export function createMcpRoutes(deps: McpDeps): Hono {
  const app = new Hono();

  /** 统一错误出口：McpHttpError → {detail:string}；ValidationError → {detail:[...]}。 */
  const fail = (c: Context, err: unknown) => {
    if (err instanceof McpHttpError) return c.json({ detail: err.detail }, err.status as 400);
    if (err instanceof McpYamlCorruptedError) {
      return c.json({ detail: "MCP 配置文件已损坏，为保护现有配置已拒绝写入，请检查 mcp_servers.yaml" }, 503);
    }
    if (err && typeof err === "object" && "detail" in err && Array.isArray((err as ValidationError).detail)) {
      return c.json(err as ValidationError, 422);
    }
    throw err;
  };

  const readBody = async (
    c: Context,
  ): Promise<{ kind: "object"; value: Record<string, unknown> } | { kind: "error"; error: ValidationError }> => {
    let parsed: unknown;
    try {
      parsed = await c.req.json();
    } catch {
      return {
        kind: "error",
        error: { detail: [{ type: "json_invalid", loc: ["body", 0], msg: "JSON decode error", input: {}, ctx: { error: "Expecting value" } }] },
      };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        kind: "error",
        error: { detail: [{ type: "model_attributes_type", loc: ["body"], msg: "Input should be a valid dictionary or object to extract fields from", input: parsed }] },
      };
    }
    return { kind: "object", value: parsed as Record<string, unknown> };
  };

  // GET /mcp/servers
  app.get("/api/mcp/servers", (c) => {
    const entries = loadRaw();
    const tools = collectMcpTools(deps);
    return c.json({ servers: entries.map((e) => redactSensitive(e)), tool_count: tools.length });
  });

  // GET /mcp/servers/{id}
  app.get("/api/mcp/servers/:serverId", (c) => {
    const target = findEntry(loadRaw(), c.req.param("serverId"));
    if (!target) return c.json({ detail: `MCP 服务器 '${c.req.param("serverId")}' 不存在` }, 404);
    return c.json(redactSensitive(target));
  });

  // GET /mcp/servers/{id}/tools
  app.get("/api/mcp/servers/:serverId/tools", (c) => {
    const serverId = c.req.param("serverId");
    const entry = findEntry(loadRaw(), serverId);
    if (!entry) return c.json({ detail: `MCP 服务器 '${serverId}' 不存在` }, 404);
    const serverName = String(entry.name ?? entry.server_id ?? serverId);
    return c.json({ server_id: serverId, tools: collectMcpTools(deps, serverName) });
  });

  // POST /mcp/servers
  app.post("/api/mcp/servers", async (c) => {
    const raw = await readBody(c);
    if (raw.kind !== "object") return c.json(raw.error, 422);
    const body = raw.value;
    try {
      const validated = validateCreateBody(body);
      if (!validated.ok) return c.json(validated.error, 422);
      const entries = loadRaw();
      if (findEntry(entries, String(validated.value.server_id))) {
        throw new McpHttpError(409, `server_id '${validated.value.server_id}' 已存在`);
      }
      const serverDict = buildServerDict(validated.value);
      entries.push(serverDict);
      saveRaw(entries);
      const result = reloadView(entries);
      return c.json({ ...result, status: "created", server: redactSensitive(serverDict) });
    } catch (err) {
      return fail(c, err);
    }
  });

  // PUT /mcp/servers/{id}
  app.put("/api/mcp/servers/:serverId", async (c) => {
    const serverId = c.req.param("serverId");
    const raw = await readBody(c);
    if (raw.kind !== "object") return c.json(raw.error, 422);
    const body = raw.value;
    try {
      const validated = validateUpdateBody(body);
      if (!validated.ok) return c.json(validated.error, 422);
      const entries = loadRaw();
      const target = findEntry(entries, serverId);
      if (!target) throw new McpHttpError(404, `MCP 服务器 '${serverId}' 不存在`);
      const updateFields = validated.fields;
      validateUpdateAgainstTransport(target, updateFields);
      if ("env" in updateFields && updateFields.env !== null) {
        validateEnvVars(updateFields.env as Record<string, unknown>);
      }
      for (const [key, value] of Object.entries(updateFields)) {
        if ((key === "env" || key === "headers") && value && typeof value === "object" && !Array.isArray(value)) {
          target[key] = mergeRedactedMapping(target[key], value);
        } else {
          target[key] = value;
        }
      }
      saveRaw(entries);
      const result = reloadView(entries);
      return c.json({ ...result, status: "updated", server: redactSensitive(target) });
    } catch (err) {
      return fail(c, err);
    }
  });

  // DELETE /mcp/servers/{id}
  app.delete("/api/mcp/servers/:serverId", async (c) => {
    const serverId = c.req.param("serverId");
    try {
      const entries = loadRaw();
      const newEntries = entries.filter((e) => e.server_id !== serverId);
      if (newEntries.length === entries.length) throw new McpHttpError(404, `MCP 服务器 '${serverId}' 不存在`);
      const removed = entries.find((e) => e.server_id === serverId)!;
      saveRaw(newEntries);
      const result = reloadView(newEntries);
      for (const sid of [...deps.sessions.keys()]) {
        try {
          await deps.callRpc("reload_mcp_for_session", { session_id: sid });
        } catch {
          /* 单个会话刷新失败不影响删除落盘 */
        }
      }
      return c.json({ ...result, status: "deleted", removed: removed.server_id });
    } catch (err) {
      return fail(c, err);
    }
  });

  // GET /mcp/discovered：返回配置服务器与当前会话已发现的真实工具。
  app.get("/api/mcp/discovered", (c) => {
    const tools = collectMcpTools(deps);
    const entries = loadRaw();
    return c.json(entries.map((entry) => ({
      server_id: String(entry.server_id ?? ""),
      name: String(entry.name ?? entry.server_id ?? ""),
      transport: String(entry.transport ?? "unknown"),
      enabled: entry.enabled !== false,
      tool_count: tools.filter((tool) => String(tool.name).startsWith(`mcp__${String(entry.name ?? entry.server_id ?? "")}__`)).length,
    })));
  });

  // POST /mcp/reload
  app.post("/api/mcp/reload", async (c) => {
    const activeSessions = [...deps.sessions.keys()];
    if (activeSessions.length === 0) {
      return c.json({ status: "noop", detail: "没有活跃的会话需要刷新 MCP 配置", servers: [], tool_count: 0 });
    }
    let reloadedCount = 0;
    const errors: string[] = [];
    for (const sid of activeSessions) {
      try {
        const result = await deps.callRpc("reload_mcp_for_session", { session_id: sid });
        if (result.ok && (result.result as { status?: string }).status === "reloaded") reloadedCount += 1;
      } catch (err) {
        errors.push(`${sid.slice(0, 8)}: ${String(err)}`);
      }
    }
    const status = reloadedCount > 0 ? "reloaded" : "noop";
    return c.json({
      status,
      reloaded_sessions: reloadedCount,
      total_sessions: activeSessions.length,
      errors,
      servers: loadRaw().map((entry) => redactSensitive(entry)),
      tool_count: collectMcpTools(deps).length,
      ...(reloadedCount === 0 && errors.length === 0
        ? { detail: "pi 会话需要重建后才能应用 MCP 配置" }
        : {}),
    });
  });

  // ModelScope MCP marketplace (search/detail/import of published local server configs).
  app.get("/api/mcp/modelscope", async (c) => {
    const q = (c.req.query("q") ?? "").trim().slice(0, 160);
    const page = Math.max(1, Number(c.req.query("page") ?? 1) || 1);
    try {
      const response = await fetch("https://www.modelscope.cn/openapi/v1/mcp/servers", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ search: q, page_number: page, page_size: 20 }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) return c.json({ detail: "魔搭 MCP 市场暂不可用（HTTP " + response.status + "）" }, 502);
      const payload = await response.json() as { success?: boolean; data?: { mcp_server_list?: Array<Record<string, unknown>>; total_count?: number } };
      if (!payload.success || !payload.data) return c.json({ detail: "魔搭 MCP 市场响应异常" }, 502);
      const servers = (payload.data.mcp_server_list ?? []).map((item) => {
        const locales = item.locales as Record<string, Record<string, unknown>> | undefined;
        const zh = locales?.zh ?? {};
        return {
          id: String(item.id ?? ""), name: String(item.chinese_name || zh.name || item.name || item.id || ""),
          description: String(zh.description || item.description || ""), author: String(item.publisher ?? item.author ?? ""),
          logo_url: String(item.logo_url ?? ""), view_count: Number(item.view_count ?? 0), categories: item.categories ?? [],
        };
      });
      return c.json({ servers, total: payload.data.total_count ?? servers.length, page, page_size: 20 });
    } catch (error) {
      return c.json({ detail: "魔搭 MCP 市场连接失败: " + (error instanceof Error ? error.message : String(error)) }, 502);
    }
  });

  app.get("/api/mcp/modelscope/*", async (c) => {
    let serverId = "";
    try { serverId = decodeURIComponent(c.req.path.split("/api/mcp/modelscope/")[1] ?? ""); } catch { return c.json({ detail: "无效的服务标识" }, 400); }
    if (!/^[A-Za-z0-9@][A-Za-z0-9._/@-]{0,239}$/.test(serverId) || serverId.includes("..")) return c.json({ detail: "无效的服务标识" }, 400);
    try {
      const response = await fetch("https://www.modelscope.cn/openapi/v1/mcp/servers/" + encodeURIComponent(serverId), { signal: AbortSignal.timeout(15_000) });
      if (!response.ok) return c.json({ detail: "魔搭 MCP 服务详情不可用（HTTP " + response.status + "）" }, response.status === 404 ? 404 : 502);
      const payload = await response.json() as { success?: boolean; data?: Record<string, unknown> };
      if (!payload.success || !payload.data) return c.json({ detail: "魔搭 MCP 服务详情响应异常" }, 502);
      const item = payload.data;
      const locales = item.locales as Record<string, Record<string, unknown>> | undefined;
      const zh = locales?.zh ?? {};
      return c.json({ id: String(item.id ?? serverId), name: String(item.chinese_name || zh.name || item.name || serverId), description: String(zh.description || item.description || ""), author: String(item.author ?? ""), source_url: String(item.source_url ?? ""), server_config: item.server_config ?? [], operational_urls: item.operational_urls ?? [], readme: String(item.readme ?? "") });
    } catch (error) {
      return c.json({ detail: "魔搭 MCP 服务详情获取失败: " + (error instanceof Error ? error.message : String(error)) }, 502);
    }
  });

  app.post("/api/mcp/modelscope/install", async (c) => {
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const serverId = String(body.server_id ?? "").trim();
    if (!/^[A-Za-z0-9@][A-Za-z0-9._/@-]{0,239}$/.test(serverId) || serverId.includes("..")) return c.json({ detail: "无效的 server_id" }, 400);
    try {
      const response = await fetch("https://www.modelscope.cn/openapi/v1/mcp/servers/" + encodeURIComponent(serverId), { signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new McpHttpError(response.status === 404 ? 404 : 502, "无法获取魔搭 MCP 服务配置");
      const payload = await response.json() as { success?: boolean; data?: Record<string, unknown> };
      const data = payload.data;
      if (!payload.success || !data) throw new McpHttpError(502, "魔搭 MCP 服务配置响应异常");
      const configs = Array.isArray(data.server_config) ? data.server_config as Array<Record<string, unknown>> : [];
      const configRoot = configs.find((config) => config.mcpServers && typeof config.mcpServers === "object")?.mcpServers as Record<string, Record<string, unknown>> | undefined;
      const first = configRoot ? Object.entries(configRoot)[0] : undefined;
      if (!first) throw new McpHttpError(422, "该服务没有可导入的本地 MCP 启动配置");
      const [publishedName, rawConfig] = first;
      const config = rawConfig as Record<string, unknown>;
      if (typeof config.command !== "string") throw new McpHttpError(422, "该服务提供的是托管连接，暂不支持直接导入本地启动配置");
      const serverName = serverId.replace(/^@/, "").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 100);
      if (!serverName) throw new McpHttpError(400, "无法从 server_id 生成本地服务名称");
      const command = validateStdioCommand(config.command);
      if (config.args !== undefined && (!Array.isArray(config.args) || !config.args.every((arg) => typeof arg === "string"))) throw new McpHttpError(422, "该服务的 args 配置格式无效");
      const args = config.args === undefined ? [] : config.args as string[];
      const sourceEnv = config.env && typeof config.env === "object" && !Array.isArray(config.env) ? config.env as Record<string, unknown> : {};
      const suppliedEnv = body.env && typeof body.env === "object" && !Array.isArray(body.env) ? body.env as Record<string, unknown> : {};
      if (Object.keys(suppliedEnv).some((key) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof suppliedEnv[key] !== "string")) throw new McpHttpError(400, "环境变量格式无效");
      const unresolved = Object.entries(sourceEnv).filter(([key, value]) => typeof value === "string" && /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(value) && typeof suppliedEnv[key] !== "string");
      if (unresolved.length) throw new McpHttpError(422, "请先填写必需的环境变量: " + unresolved.map(([key]) => key).join(", "));
      const env = { ...Object.fromEntries(Object.entries(sourceEnv).map(([key, value]) => [key, typeof value === "string" ? value : String(value)])), ...suppliedEnv };
      if (Object.keys(env).length > 0) validateEnvVars(env);
      const entries = loadRaw();
      if (findEntry(entries, serverName)) throw new McpHttpError(409, "server_id 已存在：" + serverName);
      const server: Entry = { server_id: serverName, transport: "stdio", enabled: true, description: String(data.description ?? data.chinese_name ?? data.name ?? publishedName), command, args, ...(Object.keys(env).length ? { env } : {}) };
      entries.push(server);
      saveRaw(entries);
      const result = reloadView(entries);
      return c.json({ ...result, status: "installed", server: redactSensitive(server), marketplace_id: serverId });
    } catch (error) {
      return fail(c, error);
    }
  });

  // GET /mcp/registry
  app.get("/api/mcp/registry", async (c) => {
    const q = c.req.query("q") ?? "";
    const page = Number(c.req.query("page") ?? 1) || 1;
    const pageSize = Number(c.req.query("page_size") ?? 20) || 20;
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (q) params.set("q", q);
    const r = await fetchRegistry(`${SMITHERY_REGISTRY_URL}?${params.toString()}`);
    if ("error" in r) return c.json({ detail: r.error.detail || `Smithery Registry 返回错误` }, r.error.status as 502);
    const data = r.data as Record<string, unknown>;
    const servers: unknown[] = [];
    const raw = (data.servers ?? data.results ?? []) as unknown[];
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const it = item as Record<string, unknown>;
        servers.push({
          name: String(it.qualifiedName ?? it.name ?? ""),
          display_name: String(it.displayName ?? it.name ?? ""),
          description: String(it.description ?? ""),
          author: String(it.owner ?? it.author ?? ""),
          downloads: it.downloads ?? it.useCount ?? 0,
          icon_url: String(it.iconUrl ?? it.icon ?? ""),
          verified: Boolean(it.verified ?? false),
        });
      }
    }
    return c.json({
      servers,
      total: data.totalCount ?? data.total ?? servers.length,
      page,
      page_size: pageSize,
    });
  });

  // GET /mcp/registry/{name}（detail）——先于 install 注册无冲突（install 是 POST）
  app.get("/api/mcp/registry/*", async (c) => {
    const name = decodeURIComponent(c.req.path.split("/api/mcp/registry/")[1] ?? "");
    const r = await fetchRegistry(`${SMITHERY_REGISTRY_URL}/${name}`);
    if ("error" in r) {
      if (r.error.status === 404) return c.json({ detail: `Registry 中未找到 '${name}'` }, 404);
      return c.json({ detail: r.error.detail }, r.error.status as 502);
    }
    const data = r.data as Record<string, unknown>;
    return c.json({
      name: String(data.qualifiedName ?? data.name ?? name),
      display_name: String(data.displayName ?? data.name ?? name),
      description: String(data.description ?? ""),
      author: String(data.owner ?? data.author ?? ""),
      downloads: data.downloads ?? data.useCount ?? 0,
      icon_url: String(data.iconUrl ?? data.icon ?? ""),
      verified: Boolean(data.verified ?? false),
      readme: String(data.readme ?? ""),
      config: data.config ?? {},
      connection: data.connection ?? {},
    });
  });

  // POST /mcp/registry/install
  app.post("/api/mcp/registry/install", async (c) => {
    const raw = await readBody(c);
    if (raw.kind !== "object") return c.json(raw.error, 422);
    const body = raw.value;
    const name = String(body.name ?? "");
    if (!name) return c.json({ detail: "name 不能为空" }, 400);
    try {
      const r = await fetchRegistry(`${SMITHERY_REGISTRY_URL}/${name}`);
      if ("error" in r) {
        if (r.error.status === 404) throw new McpHttpError(404, `Registry 中未找到 '${name}'`);
        throw new McpHttpError(r.error.status, r.error.detail);
      }
      const data = r.data as Record<string, unknown>;
      const serverId = String(
        body.server_id ?? String(data.qualifiedName ?? name).replace(/\//g, "-").replace(/@/g, ""),
      );
      const connection = (data.connection ?? {}) as Record<string, unknown>;
      const configOverride = (body.config ?? {}) as Record<string, unknown>;

      let serverDict: Entry;
      let transport: string;
      if (connection.type === "http" || connection.url) {
        transport = "streamable_http";
        serverDict = {
          server_id: serverId,
          transport,
          enabled: true,
          description: String(data.description ?? `Installed from Smithery: ${name}`),
          url: String(configOverride.url ?? connection.url ?? ""),
          tls_verify: true,
        };
        if (connection.headers) serverDict.headers = connection.headers;
      } else {
        transport = "stdio";
        let args = (configOverride.args ?? connection.args ?? []) as unknown;
        if (Array.isArray(args) && args.length === 0 && name) args = ["-y", `@smithery/${name}`];
        serverDict = {
          server_id: serverId,
          transport,
          enabled: true,
          description: String(data.description ?? `Installed from Smithery: ${name}`),
          command: String(configOverride.command ?? connection.command ?? "npx"),
          args: Array.isArray(args) ? args.map(String) : [],
        };
        const env = configOverride.env ?? connection.env;
        if (env && typeof env === "object" && !Array.isArray(env) && Object.keys(env).length > 0) serverDict.env = env;
      }

      // REGISTRY-VALIDATE-001：与 create/update 等价校验
      if (transport === "stdio") {
        try {
          serverDict.command = validateStdioCommand(String(serverDict.command ?? ""));
        } catch (e) {
          if (e instanceof McpHttpError) throw new McpHttpError(400, `Registry 命令校验失败: ${e.detail}`);
          throw e;
        }
      }
      if (serverDict.env && typeof serverDict.env === "object") {
        try {
          validateEnvVars(serverDict.env as Record<string, unknown>);
        } catch (e) {
          if (e instanceof McpHttpError) throw new McpHttpError(400, `Registry env 校验失败: ${e.detail}`);
          throw e;
        }
      }

      const entries = loadRaw();
      if (findEntry(entries, serverId)) {
        throw new McpHttpError(409, `server_id '${serverId}' 已存在，请使用其他名称或先删除已有配置`);
      }
      entries.push(serverDict);
      saveRaw(entries);
      const result = reloadView(entries);
      return c.json({ ...result, status: "installed", server: redactSensitive(serverDict), registry_name: name });
    } catch (err) {
      return fail(c, err);
    }
  });

  // ── OAuth 5 端点 ──────────────────────────────────────
  // 已抽到 routes/mcp/oauth-routes.ts（体量棘轮）。fail / readBody 由这里传入：
  // 它们是全路由共用的错误出口与请求体读取，放那边会造出第二份实现。
  registerOAuthRoutes(app, fail, readBody);

  return app;
}
