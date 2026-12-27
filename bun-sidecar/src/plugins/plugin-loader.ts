/**
 * 内置能力插件清单与受信任目录加载器。
 *
 * 加载顺序：先校验清单与依赖拓扑（缺失/循环直接记为失败），再执行注册钩子；
 * 任何单个插件失败只记录在该插件记录上，不抛出阻断核心 Runtime。
 *
 * 受信任目录插件只读取本地 `<root>/<plugin-id>/plugin.json` 与其目录内入口文件，
 * 不访问网络、不支持 http(s)/data URL、不热加载远程代码。
 *
 * 导入边界与目录权限按 `MAXMA_PLUGIN_SDK_STRICT` 三态分流（off/shadow/on）：
 * shadow 照常加载并把问题记入诊断，on 直接拒绝该插件；`loadTrustedPluginFromDir`
 * 供注册表做单插件原子热重载（先在状态之外构建并校验新实例）。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

import type { MaxmaToolDescriptor } from "../tools/descriptor";
import {
  PLUGIN_API_VERSION,
  PluginLoadError,
  validatePluginManifest,
  type CapabilityRegistration,
  type DocRegistration,
  type MaxmaPlugin,
  type MaxmaPluginManifest,
} from "./plugin-contract";
import {
  checkPluginImportBoundary,
  pluginSdkStrictMode,
  type PluginCheckIssue,
  type PluginSdkStrictMode,
} from "./plugin-boundary";
import { checkPluginDirectoryPermissions } from "./plugin-security";

/** 注册表侧接收加载结果的接口（结构化类型，避免与 plugin-registry 运行时循环依赖）。 */
export interface PluginLoadItem {
  plugin: MaxmaPlugin;
  source: "builtin" | "trusted";
  builtin: boolean;
  originDir?: string;
  /** 边界/目录权限静态检查发现的问题（`shadow` 模式下随加载结果上抛给注册表展示）。 */
  diagnostics?: PluginCheckIssue[];
}

export interface PluginLoadSink {
  loadBatch(items: PluginLoadItem[]): PluginRegistryLoadResult[];
  recordLoadFailure(input: {
    id: string;
    manifest?: Partial<MaxmaPluginManifest> | null;
    status: "failed" | "incompatible";
    code: string;
    message: string;
    originDir?: string;
  }): unknown;
  listManifestIds(): string[];
}

export interface PluginRegistryLoadResult {
  id: string;
  status: string;
  error?: { code: string; message: string };
}

interface BuiltinSeed {
  id: string;
  title: string;
  description: string;
  capabilities: string[];
  tools: string[];
  panes?: string[];
  objectTypes?: string[];
  dependencies?: string[];
  permissions?: string[];
  scopes?: MaxmaPluginManifest["scopes"];
  extraCapabilities?: CapabilityRegistration[];
  docs?: DocRegistration[];
}

