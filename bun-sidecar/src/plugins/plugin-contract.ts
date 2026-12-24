/**
 * 能力插件契约（R16）：清单、注册钩子和注册表接口的唯一类型与校验入口。
 *
 * 插件清单只描述「声明了什么」，注册钩子负责把能力、工具、对象、面板和文档
 * 提交到对应注册表；注册表包装器会逐项核对声明，未声明的贡献一律拒绝。
 */

import type { MaxmaToolDescriptor } from "../tools/descriptor";

export const PLUGIN_API_VERSION = 1;

export type MaxmaPluginScope = "backend" | "sidecar" | "web" | "desktop";

export interface MaxmaPluginManifest {
  id: string;
  version: string;
  apiVersion: number;
  title: string;
  description: string;
  scopes: Array<'backend' | 'sidecar' | 'web' | 'desktop'>;
  capabilities: string[];
  objectTypes?: string[];
  tools?: string[];
  panes?: string[];
  dependencies?: string[];
  permissions?: string[];
}

export interface MaxmaPlugin {
  manifest: MaxmaPluginManifest;

  registerCapabilities?(registry: CapabilityRegistry): void;
  registerTools?(registry: ToolRegistry): void;
  registerObjects?(registry: ObjectRegistry): void;
  registerRoutes?(registry: RouteRegistry): void;
  registerPanes?(registry: PaneRegistry): void;
  registerDocs?(registry: DocsRegistry): void;
}

export type ProcessName = 'backend' | 'sidecar' | 'browser' | 'worker';

export interface ProcessHealth {
  name: ProcessName;
  pid?: number;
  status: 'starting' | 'ready' | 'stopped' | 'failed' | 'restarting';
  startedAt?: number;
  restartCount: number;
  lastExitCode?: number;
  lastError?: string;
}

export interface CapabilityRegistration {
  id: string;
  title: string;
  description?: string;
  scope?: 'global' | 'session' | 'object';
  tools?: string[];
  objectTypes?: string[];
  permissions?: Array<'read' | 'write' | 'network' | 'browser' | 'filesystem' | 'execute'>;
  docsSkill?: string;
}

export interface ToolRegistrationOptions {
  /** 插件工具默认 deferred，只有显式声明 direct 才允许进入常驻（外部插件仍强制 deferred）。 */
  deferred?: boolean;
  summary?: string;
}

export interface RegisteredTool {
  descriptor: MaxmaToolDescriptor;
  deferred: boolean;
  summary: string;
}

export interface ObjectTypeRegistration {
  type: string;
  title?: string;
  description?: string;
}

export interface RouteRegistration {
  method: string;
  path: string;
  description?: string;
}

export interface PaneRegistration {
  id: string;
  title?: string;
  summary?: string;
}

export interface DocRegistration {
  id: string;
  capabilityId?: string;
  title: string;
  summary?: string;
  skill?: string;
  markdown?: string;
}

export interface CapabilityRegistry {
  register(capability: CapabilityRegistration): void;
  list(): CapabilityRegistration[];
}

export interface ToolRegistry {
  register(tool: MaxmaToolDescriptor, options?: ToolRegistrationOptions): void;
  list(): RegisteredTool[];
}

export interface ObjectRegistry {
  register(objectType: ObjectTypeRegistration): void;
  list(): ObjectTypeRegistration[];
}

export interface RouteRegistry {
  register(route: RouteRegistration): void;
  list(): RouteRegistration[];
}

export interface PaneRegistry {
  register(pane: PaneRegistration): void;
  list(): PaneRegistration[];
}

export interface DocsRegistry {
  register(doc: DocRegistration): void;
  list(): DocRegistration[];
}

export interface PluginContributionSet {
  capabilities: CapabilityRegistration[];
  tools: RegisteredTool[];
  objects: ObjectTypeRegistration[];
  routes: RouteRegistration[];
  panes: PaneRegistration[];
  docs: DocRegistration[];
}

