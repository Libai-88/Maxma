/**
 * kernel/mcp.ts — mcp_servers.yaml → pi 官方 MCP 扩展适配（阶段一 §6.2 任务 6）。
 *
 * 解析逻辑镜像 src/mcp.ts 的 loadConfiguredMcp（同一 yaml 契约），产出改为
 * 官方 McpServerEntry 形状，经 createMcpExtension({ loadConfig }) 注入。
 * 差异点（均为 pi 官方语义）：
 *   - 传输仅支持 stdio / http（streamable）；sse / websocket → unsupported
 *   - allow/block 工具过滤 → 官方 exposure / toolExposure 机制：
 *       block:[x]           → toolExposure: { x: "hidden" }
 *       allow:[a,b]         → exposure: "hidden" + toolExposure: { a: "direct", b: "direct" }
 *   - oauth → pi 原生（M2；http server 且无 Authorization header 时启用）
 *   - description/protocol → pi mcp.json 原生字段，原样透传
 *   - tls_verify → pi 1.10 没有按服务器关闭证书校验的入口；YAML 里的 false 会
 *     作为 unsupported 诊断上报，而不是静默吞掉假装生效
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { LoadedMcpConfig, McpServerConfig, McpServerEntry } from "@earendil-works/pi-coding-agent";
import { maxmaProjectRoot } from "./project-paths";
import { MAXMA_READ_ONLY_PERMISSION_MODE } from "./pi-contract";
import type { MaxmaPermissionMode } from "./types";

/** 与 src/mcp.ts mcpConfigPath 同语义（kernel 不回引 OMP 模块，切换期镜像）。 */
function mcpConfigPath(): string {
  return path.resolve(maxmaProjectRoot(), "api/data/mcp_servers.yaml");
}

export interface MaxmaMcpLoadResult {
  entries: McpServerEntry[];
  unsupported: Record<string, string>;
}

/** pi 官方 McpServerConfig 的最小可写形状（桥接层构造用）。 */
type WritableServerConfig = {
  type?: "stdio" | "http";
  enabled?: boolean;
  /** 服务器简介：进入系统提示、tool_search 排序和 describeNamespace()。 */
  description?: string;
  /** MCP 协议版本：pi 支持 "auto" 与 "2026-07-28"。 */
  protocol?: "auto" | "2026-07-28";
  timeout?: number;
  exposure?: string;
  toolExposure?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  /** pi 原生 OAuth 配置（M2）：只有 http server 且没有 Authorization header 时生效。 */
  oauth?: Record<string, unknown>;
};

/** 单条 yaml 条目的最小读取形状（与 src/mcp.ts MaxmaMcpEntry 同一契约）。 */
type YamlEntry = Record<string, unknown> & {
  server_id?: string;
  transport?: unknown;
  enabled?: unknown;
  exposure?: unknown;
  tool_exposure?: unknown;
  allowed_tools?: unknown;
  allow?: unknown;
  blocked_tools?: unknown;
  block?: unknown;
};

const MCP_EXPOSURES = new Set(["codemode", "deferred", "direct", "hidden"]);

function toExposure(value: unknown): "codemode" | "deferred" | "direct" | "hidden" | undefined {
  return typeof value === "string" && MCP_EXPOSURES.has(value)
    ? (value as "codemode" | "deferred" | "direct" | "hidden")
    : undefined;
}