const BUILTIN_SEEDS: BuiltinSeed[] = [
  {
    id: "deck",
    title: "演示文稿",
    description: "制作、读取、修改与导出原生 PPTX 演示文稿，并管理演示素材。",
    capabilities: ["deck"],
    tools: ["deck_create", "deck_compose", "deck_compose_finish", "deck_templates", "deck_read", "deck_apply", "deck_export", "deck_import", "deck_assets"],
    panes: ["deck"],
    objectTypes: ["deck"],
    permissions: ["write", "read", "filesystem", "network"],
    docs: [{ id: "deck.skill", capabilityId: "deck", title: "演示文稿技能", skill: "deck" }],
  },
  {
    id: "canvas",
    title: "设计画布",
    description: "读取、批量编辑与导出设计画布。",
    capabilities: ["canvas"],
    tools: ["canvas_read", "canvas_apply", "canvas_export"],
    panes: ["canvas"],
    objectTypes: ["canvas"],
    permissions: ["write", "read", "filesystem"],
    docs: [{ id: "canvas.skill", capabilityId: "canvas", title: "设计画布技能", skill: "canvas" }],
  },
  {
    id: "materials",
    title: "会话材料库",
    description: "保存、列出与读取会话级材料，跨演示、画布与对话复用。",
    capabilities: ["materials"],
    tools: ["material_add", "material_list", "material_get"],
    panes: ["materials"],
    objectTypes: ["material"],
    permissions: ["read", "write"],
    docs: [{ id: "materials.guide", capabilityId: "materials", title: "材料复用协议", skill: "maxma-runtime" }],
  },
  {
    id: "research",
    title: "材料优先研究",
    description: "先查当前会话材料，发现资料缺口再联网调研并连同来源入库。",
    capabilities: ["research"],
    tools: ["material_research"],
    objectTypes: ["research"],
    dependencies: ["materials"],
    permissions: ["read", "write", "network"],
    docs: [{ id: "research.skill", capabilityId: "research", title: "材料优先研究规范", skill: "research-evidence" }],
  },
  {
    id: "browser",
    title: "桌面内置浏览器",
    description: "在桌面原生隔离浏览器中打开网页、读取正文或截图、执行原生交互。",
    capabilities: ["browser"],
    tools: ["browser_navigate", "browser_read", "browser_act"],
    panes: ["browser"],
    scopes: ["sidecar", "web", "desktop"],
    permissions: ["browser", "network", "read", "write"],
    docs: [{ id: "browser.guide", capabilityId: "browser", title: "浏览器能力边界", skill: "maxma-runtime" }],
  },
  {
    id: "memory",
    title: "长期记忆",
    description: "检索、保存与合并跨会话长期记忆。",
    capabilities: ["memory"],
    tools: ["remember_memory", "search_memories", "merge_memories"],
    objectTypes: ["memory"],
    scopes: ["sidecar", "backend"],
    permissions: ["read", "write"],
  },
  {
    id: "cowork",
    title: "协作任务步骤",
    description: "在 Cowork 隔离任务中同步阶段步骤与进度。",
    capabilities: ["cowork"],
    tools: ["cowork_update_steps"],
    permissions: ["write"],
    extraCapabilities: [{
      id: "cowork",
      title: "协作任务步骤",
      description: "在 Cowork 隔离任务中汇报与更新执行步骤。",
      scope: "session",
      tools: ["cowork_update_steps"],
      objectTypes: [],
      permissions: ["write"],
      docsSkill: "execution-playbook",
    }],
  },
  {
    id: "docs",
    title: "文档检索与阅读",
    description: "在工作区文档索引中检索并按页/段落/行读取 PDF、Office 与文本原文。",
    capabilities: ["docs"],
    tools: ["doc_search", "doc_read"],
    permissions: ["read", "filesystem"],
    extraCapabilities: [{
      id: "docs",
      title: "文档检索与阅读",
      description: "检索文档索引并按页码、段落或行号读取原文。",
      scope: "session",
      tools: ["doc_search", "doc_read"],
      objectTypes: [],
      permissions: ["read", "filesystem"],
      docsSkill: "document-starter",
    }],
    docs: [{ id: "docs.skill", capabilityId: "docs", title: "文档处理指南", skill: "document-starter" }],
  },
  {
    id: "tasks",
    title: "任务与运行查询",
    description: "查看工作台任务面板并查询当前运行状态与文档 revision。",
    capabilities: ["tasks"],
    tools: ["run_status"],
    panes: ["tasks"],
    objectTypes: ["task"],
    permissions: ["read"],
    docs: [{ id: "tasks.guide", capabilityId: "tasks", title: "运行状态协议", skill: "maxma-runtime" }],
  },
];