export type PluginLoadErrorCode =
  | "PLUGIN_API_INCOMPATIBLE"
  | "PLUGIN_MANIFEST_INVALID"
  | "PLUGIN_ID_MISMATCH"
  | "PLUGIN_PATH_OUTSIDE_ROOT"
  | "PLUGIN_REMOTE_ENTRY_FORBIDDEN"
  | "PLUGIN_DEPENDENCY_MISSING"
  | "PLUGIN_DEPENDENCY_CYCLE"
  | "PLUGIN_DEPENDENCY_UNAVAILABLE"
  | "PLUGIN_DEPENDENCY_IN_USE"
  | "PLUGIN_CAPABILITY_UNDECLARED"
  | "PLUGIN_TOOL_UNDECLARED"
  | "PLUGIN_OBJECT_UNDECLARED"
  | "PLUGIN_ROUTE_UNDECLARED"
  | "PLUGIN_PANE_UNDECLARED"
  | "PLUGIN_DOCS_UNDECLARED"
  | "PLUGIN_NOT_FOUND"
  | "PLUGIN_NOT_LOADABLE"
  | "PLUGIN_LOAD_FAILED";

export class PluginLoadError extends Error {
  readonly code: PluginLoadErrorCode;
  readonly pluginId?: string;
  readonly details?: Record<string, unknown>;

  constructor(code: PluginLoadErrorCode, message: string, pluginId?: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "PluginLoadError";
    this.code = code;
    this.pluginId = pluginId;
    this.details = details;
  }
}

const PLUGIN_ID_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const TOOL_NAME_RE = /^[a-z][a-z0-9_]{1,63}$/;
const MAX_TOOL_DESCRIPTION_CHARS = 1200;
const MAX_TOOL_SCHEMA_CHARS = 16_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function stringArray(value: unknown, field: string, id: string, required: boolean): string[] {
  if (value === undefined && !required) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
    throw new PluginLoadError("PLUGIN_MANIFEST_INVALID", `插件 ${id} manifest.${field} 必须是非空字符串数组`, id);
  }
  return [...new Set(value.map((item) => item.trim()))];
}