function toToolExposure(value: unknown): Record<string, "codemode" | "deferred" | "direct" | "hidden"> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, "codemode" | "deferred" | "direct" | "hidden"> = {};
  for (const [name, raw] of Object.entries(value as Record<string, unknown>)) {
    const exposure = toExposure(raw);
    if (exposure) out[name] = exposure;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function toStringArray(v: unknown): string[] | undefined {
  return Array.isArray(v) ? (v.filter((x) => typeof x === "string") as string[]) : undefined;
}

/**
 * M2：YAML 的 oauth 块原样投给 pi，但把常见的 snake_case 键翻成 pi 的
 * camelCase。只保留 pi `validateOAuth` 认识的字段，避免把 UI 私有字段写进
 * 引擎配置后整条 server 被判非法。
 */
function toPiOauth(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const pick = (camel: string, snake: string): unknown => raw[camel] ?? raw[snake];
  const out: Record<string, unknown> = {};
  const stringFields: Array<[string, string]> = [
    ["clientId", "client_id"],
    ["clientSecret", "client_secret"],
    ["callbackUrl", "callback_url"],
    ["scope", "scope"],
    ["clientName", "client_name"],
    ["clientRegistration", "client_registration"],
    ["authServerMetadataUrl", "auth_server_metadata_url"],
  ];
  for (const [camel, snake] of stringFields) {
    const v = pick(camel, snake);
    if (typeof v === "string" && v.length > 0) out[camel] = v;
  }
  const port = pick("callbackPort", "callback_port");
  if (typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535) {
    out.callbackPort = port;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function loadMaxmaMcpEntries(): MaxmaMcpLoadResult | undefined {
  const configPath = mcpConfigPath();
  if (!fs.existsSync(configPath)) return undefined;
  const bunRuntime = globalThis as typeof globalThis & { Bun: { YAML: { parse(text: string): unknown } } };
  let parsed: Record<string, unknown>;
  try {
    const value = bunRuntime.Bun.YAML.parse(fs.readFileSync(configPath, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      console.error("[mcp/pi] configuration root must be an object; ignoring configuration");
      return undefined;
    }
    parsed = value as Record<string, unknown>;
  } catch {
    // Parser messages can echo inline secrets, so log only a stable diagnostic.
    console.error("[mcp/pi] invalid YAML configuration; ignoring configuration");
    return undefined;
  }

  const rawEntries = Array.isArray(parsed.mcp_servers) ? parsed.mcp_servers : [];
  const entries: McpServerEntry[] = [];
  const unsupported: Record<string, string> = {};
  const source = configPath;

  for (const [index, rawEntry] of rawEntries.entries()) {
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      console.error(`[mcp/pi] ignoring invalid configuration entry at index ${index}`);
      continue;
    }
    const entry = rawEntry as YamlEntry;
    const name = typeof entry.server_id === "string" ? entry.server_id : undefined;
    const transport = entry.transport;
    if (!name || entry.enabled === false || typeof transport !== "string") continue;

    const config: WritableServerConfig = { enabled: true };
    if (transport === "stdio") {
      config.type = "stdio";
      for (const key of ["command", "args", "env", "cwd", "timeout"] as const) {
        if (key in entry) (config as Record<string, unknown>)[key] = entry[key];
      }
    } else if (transport === "streamable_http") {
      config.type = "http";
      for (const key of ["url", "headers", "timeout"] as const) {
        if (key in entry) (config as Record<string, unknown>)[key] = entry[key];
      }
      const oauth = toPiOauth(entry.oauth);
      if (oauth) config.oauth = oauth;
    } else if (transport === "sse") {
      unsupported[name] = "pi supports stdio and streamable-http MCP transports (sse not supported)";
      continue;
    } else if (transport === "websocket") {
      unsupported[name] = "pi does not support websocket MCP transport";
      continue;
    } else {
      unsupported[name] = `Unsupported MCP transport: ${transport}`;
      continue;
    }

    // M1：description 是 pi mcp.json 的原生字段，不只是 Maxma 的备注。此前
    // 后端持久化了它、UI 也能填，但这里没带进 config，系统提示/tool_search/
    // describeNamespace 全看不到。protocol 同理，原样透传。
    if (typeof entry.description === "string" && entry.description.trim()) {
      config.description = entry.description.trim();
    }
    if (entry.protocol === "auto" || entry.protocol === "2026-07-28") {
      config.protocol = entry.protocol;
    }
    if (entry.tls_verify === false) {
      unsupported[name] = "pi 1.10 没有按服务器关闭 TLS 校验的配置；请把自签 CA 加入系统信任链";
    }

    // pi 官方 exposure：服务器默认可达方式，以及单工具覆盖。
    // 这两个字段是 pi `mcp.json` 的原生语义；YAML 只做同形透传，不另造词表。
    const exposure = toExposure(entry.exposure);
    if (exposure) config.exposure = exposure;
    const toolExposure = toToolExposure(entry.tool_exposure);
    if (toolExposure) config.toolExposure = toolExposure;

    // allow/block → 官方 exposure / toolExposure（见文件头说明）
    const allow = toStringArray(entry.allowed_tools ?? entry.allow);
    const block = toStringArray(entry.blocked_tools ?? entry.block);
    if (block && block.length > 0) {
      config.toolExposure = Object.fromEntries(block.map((t) => [t, "hidden"]));
    }
    if (allow && allow.length > 0) {
      config.exposure = "hidden";
      config.toolExposure = { ...Object.fromEntries(allow.map((t) => [t, "direct"])), ...config.toolExposure };
    }

    entries.push({ name, config: config as McpServerEntry["config"], source, scope: "extension" });
  }

  if (entries.length === 0 && Object.keys(unsupported).length === 0) return undefined;
  for (const [name, message] of Object.entries(unsupported)) {
    console.error(`[mcp/pi] ${name}: ${message}`);
  }
  return { entries, unsupported };
}

/**
 * 读取一个 pi `mcp.json`，只做形状校验；具体的 command/url 合法性交给官方 MCP
 * 扩展在连接时判定（与 pi 自己的错误上报一致，避免宿主先吞掉一半错误）。
 */
function readPiMcpFile(file: string): {
  servers: Record<string, unknown>;
  autoEnableCodemode?: boolean;
  errors: string[];
} {
  if (!fs.existsSync(file)) return { servers: {}, errors: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { servers: {}, errors: [`${file}: root must be an object`] };
    }
    const root = parsed as Record<string, unknown>;
    const raw = root.mcpServers;
    if (raw !== undefined && (!raw || typeof raw !== "object" || Array.isArray(raw))) {
      return {
        servers: {},
        ...(typeof root.autoEnableCodemode === "boolean" ? { autoEnableCodemode: root.autoEnableCodemode } : {}),
        errors: [`${file}: mcpServers must be an object`],
      };
    }
    const servers: Record<string, unknown> = {};
    for (const [name, config] of Object.entries((raw ?? {}) as Record<string, unknown>)) {
      if (config && typeof config === "object" && !Array.isArray(config)) servers[name] = config;
    }
    return {
      servers,
      ...(typeof root.autoEnableCodemode === "boolean" ? { autoEnableCodemode: root.autoEnableCodemode } : {}),
      errors: [],
    };
  } catch (error) {
    // JSON.parse 的报错可能带文件片段；只保留稳定诊断，不把配置内容回显到日志。
    return { servers: {}, errors: [`${file}: invalid JSON`] };
  }
}

function hasOwnTransport(config: Record<string, unknown>): boolean {
  return "command" in config || "url" in config || "type" in config;
}

/**
 * 原生 MCP 配置（pi 的 `mcp.json`）+ Maxma YAML 的合并视图。
 *
 * 读取顺序与 pi 一致：`<agentDir>/mcp.json` 是用户级；项目被信任时读
 * `<cwd>/.pi/mcp.json`。项目条目同名时：带 `command`/`url`/`type` 的条目整体
 * 替换用户级；只带 `enabled`/`exposure`/`toolExposure` 的条目做字段覆盖。
 * 最后叠加 Maxma `mcp_servers.yaml`（界面管理的服务器优先），这样老用户
 * 的 YAML 不会因为切到原生发现而失效。
 */
export function loadMergedMcpConfig(
  cwd: string,
  agentDir: string,
  projectTrusted: boolean,
): LoadedMcpConfig {
  const globalPath = path.join(agentDir, "mcp.json");
  const global = readPiMcpFile(globalPath);
  const errors = [...global.errors];
  const merged = new Map<string, { config: Record<string, unknown>; source: string; scope: "global" | "project" | "extension"; override?: string }>();
  for (const [name, rawConfig] of Object.entries(global.servers)) {
    const config = rawConfig as Record<string, unknown>;
    merged.set(name, { config, source: globalPath, scope: "global" });
  }

  let autoEnableCodemode = global.autoEnableCodemode;
  const projectPath = path.join(cwd, ".pi", "mcp.json");
  if (projectTrusted && fs.existsSync(projectPath)) {
    const project = readPiMcpFile(projectPath);
    errors.push(...project.errors);
    if (project.autoEnableCodemode !== undefined) autoEnableCodemode = project.autoEnableCodemode;
    for (const [name, rawConfig] of Object.entries(project.servers)) {
      const config = rawConfig as Record<string, unknown>;
      const previous = merged.get(name);
      if (previous && !hasOwnTransport(config)) {
        merged.set(name, {
          config: { ...previous.config, ...config },
          source: previous.source,
          scope: "project",
          override: projectPath,
        });
      } else {
        merged.set(name, { config, source: projectPath, scope: "project" });
      }
    }
  }

  // Maxma YAML：老配置导入，同名覆盖原生条目；界面上的开关/密钥仍以 YAML 为准。
  const yaml = loadMaxmaMcpEntries();
  if (yaml?.entries.length) {
    for (const entry of yaml.entries) {
      merged.set(entry.name, {
        config: entry.config as unknown as Record<string, unknown>,
        source: entry.source,
        scope: "extension",
      });
    }
  }
  if (yaml?.unsupported) {
    for (const [name, message] of Object.entries(yaml.unsupported)) {
      errors.push(`${name}: ${message}`);
    }
  }

  const servers: McpServerEntry[] = [...merged.entries()].map(([name, entry]) => ({
    name,
    config: entry.config as unknown as McpServerConfig,
    source: entry.source,
    scope: entry.scope,
    ...(entry.override ? { override: entry.override } : {}),
  }));
  return {
    servers,
    errors,
    ...(autoEnableCodemode !== undefined ? { autoEnableCodemode } : {}),
    ...(projectTrusted ? { projectConfig: projectPath } : {}),
  };
}

/**
 * 按 Maxma 权限档位收窄 MCP 暴露方式。
 *
 * pi 的 MCP 默认 `exposure: "codemode"`，由 `codemode` 工具执行脚本调用；
 * `read_only` 档不应把“可写任意脚本”的能力装进会话，因此把 codemode 暴露降级为
 * `deferred`：模型先用 `tool_search` 逐个加载工具，再直接调用，审批门仍按工具
 * 注解逐次判定。`direct` / `hidden` 是显式配置，保持原样，不做静默改写。
 */
export function applyMcpExposurePolicy(
  entries: McpServerEntry[],
  mode: MaxmaPermissionMode,
): McpServerEntry[] {
  if (mode !== MAXMA_READ_ONLY_PERMISSION_MODE) return entries;
  return entries.map((entry) => {
    const config = entry.config as unknown as Record<string, unknown>;
    const exposure = config.exposure === undefined ? "codemode" : config.exposure;
    const toolExposure =
      config.toolExposure && typeof config.toolExposure === "object" && !Array.isArray(config.toolExposure)
        ? Object.fromEntries(
            Object.entries(config.toolExposure as Record<string, unknown>).map(([name, value]) => [
              name,
              value === "codemode" ? "deferred" : value,
            ]),
          )
        : undefined;
    const next: Record<string, unknown> = { ...config };
    if (exposure === "codemode") next.exposure = "deferred";
    if (toolExposure) next.toolExposure = toolExposure;
    return { ...entry, config: next as unknown as McpServerEntry["config"] };
  });
}