function buildBuiltinPlugin(seed: BuiltinSeed): MaxmaPlugin {
  const manifest: MaxmaPluginManifest = {
    id: seed.id,
    version: "1.0.0",
    apiVersion: PLUGIN_API_VERSION,
    title: seed.title,
    description: seed.description,
    scopes: seed.scopes ?? ["sidecar", "backend", "web"],
    capabilities: seed.capabilities,
    ...(seed.objectTypes ? { objectTypes: seed.objectTypes } : {}),
    ...(seed.tools ? { tools: seed.tools } : {}),
    ...(seed.panes ? { panes: seed.panes } : {}),
    ...(seed.dependencies ? { dependencies: seed.dependencies } : {}),
    ...(seed.permissions ? { permissions: seed.permissions } : {}),
  };
  return {
    manifest,
    registerCapabilities(registry) {
      for (const cap of seed.extraCapabilities ?? []) registry.register(cap);
      for (const capId of seed.capabilities) {
        if (seed.extraCapabilities?.some((cap) => cap.id === capId)) continue;
        registry.register({
          id: capId,
          title: seed.title,
          description: seed.description,
          scope: "session",
          tools: seed.tools,
          objectTypes: seed.objectTypes ?? [],
          permissions: (seed.permissions ?? ["read"]) as CapabilityRegistration["permissions"],
          ...(seed.docs?.[0]?.skill ? { docsSkill: seed.docs[0].skill } : {}),
        });
      }
    },
    ...(seed.objectTypes?.length ? {
      registerObjects(registry: Parameters<NonNullable<MaxmaPlugin["registerObjects"]>>[0]) {
        for (const type of seed.objectTypes!) registry.register({ type, title: `${seed.title}对象` });
      },
    } : {}),
    ...(seed.panes?.length ? {
      registerPanes(registry: Parameters<NonNullable<MaxmaPlugin["registerPanes"]>>[0]) {
        for (const paneId of seed.panes!) registry.register({ id: paneId, title: seed.title });
      },
    } : {}),
    ...(seed.docs?.length ? {
      registerDocs(registry: Parameters<NonNullable<MaxmaPlugin["registerDocs"]>>[0]) {
        for (const doc of seed.docs!) registry.register(doc);
      },
    } : {}),
  };
}

export const BUILTIN_CAPABILITY_PLUGINS: readonly MaxmaPlugin[] = BUILTIN_SEEDS.map(buildBuiltinPlugin);
export const BUILTIN_CAPABILITY_PLUGIN_IDS: readonly string[] = BUILTIN_SEEDS.map((seed) => seed.id);

/** 依赖拓扑排序：返回可继续加载的 id 顺序与每个依赖错误的映射。 */
export function orderPluginIdsByDependencies(
  manifests: Array<Pick<MaxmaPluginManifest, "id" | "dependencies">>,
  knownIds?: ReadonlySet<string>,
): { order: string[]; errors: Map<string, { code: "PLUGIN_DEPENDENCY_MISSING" | "PLUGIN_DEPENDENCY_CYCLE"; message: string }> } {
  const known = knownIds ?? new Set(manifests.map((item) => item.id));
  const byId = new Map(manifests.map((item) => [item.id, item]));
  const errors = new Map<string, { code: "PLUGIN_DEPENDENCY_MISSING" | "PLUGIN_DEPENDENCY_CYCLE"; message: string }>();
  const order: string[] = [];
  const state = new Map<string, "visiting" | "done">();
  const stack: string[] = [];

  for (const item of manifests) {
    for (const dep of item.dependencies ?? []) {
      if (!known.has(dep)) {
        errors.set(item.id, {
          code: "PLUGIN_DEPENDENCY_MISSING",
          message: `插件 ${item.id} 依赖的插件 ${dep} 未安装或未加载`,
        });
      }
    }
  }

  const visit = (id: string): void => {
    if (state.get(id) === "done" || errors.has(id)) return;
    if (state.get(id) === "visiting") {
      const at = stack.indexOf(id);
      const cycle = [...stack.slice(at), id];
      for (const member of new Set(cycle)) {
        errors.set(member, {
          code: "PLUGIN_DEPENDENCY_CYCLE",
          message: `插件依赖存在循环：${cycle.join(" -> ")}`,
        });
      }
      return;
    }
    state.set(id, "visiting");
    stack.push(id);
    for (const dep of byId.get(id)?.dependencies ?? []) {
      if (byId.has(dep)) visit(dep);
      if (errors.has(dep) && errors.get(dep)!.code === "PLUGIN_DEPENDENCY_CYCLE") {
        errors.set(id, errors.get(dep)!);
      }
    }
    stack.pop();
    state.set(id, "done");
    if (!errors.has(id)) order.push(id);
  };

  for (const item of manifests) visit(item.id);
  return { order, errors };
}