/** 校验插件清单；apiVersion 不兼容时抛 PLUGIN_API_INCOMPATIBLE 并写明期望/实际版本。 */
export function validatePluginManifest(value: unknown, expectedApiVersion: number = PLUGIN_API_VERSION): MaxmaPluginManifest {
  if (!isRecord(value)) {
    throw new PluginLoadError("PLUGIN_MANIFEST_INVALID", "插件清单必须是 JSON 对象");
  }
  const id = typeof value.id === "string" ? value.id.trim() : "";
  if (!PLUGIN_ID_RE.test(id)) {
    throw new PluginLoadError("PLUGIN_MANIFEST_INVALID", `插件 id 不合法：${String(value.id ?? "")}`);
  }
  if (typeof value.apiVersion !== "number" || !Number.isInteger(value.apiVersion)) {
    throw new PluginLoadError("PLUGIN_MANIFEST_INVALID", `插件 ${id} manifest.apiVersion 必须是整数`, id);
  }
  if (value.apiVersion !== expectedApiVersion) {
    throw new PluginLoadError(
      "PLUGIN_API_INCOMPATIBLE",
      `插件 ${id} apiVersion=${value.apiVersion} 与当前宿主支持的 apiVersion=${expectedApiVersion} 不兼容，已拒绝加载`,
      id,
      { expected: expectedApiVersion, actual: value.apiVersion },
    );
  }
  const version = typeof value.version === "string" ? value.version.trim() : "";
  if (!version || version.length > 64) {
    throw new PluginLoadError("PLUGIN_MANIFEST_INVALID", `插件 ${id} manifest.version 必须是非空版本字符串`, id);
  }
  const scopes = stringArray(value.scopes, "scopes", id, true) as MaxmaPluginScope[];
  const validScopes = new Set<MaxmaPluginScope>(["backend", "sidecar", "web", "desktop"]);
  if (!scopes.length || scopes.some((scope) => !validScopes.has(scope))) {
    throw new PluginLoadError("PLUGIN_MANIFEST_INVALID", `插件 ${id} scopes 只能包含 backend/sidecar/web/desktop 且不能为空`, id);
  }
  const capabilities = stringArray(value.capabilities, "capabilities", id, true);
  if (capabilities.some((cap) => !PLUGIN_ID_RE.test(cap))) {
    throw new PluginLoadError("PLUGIN_MANIFEST_INVALID", `插件 ${id} capabilities 含非法标识`, id);
  }
  const title = typeof value.title === "string" ? value.title.trim() : "";
  const description = typeof value.description === "string" ? value.description.trim() : "";
  if (!title || title.length > 120 || description.length > 600) {
    throw new PluginLoadError("PLUGIN_MANIFEST_INVALID", `插件 ${id} title/description 缺失或超长`, id);
  }
  const objectTypes = stringArray(value.objectTypes, "objectTypes", id, false);
  const tools = stringArray(value.tools, "tools", id, false);
  const panes = stringArray(value.panes, "panes", id, false);
  const dependencies = stringArray(value.dependencies, "dependencies", id, false);
  const permissions = stringArray(value.permissions, "permissions", id, false);
  if (tools.some((name) => !TOOL_NAME_RE.test(name))) {
    throw new PluginLoadError("PLUGIN_MANIFEST_INVALID", `插件 ${id} tools 含非法工具名`, id);
  }
  if (dependencies.includes(id)) {
    throw new PluginLoadError("PLUGIN_DEPENDENCY_CYCLE", `插件 ${id} 不能依赖自身`, id);
  }
  return {
    id,
    version,
    apiVersion: value.apiVersion,
    title,
    description,
    scopes: scopes as Array<'backend' | 'sidecar' | 'web' | 'desktop'>,
    capabilities,
    ...(value.objectTypes !== undefined || objectTypes.length ? { objectTypes } : {}),
    ...(value.tools !== undefined || tools.length ? { tools } : {}),
    ...(value.panes !== undefined || panes.length ? { panes } : {}),
    ...(value.dependencies !== undefined || dependencies.length ? { dependencies } : {}),
    ...(value.permissions !== undefined || permissions.length ? { permissions } : {}),
  };
}

/** 工具描述在注册时的大小上限校验，防止插件 schema 挤爆模型预算。 */
export function validatePluginToolDescriptor(descriptor: MaxmaToolDescriptor): void {
  if (!isRecord(descriptor) || typeof descriptor.name !== "string" || !TOOL_NAME_RE.test(descriptor.name)) {
    throw new PluginLoadError("PLUGIN_TOOL_UNDECLARED", "注册的工具缺少合法 name");
  }
  if (typeof descriptor.description !== "string" || descriptor.description.length > MAX_TOOL_DESCRIPTION_CHARS) {
    throw new PluginLoadError("PLUGIN_TOOL_UNDECLARED", `插件工具 ${descriptor.name} 描述为空或超过 ${MAX_TOOL_DESCRIPTION_CHARS} 字符`);
  }
  if (!isRecord(descriptor.parameters) || JSON.stringify(descriptor.parameters).length > MAX_TOOL_SCHEMA_CHARS) {
    throw new PluginLoadError("PLUGIN_TOOL_UNDECLARED", `插件工具 ${descriptor.name} 参数 schema 缺失或超过 ${MAX_TOOL_SCHEMA_CHARS} 字符`);
  }
  if (typeof descriptor.execute !== "function") {
    throw new PluginLoadError("PLUGIN_LOAD_FAILED", `插件工具 ${descriptor.name} 缺少 execute 函数`);
  }
}