export interface TrustedLoadResult {
  loadedIds: string[];
  failed: Array<{ id: string; code: string; message: string }>;
}

export interface TrustedLoadOptions {
  importer?: (fileUrl: string) => Promise<Record<string, unknown>>;
  expectedApiVersion?: number;
  /** 边界严格度；缺省读 `MAXMA_PLUGIN_SDK_STRICT`（默认 shadow）。 */
  strictMode?: PluginSdkStrictMode;
}

export interface TrustedPluginDirCandidate {
  id: string;
  dir: string;
  manifest: MaxmaPluginManifest;
  rawEntry?: string;
}

export type TrustedPluginImportOutcome =
  | { ok: true; plugin: MaxmaPlugin; diagnostics: PluginCheckIssue[] }
  | { ok: false; failures: Array<{ code: string; message: string }>; diagnostics: PluginCheckIssue[] };

export type TrustedPluginDirReadResult =
  | { ok: true; candidate: TrustedPluginDirCandidate }
  | { ok: false; id: string; code: string; message: string; originDir: string; manifest?: Partial<MaxmaPluginManifest> };

const boundaryDiagnostics = new Map<string, PluginCheckIssue[]>();

/** 边界/目录权限静态检查诊断（按插件 id 索引；shadow 与 on 模式都会记录）。 */
export function getPluginBoundaryDiagnostics(): Record<string, PluginCheckIssue[]> {
  const out: Record<string, PluginCheckIssue[]> = {};
  for (const [id, issues] of boundaryDiagnostics) out[id] = [...issues];
  return out;
}

export function clearPluginBoundaryDiagnostics(): void {
  boundaryDiagnostics.clear();
}

function rememberDiagnostics(pluginId: string, issues: PluginCheckIssue[]): void {
  if (issues.length) boundaryDiagnostics.set(pluginId, [...issues]);
  else boundaryDiagnostics.delete(pluginId);
}

function isInsideRoot(candidateReal: string, rootReal: string): boolean {
  const rel = path.relative(rootReal, candidateReal);
  return rel !== "" ? (!rel.startsWith("..") && !path.isAbsolute(rel)) : true;
}

function defaultImporter(fileUrl: string): Promise<Record<string, unknown>> {
  return import(fileUrl) as Promise<Record<string, unknown>>;
}

const ENTRY_CANDIDATES = [
  "sidecar/index.js", "sidecar/index.mjs", "index.js", "index.mjs", "sidecar/index.ts", "index.ts",
];

function resolveEntryRel(dir: string, rawEntry?: string): string | undefined {
  if (rawEntry) return rawEntry;
  for (const candidate of ENTRY_CANDIDATES) {
    if (fs.existsSync(path.join(dir, candidate))) return candidate;
  }
  return undefined;
}

function fallbackIdFor(name: string): string {
  return /^[a-z][a-z0-9_-]{0,63}$/.test(name)
    ? name
    : `invalid-${name.replace(/[^a-z0-9_-]/gi, "-").slice(0, 30)}`;
}

/**
 * 读取并校验插件目录的 `plugin.json`（清单阶段：不含入口模块导入）。
 * 目录名必须等于 manifest.id；入口不允许写成 URL。
 */
export function readTrustedPluginDir(
  dirPath: string,
  options: { expectedApiVersion?: number; dirName?: string } = {},
): TrustedPluginDirReadResult {
  const dirName = options.dirName ?? path.basename(dirPath);
  const fallbackId = fallbackIdFor(dirName);

  let realDir: string;
  try {
    realDir = fs.realpathSync.native(dirPath);
  } catch (error) {
    return { ok: false, id: fallbackId, code: "PLUGIN_PATH_OUTSIDE_ROOT", message: `无法解析插件目录：${String(error)}`, originDir: dirPath };
  }

  const manifestFile = path.join(realDir, "plugin.json");
  let rawManifest: Record<string, unknown>;
  try {
    const stat = fs.statSync(manifestFile);
    if (stat.size > 256 * 1024) throw new Error("plugin.json 超过 256KB 上限");
    rawManifest = JSON.parse(fs.readFileSync(manifestFile, "utf8")) as Record<string, unknown>;
  } catch (error) {
    const message = `plugin.json 解析失败：${error instanceof Error ? error.message : String(error)}`;
    return { ok: false, id: fallbackId, code: "PLUGIN_MANIFEST_INVALID", message, originDir: realDir };
  }

  try {
    const manifest = validatePluginManifest(rawManifest, options.expectedApiVersion ?? PLUGIN_API_VERSION);
    if (manifest.id !== dirName) {
      throw new PluginLoadError("PLUGIN_ID_MISMATCH", `插件目录名 ${dirName} 与 manifest.id ${manifest.id} 不一致`, manifest.id);
    }
    const entryField = typeof rawManifest.entry === "string" ? rawManifest.entry : undefined;
    if (entryField && /^(https?|wss?|data|file):/i.test(entryField)) {
      throw new PluginLoadError("PLUGIN_REMOTE_ENTRY_FORBIDDEN", `插件 ${manifest.id} 不允许从 URL 加载入口：${entryField}`, manifest.id);
    }
    return {
      ok: true,
      candidate: { id: manifest.id, dir: realDir, manifest, ...(entryField ? { rawEntry: entryField } : {}) },
    };
  } catch (error) {
    const code = error instanceof PluginLoadError ? error.code : "PLUGIN_MANIFEST_INVALID";
    const message = error instanceof Error ? error.message : String(error);
    const id = typeof rawManifest.id === "string" && /^[a-z][a-z0-9_-]{0,63}$/.test(rawManifest.id) ? rawManifest.id : fallbackId;
    return {
      ok: false,
      id,
      code,
      message,
      originDir: realDir,
      manifest: rawManifest as Partial<MaxmaPluginManifest>,
    };
  }
}

let importSeq = 0;

/**
 * Bun 的 ESM 模块缓存键是解析后的文件路径，查询串不参与缓存键（1.3.14 实测），
 * 因此单靠 `?v=` 无法让改写后的入口重新求值。导入前先清掉插件目录内的缓存条目，
 * 再配合 mtime + 自增序号查询串导入，才能拿到真正的新模块内容。
 */
function purgePluginModuleCache(pluginDir: string): void {
  const cache = (import.meta as unknown as { require?: { cache?: Record<string, unknown> } }).require?.cache;
  if (!cache) return;
  for (const key of Object.keys(cache)) {
    if (key.startsWith("node:") || key.startsWith("bun:")) continue;
    let target: string;
    try { target = path.resolve(key); } catch { continue; }
    if (isInsideRoot(target, pluginDir)) delete cache[key];
  }
}

async function importPluginEntry(
  candidate: TrustedPluginDirCandidate,
  entryRel: string,
  options: TrustedLoadOptions,
): Promise<MaxmaPlugin> {
  const entryPath = path.resolve(candidate.dir, entryRel);
  if (!isInsideRoot(entryPath, candidate.dir) && entryPath !== candidate.dir) {
    throw new PluginLoadError("PLUGIN_PATH_OUTSIDE_ROOT", `插件 ${candidate.id} 入口文件跳出插件目录：${entryRel}`, candidate.id);
  }
  const entryReal = fs.realpathSync.native(entryPath);
  if (!isInsideRoot(entryReal, candidate.dir)) {
    throw new PluginLoadError("PLUGIN_PATH_OUTSIDE_ROOT", `插件 ${candidate.id} 入口符号链接指向插件目录外`, candidate.id);
  }
  if (!/\.(mjs|cjs|js|ts)$/.test(entryReal)) {
    throw new PluginLoadError("PLUGIN_LOAD_FAILED", `插件 ${candidate.id} 入口扩展名不受支持`, candidate.id);
  }
  // 清缓存 + mtime/自增序号查询串：同一毫秒内连续重载也重新求值入口模块。
  importSeq += 1;
  let mtimeMs = 0;
  try { mtimeMs = fs.statSync(entryReal).mtimeMs; } catch { mtimeMs = 0; }
  purgePluginModuleCache(candidate.dir);
  const fileUrl = `${pathToFileURL(entryReal).href}?v=${Math.floor(mtimeMs)}&r=${importSeq}`;
  const mod = await (options.importer ?? defaultImporter)(fileUrl);
  const exported = mod.default ?? mod.plugin ?? mod;
  const resolved = typeof exported === "function" ? await exported() : exported;
  if (!resolved || typeof resolved !== "object") {
    throw new Error("插件入口未导出 MaxmaPlugin 对象或工厂函数");
  }
  const plugin = resolved as MaxmaPlugin;
  if (plugin.manifest?.id !== candidate.manifest.id) {
    throw new PluginLoadError("PLUGIN_ID_MISMATCH", `插件 ${candidate.id} 入口导出的 manifest.id (${plugin.manifest?.id}) 与 plugin.json 不一致`, candidate.id);
  }
  validatePluginManifest(plugin.manifest, options.expectedApiVersion ?? PLUGIN_API_VERSION);
  return plugin;
}

/**
 * 单个候选插件的完整加载：三态边界/权限检查 → 入口模块导入。
 * 不修改任何注册表状态，因此注册表可以先用它构建新实例再原子替换。
 */
async function importTrustedPluginCandidate(
  candidate: TrustedPluginDirCandidate,
  options: TrustedLoadOptions,
): Promise<TrustedPluginImportOutcome> {
  const strict = options.strictMode ?? pluginSdkStrictMode();
  let diagnostics: PluginCheckIssue[] = [];
  if (strict !== "off") {
    diagnostics = [
      ...checkPluginImportBoundary(candidate.dir, {
        ...(candidate.rawEntry ? { entry: candidate.rawEntry } : {}),
        manifest: candidate.manifest,
      }),
      ...checkPluginDirectoryPermissions(candidate.dir).issues,
    ];
    rememberDiagnostics(candidate.id, diagnostics);
    if (strict === "on" && diagnostics.length) {
      return {
        ok: false,
        failures: diagnostics.map((issue) => ({ code: issue.code, message: issue.message })),
        diagnostics,
      };
    }
  }

  const entryRel = resolveEntryRel(candidate.dir, candidate.rawEntry);
  if (!entryRel) return { ok: true, plugin: { manifest: candidate.manifest }, diagnostics };
  try {
    const plugin = await importPluginEntry(candidate, entryRel, options);
    return { ok: true, plugin, diagnostics };
  } catch (error) {
    const code = error instanceof PluginLoadError ? error.code : "PLUGIN_LOAD_FAILED";
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, failures: [{ code, message }], diagnostics };
  }
}

/** 按目录加载单个受信任插件（单插件热重载入口：失败时不保留任何半成品状态）。 */
export async function loadTrustedPluginFromDir(
  dirPath: string,
  options: TrustedLoadOptions = {},
): Promise<TrustedPluginImportOutcome> {
  const read = readTrustedPluginDir(dirPath, {
    ...(options.expectedApiVersion !== undefined ? { expectedApiVersion: options.expectedApiVersion } : {}),
  });
  if (!read.ok) {
    return { ok: false, failures: [{ code: read.code, message: read.message }], diagnostics: [] };
  }
  return importTrustedPluginCandidate(read.candidate, options);
}

/**
 * 扫描受信任插件根目录，加载本地内置/目录插件。
 * 目录名必须等于 manifest.id，realpath 必须位于 rootDir 内（拒绝符号链接逃逸）。
 */
export async function loadTrustedPluginsFromDir(
  rootDir: string,
  sink: PluginLoadSink,
  options: TrustedLoadOptions = {},
): Promise<TrustedLoadResult> {
  const loadedIds: string[] = [];
  const failed: Array<{ id: string; code: string; message: string }> = [];
  if (!rootDir || !fs.existsSync(rootDir)) return { loadedIds, failed };

  let rootReal: string;
  try {
    rootReal = fs.realpathSync.native(rootDir);
  } catch {
    return { loadedIds, failed };
  }
  clearPluginBoundaryDiagnostics();

  const entries = fs.readdirSync(rootReal, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name));

  const candidates: TrustedPluginDirCandidate[] = [];

  for (const entry of entries) {
    const dirPath = path.join(rootReal, entry.name);
    let isDir = false;
    try { isDir = fs.statSync(dirPath).isDirectory(); } catch { isDir = false; }
    if (!isDir) continue;
    const manifestFile = path.join(dirPath, "plugin.json");
    if (!fs.existsSync(manifestFile)) continue;

    let realDir: string;
    try {
      realDir = fs.realpathSync.native(dirPath);
    } catch (error) {
      const msg = `无法解析插件目录：${String(error)}`;
      failed.push({ id: fallbackIdFor(entry.name), code: "PLUGIN_PATH_OUTSIDE_ROOT", message: msg });
      sink.recordLoadFailure({ id: fallbackIdFor(entry.name), status: "failed", code: "PLUGIN_PATH_OUTSIDE_ROOT", message: msg, originDir: dirPath });
      continue;
    }
    if (!isInsideRoot(realDir, rootReal)) {
      const msg = `插件目录 ${entry.name} 解析后超出受信任根目录，已拒绝加载`;
      failed.push({ id: entry.name, code: "PLUGIN_PATH_OUTSIDE_ROOT", message: msg });
      sink.recordLoadFailure({ id: fallbackIdFor(entry.name), status: "failed", code: "PLUGIN_PATH_OUTSIDE_ROOT", message: msg, originDir: dirPath });
      continue;
    }

    const read = readTrustedPluginDir(dirPath, { ...(options.expectedApiVersion !== undefined ? { expectedApiVersion: options.expectedApiVersion } : {}), dirName: entry.name });
    if (!read.ok) {
      failed.push({ id: read.id, code: read.code, message: read.message });
      sink.recordLoadFailure({
        id: read.id,
        ...(read.manifest ? { manifest: read.manifest } : {}),
        status: read.code === "PLUGIN_API_INCOMPATIBLE" ? "incompatible" : "failed",
        code: read.code,
        message: read.message,
        originDir: read.originDir,
      });
      continue;
    }
    candidates.push(read.candidate);
  }

  // 先解析入口模块（可能失败），再交给 sink.loadBatch 统一做依赖拓扑与注册钩子。
  const batch: PluginLoadItem[] = [];
  for (const candidate of candidates) {
    const outcome = await importTrustedPluginCandidate(candidate, options);
    if (outcome.ok) {
      batch.push({
        plugin: outcome.plugin,
        source: "trusted",
        builtin: false,
        originDir: candidate.dir,
        ...(outcome.diagnostics.length ? { diagnostics: outcome.diagnostics } : {}),
      });
      continue;
    }
    for (const failure of outcome.failures) {
      failed.push({ id: candidate.id, code: failure.code, message: failure.message });
    }
    const primary = outcome.failures[0] ?? { code: "PLUGIN_LOAD_FAILED", message: "插件加载失败" };
    sink.recordLoadFailure({
      id: candidate.id,
      manifest: candidate.manifest,
      status: "failed",
      code: primary.code,
      message: primary.message,
      originDir: candidate.dir,
    });
  }

  const results = batch.length ? sink.loadBatch(batch) : [];
  for (const result of results) {
    if (result.status === "loaded" || result.status === "disabled") {
      loadedIds.push(result.id);
    } else {
      failed.push({ id: result.id, code: result.error?.code ?? "PLUGIN_LOAD_FAILED", message: result.error?.message ?? "插件加载失败" });
    }
  }

  return { loadedIds, failed };
}
