/**
 * 运行时能力插件注册表。
 *
 * 所有插件（含 9 个内置能力插件）都经统一 `loadBatch` / `loadPlugin` 注册。
 * 注册钩子写入的是「事务暂存区」：任一钩子未声明注册或抛错，整批贡献作废，
 * 该插件标为 failed，不影响其它插件与核心 Runtime。
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { setCapabilityOverlayProvider } from "../kernel/capability-registry";
import { buildPluginCapabilityOverlay } from "./plugin-capability-overlay";
import type { MaxmaToolDescriptor } from "../tools/descriptor";
import {
  PLUGIN_API_VERSION,
  PluginLoadError,
  validatePluginManifest,
  type CapabilityRegistration,
  type DocRegistration,
  type MaxmaPlugin,
  type MaxmaPluginManifest,
  type PluginContributionSet,
  type PluginLoadErrorCode,
  type RouteRegistration,
} from "./plugin-contract";
import { createContributionStaging, diffContributions, emptyContributionSet, runPluginRegistrationHooks } from "./plugin-staging";
import type { PluginCheckIssue, PluginSdkStrictMode } from "./plugin-boundary";
import {
  BUILTIN_CAPABILITY_PLUGINS,
  getPluginBoundaryDiagnostics,
  loadTrustedPluginFromDir,
  loadTrustedPluginsFromDir,
  orderPluginIdsByDependencies,
  type PluginLoadItem,
  type PluginRegistryLoadResult,
  type TrustedLoadResult,
} from "./plugin-loader";

export type PluginRuntimeStatus = "loaded" | "disabled" | "failed" | "incompatible";

export interface PluginRecordView {
  id: string;
  title: string;
  description: string;
  version: string;
  apiVersion: number;
  builtin: boolean;
  source: "builtin" | "trusted";
  originDir?: string;
  /** 用户期望的启用开关（持久化）。 */
  enabled: boolean;
  /** 当前是否真正生效（含注册表开关、依赖链与加载状态）。 */
  active: boolean;
  status: PluginRuntimeStatus;
  error?: { code: string; message: string };
  manifest: MaxmaPluginManifest;
  /** 边界/目录权限静态检查发现的问题（shadow 模式下仍可加载，但会在此列出）。 */
  diagnostics?: PluginCheckIssue[];
  registered: {
    capabilities: string[];
    tools: string[];
    deferredTools: string[];
    panes: string[];
    objectTypes: string[];
    docs: DocRegistration[];
    routes: RouteRegistration[];
  };
}

interface InternalRecord {
  id: string;
  plugin: MaxmaPlugin | null;
  manifest: MaxmaPluginManifest;
  builtin: boolean;
  source: "builtin" | "trusted";
  originDir?: string;
  enabled: boolean;
  status: PluginRuntimeStatus;
  error?: { code: string; message: string };
  contributions: PluginContributionSet;
  diagnostics?: PluginCheckIssue[];
  loadedAt?: number;
}

export interface PluginRegistryOptions {
  storePath?: string | null;
  trustedDir?: string | null;
}

export interface PluginContributionDiff {
  tools: { added: string[]; removed: string[] };
  panes: { added: string[]; removed: string[] };
  capabilities: { added: string[]; removed: string[] };
}

export interface PluginReloadResult {
  plugin: PluginRecordView;
  diff: PluginContributionDiff;
}

export interface DisabledContributionSets {
  registryEnabled: boolean;
  tools: string[];
  panes: string[];
  capabilities: string[];
  objectTypes: string[];
}


/** 注册表总开关：MAXMA_PLUGIN_REGISTRY=off 时完全回退旧行为（全部内置可用、不裁剪）。 */
export function isPluginRegistryEnabled(): boolean {
  return process.env.MAXMA_PLUGIN_REGISTRY !== "off";
}

function partialManifest(input: Partial<MaxmaPluginManifest> | null | undefined, fallbackId: string): MaxmaPluginManifest {
  const rawScopes = Array.isArray(input?.scopes) ? input.scopes.filter((s): s is MaxmaPluginManifest["scopes"][number] =>
    s === "backend" || s === "sidecar" || s === "web" || s === "desktop") : [];
  const strings = (value: unknown) => Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === "string"))] : [];
  const id = typeof input?.id === "string" && input.id ? input.id : fallbackId;
  return {
    id,
    version: typeof input?.version === "string" && input.version ? input.version : "0.0.0",
    apiVersion: typeof input?.apiVersion === "number" && Number.isInteger(input.apiVersion) ? input.apiVersion : 0,
    title: typeof input?.title === "string" && input.title ? input.title : id,
    description: typeof input?.description === "string" ? input.description : "",
    scopes: rawScopes.length ? rawScopes : ["sidecar"],
    capabilities: strings(input?.capabilities),
    ...(input?.objectTypes !== undefined ? { objectTypes: strings(input.objectTypes) } : {}),
    ...(input?.tools !== undefined ? { tools: strings(input.tools) } : {}),
    ...(input?.panes !== undefined ? { panes: strings(input.panes) } : {}),
    ...(input?.dependencies !== undefined ? { dependencies: strings(input.dependencies) } : {}),
    ...(input?.permissions !== undefined ? { permissions: strings(input.permissions) } : {}),
  };
}

export class PluginRegistry {
  readonly storePath: string | null;
  private readonly trustedDir: string | null;
  private records = new Map<string, InternalRecord>();
  private overrides: Record<string, boolean> = {};
  private listeners = new Set<() => void>();
  private trustedLoaded = false;
  private cache: { key: string; sets: DisabledContributionSets } | null = null;

  constructor(options: PluginRegistryOptions = {}) {
    this.storePath = options.storePath === undefined ? defaultPluginStatePath() : options.storePath;
    this.trustedDir = options.trustedDir === undefined
      ? (process.env.MAXMA_TRUSTED_PLUGINS_DIR || defaultPluginsRoot())
      : options.trustedDir;
    this.loadOverrides();
  }

  private loadOverrides(): void {
    if (!this.storePath) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.storePath, "utf8")) as { enabled?: unknown };
      if (raw && raw.enabled && typeof raw.enabled === "object" && !Array.isArray(raw.enabled)) {
        for (const [key, value] of Object.entries(raw.enabled as Record<string, unknown>)) {
          if (typeof value === "boolean") this.overrides[key] = value;
        }
      }
    } catch {
      this.overrides = {};
    }
  }

  private persistOverrides(): void {
    if (!this.storePath) return;
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
    const tmp = `${this.storePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, enabled: this.overrides }, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, this.storePath);
  }

  private versionSeq = 0;

  private bump(): void {
    this.versionSeq += 1;
    this.cache = null;
    for (const listener of this.listeners) {
      try { listener(); } catch { /* 监听器异常不影响注册表 */ }
    }
  }

  onDidChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  listManifestIds(): string[] {
    return [...this.records.keys()];
  }

  loadBuiltins(): void {
    this.loadBatch(BUILTIN_CAPABILITY_PLUGINS.map((plugin) => ({ plugin, source: "builtin", builtin: true })));
  }

  async loadTrusted(force = false): Promise<TrustedLoadResult> {
    if (!this.trustedDir) return { loadedIds: [], failed: [] };
    if (this.trustedLoaded && !force) return { loadedIds: [], failed: [] };
    if (force) {
      for (const [id, record] of [...this.records.entries()]) {
        if (record.source === "trusted") this.records.delete(id);
      }
      this.bump();
    }
    this.trustedLoaded = true;
    return loadTrustedPluginsFromDir(this.trustedDir, this, {
      // 支持同进程内重读本地入口变更（仅限本地 file URL，已拒绝远程协议）。
    });
  }

  loadPlugin(plugin: MaxmaPlugin, options: { source?: "builtin" | "trusted"; builtin?: boolean; originDir?: string } = {}): PluginRecordView {
    const results = this.loadBatch([{
      plugin,
      source: options.source ?? (options.builtin ? "builtin" : "trusted"),
      builtin: options.builtin ?? false,
      ...(options.originDir ? { originDir: options.originDir } : {}),
    }]);
    const result = results[0];
    return this.toView(this.records.get(result?.id ?? plugin.manifest?.id)!) ?? this.toFailureFallbackView(result);
  }

  private toFailureFallbackView(result?: PluginRegistryLoadResult): PluginRecordView {
    const id = result?.id ?? "unknown";
    const manifest = this.records.get(id)?.manifest ?? partialManifest({ id }, id);
    return {
      id,
      title: manifest.title,
      description: manifest.description,
      version: manifest.version,
      apiVersion: manifest.apiVersion,
      builtin: false,
      source: "trusted",
      enabled: false,
      active: false,
      status: "failed",
      error: result?.error ?? { code: "PLUGIN_LOAD_FAILED", message: "插件加载失败" },
      manifest,
      registered: { capabilities: [], tools: [], deferredTools: [], panes: [], objectTypes: [], docs: [], routes: [] },
    };
  }

  loadBatch(items: PluginLoadItem[]): PluginRegistryLoadResult[] {
    const pending = new Map<string, InternalRecord>();
    const outcomes = new Map<string, PluginRegistryLoadResult>();

    for (const item of items) {
      const rawId = item.plugin?.manifest && typeof item.plugin.manifest.id === "string" ? item.plugin.manifest.id : "invalid-plugin";
      try {
        const manifest = validatePluginManifest(item.plugin?.manifest, PLUGIN_API_VERSION);
        const existing = this.records.get(manifest.id);
        if (existing && item.source !== "trusted") {
          throw new PluginLoadError("PLUGIN_ID_MISMATCH", `插件 id ${manifest.id} 已存在，不能重复注册`, manifest.id);
        }
        if (existing?.builtin && !item.builtin) {
          throw new PluginLoadError("PLUGIN_ID_MISMATCH", `插件 ${manifest.id} 与内置能力插件冲突`, manifest.id);
        }
        const enabled = this.overrides[manifest.id] !== undefined ? this.overrides[manifest.id]! : (existing?.enabled ?? true);
        const record: InternalRecord = {
          id: manifest.id,
          plugin: item.plugin,
          manifest,
          builtin: Boolean(item.builtin),
          source: item.source,
          ...(item.originDir ? { originDir: item.originDir } : {}),
          enabled,
          status: enabled ? "loaded" : "disabled",
          contributions: emptyContributionSet(),
          ...(item.diagnostics?.length ? { diagnostics: item.diagnostics } : {}),
        };
        if (existing) this.records.delete(manifest.id);
        this.records.set(manifest.id, record);
        pending.set(manifest.id, record);
      } catch (error) {
        const code = error instanceof PluginLoadError ? error.code : "PLUGIN_MANIFEST_INVALID";
        const message = error instanceof Error ? error.message : String(error);
        this.recordLoadFailure({
          id: rawId,
          manifest: (item.plugin?.manifest ?? null) as Partial<MaxmaPluginManifest> | null,
          status: code === "PLUGIN_API_INCOMPATIBLE" ? "incompatible" : "failed",
          code,
          message,
          ...(item.originDir ? { originDir: item.originDir } : {}),
        });
        outcomes.set(rawId, { id: rawId, status: code === "PLUGIN_API_INCOMPATIBLE" ? "incompatible" : "failed", error: { code, message } });
      }
    }

    const manifests = [...this.records.values()]
      .filter((record) => record.status !== "incompatible")
      .map((record) => record.manifest);
    const knownIds = new Set(this.records.keys());
    const { order, errors } = orderPluginIdsByDependencies(manifests, knownIds);

    for (const [id, err] of errors) {
      const record = pending.get(id);
      if (record) this.failRecord(record, err.code, err.message);
    }

    for (const id of order) {
      const record = pending.get(id);
      if (!record || record.status === "failed") continue;
      this.executeHooks(record);
    }

    for (const [id] of pending) {
      const record = this.records.get(id)!;
      outcomes.set(id, {
        id,
        status: record.status,
        ...(record.error ? { error: record.error } : {}),
      });
    }
    this.bump();
    return items.map((item) => outcomes.get(item.plugin?.manifest?.id) ?? {
      id: item.plugin?.manifest?.id ?? "invalid-plugin",
      status: "failed",
      error: { code: "PLUGIN_LOAD_FAILED", message: "插件未能进入加载流程" },
    });
  }

  private executeHooks(record: InternalRecord): void {
    const { manifest } = record;
    for (const dep of manifest.dependencies ?? []) {
      const depRecord = this.records.get(dep);
      if (!depRecord) {
        this.failRecord(record, "PLUGIN_DEPENDENCY_MISSING", `插件 ${manifest.id} 依赖的插件 ${dep} 未加载`);
        return;
      }
      if (depRecord.status === "failed" || depRecord.status === "incompatible") {
        this.failRecord(record, "PLUGIN_DEPENDENCY_UNAVAILABLE", `插件 ${manifest.id} 的依赖 ${dep} 未就绪（${depRecord.status}）`);
        return;
      }
    }

    const staging = emptyContributionSet();
    const plugin = record.plugin;
    const registries = createContributionStaging(manifest, {
      source: record.source,
      staging,
      isToolNameTaken: (name) => this.isToolNameTakenByOther(manifest.id, name),
    }).registries;
    try {
      runPluginRegistrationHooks(plugin, registries);
    } catch (error) {
      const code = error instanceof PluginLoadError ? error.code : "PLUGIN_LOAD_FAILED";
      const message = error instanceof Error ? error.message : String(error);
      this.failRecord(record, code, message);
      return;
    }

    record.contributions = staging;
    record.status = record.enabled ? "loaded" : "disabled";
    delete record.error;
    record.loadedAt = Date.now();
  }

  private failRecord(record: InternalRecord, code: string, message: string): void {
    record.status = code === "PLUGIN_API_INCOMPATIBLE" ? "incompatible" : "failed";
    record.error = { code, message };
    record.contributions = emptyContributionSet();
  }

  private isToolNameTakenByOther(pluginId: string, name: string): boolean {
    return [...this.records.values()].some((other) =>
      other.id !== pluginId && this.isEffectivelyEnabled(other.id)
      && other.contributions.tools.some((item) => item.descriptor.name === name));
  }

  private assertNoActiveDependents(id: string, consequence: string): void {
    const dependents = [...this.records.values()]
      .filter((other) => other.id !== id && other.enabled && this.isEffectivelyEnabled(other.id) && (other.manifest.dependencies ?? []).includes(id))
      .map((other) => other.id);
    if (dependents.length) {
      throw new PluginLoadError(
        "PLUGIN_DEPENDENCY_IN_USE",
        `插件 ${id} 仍被启用中的插件依赖（${dependents.join("、")}），${consequence}`,
        id,
        { dependents },
      );
    }
  }

  /** 卸载单个受信任插件（内置插件与仍被启用插件依赖的插件拒绝卸载）。 */
  unloadPlugin(id: string): PluginRecordView {
    const record = this.records.get(id);
    if (!record) throw new PluginLoadError("PLUGIN_NOT_FOUND", `能力插件 ${id} 不存在`, id);
    if (record.builtin) throw new PluginLoadError("PLUGIN_NOT_LOADABLE", `内置能力插件 ${id} 不支持卸载`, id);
    this.assertNoActiveDependents(id, "不能卸载");
    this.records.delete(id);
    this.bump();
    return this.toView(record);
  }

  /**
   * 原子重载单个受信任插件：新实例的导入与全部注册钩子都在注册表状态之外完成，
   * 只有全部校验通过才替换该插件的贡献。任一环节失败（导入抛错、清单非法、
   * 声明校验不通过、依赖拓扑冲突、边界/权限检查在 on 模式拒绝）都抛 PluginLoadError
   * 并完整保留旧实例、旧工具/面板/能力与旧状态，其他插件不受影响。
   */
  async reloadTrustedPlugin(id: string, options: { strictMode?: PluginSdkStrictMode } = {}): Promise<PluginReloadResult> {
    const existing = this.records.get(id);
    if (!existing) throw new PluginLoadError("PLUGIN_NOT_FOUND", `能力插件 ${id} 不存在`, id);
    if (existing.builtin || existing.source !== "trusted") {
      throw new PluginLoadError("PLUGIN_NOT_LOADABLE", `内置或非受信任目录插件 ${id} 不支持单独热重载`, id);
    }
    if (!existing.originDir) throw new PluginLoadError("PLUGIN_NOT_LOADABLE", `插件 ${id} 缺少来源目录，无法热重载`, id);

    const outcome = await loadTrustedPluginFromDir(existing.originDir, {
      ...(options.strictMode ? { strictMode: options.strictMode } : {}),
    });
    if (!outcome.ok) {
      const primary = outcome.failures[0] ?? { code: "PLUGIN_LOAD_FAILED", message: "插件加载失败" };
      throw new PluginLoadError(primary.code as PluginLoadErrorCode, primary.message, id);
    }

    const candidate = outcome.plugin;
    const manifest = validatePluginManifest(candidate.manifest, PLUGIN_API_VERSION);
    if (manifest.id !== id) {
      throw new PluginLoadError("PLUGIN_ID_MISMATCH", `插件 ${id} 的目录现在导出 manifest.id ${manifest.id}，热重载已拒绝`, id);
    }
    for (const dep of manifest.dependencies ?? []) {
      const depRecord = this.records.get(dep);
      if (!depRecord) {
        throw new PluginLoadError("PLUGIN_DEPENDENCY_MISSING", `插件 ${id} 依赖的插件 ${dep} 未加载`, id);
      }
      if (depRecord.status === "failed" || depRecord.status === "incompatible") {
        throw new PluginLoadError("PLUGIN_DEPENDENCY_UNAVAILABLE", `插件 ${id} 的依赖 ${dep} 未就绪（${depRecord.status}）`, id);
      }
    }
    const knownIds = new Set(this.records.keys());
    const beforeErrors = orderPluginIdsByDependencies(
      [...this.records.values()].filter((record) => record.status !== "incompatible").map((record) => record.manifest),
      knownIds,
    ).errors;
    const afterErrors = orderPluginIdsByDependencies(
      [...this.records.values()]
        .filter((record) => record.status !== "incompatible")
        .map((record) => (record.id === id ? manifest : record.manifest)),
      knownIds,
    ).errors;
    for (const [depId, error] of afterErrors) {
      if (beforeErrors.has(depId)) continue;
      throw new PluginLoadError(error.code, `热重载 ${id} 会破坏依赖拓扑：${error.message}`, id);
    }

    const { staging, registries } = createContributionStaging(manifest, {
      source: "trusted",
      isToolNameTaken: (name) => this.isToolNameTakenByOther(id, name),
    });
    try {
      runPluginRegistrationHooks(candidate, registries);
    } catch (error) {
      const code = error instanceof PluginLoadError ? error.code : "PLUGIN_LOAD_FAILED";
      throw new PluginLoadError(code, error instanceof Error ? error.message : String(error), id);
    }

    const diff = diffContributions(existing.contributions, staging);
    existing.plugin = candidate;
    existing.manifest = manifest;
    existing.contributions = staging;
    existing.diagnostics = outcome.diagnostics.length ? outcome.diagnostics : undefined;
    delete existing.error;
    existing.status = existing.enabled ? "loaded" : "disabled";
    existing.loadedAt = Date.now();
    this.bump();
    return { plugin: this.toView(existing), diff };
  }

  recordLoadFailure(input: {
    id: string;
    manifest?: Partial<MaxmaPluginManifest> | null;
    status: "failed" | "incompatible";
    code: string;
    message: string;
    originDir?: string;
  }): void {
    const manifest = partialManifest({ ...(input.manifest ?? {}), id: input.id }, input.id);
    const existing = this.records.get(input.id);
    if (existing?.builtin) return;
    const record: InternalRecord = {
      id: input.id,
      plugin: null,
      manifest,
      builtin: existing?.builtin ?? false,
      source: existing?.source ?? (input.originDir ? "trusted" : "trusted"),
      ...(input.originDir ? { originDir: input.originDir } : {}),
      enabled: this.overrides[input.id] ?? true,
      status: input.status,
      error: { code: input.code, message: input.message },
      contributions: emptyContributionSet(),
    };
    this.records.set(input.id, record);
    this.bump();
  }

  isEffectivelyEnabled(id: string, seen = new Set<string>()): boolean {
    if (!isPluginRegistryEnabled()) return true;
    const record = this.records.get(id);
    if (!record || seen.has(id)) return false;
    seen.add(id);
    if (!record.enabled || record.status === "failed" || record.status === "incompatible") return false;
    for (const dep of record.manifest.dependencies ?? []) {
      if (!this.isEffectivelyEnabled(dep, seen)) return false;
    }
    return true;
  }

  /** 插件自身状态为 loaded 且依赖链均启用（与全局注册表开关无关）。 */
  isPluginEnabled(id: string, seen = new Set<string>()): boolean {
    if (!isPluginRegistryEnabled()) return true;
    return this.isEffectivelyEnabled(id, seen);
  }

  private computeDisabledSets(): DisabledContributionSets {
    const key = `${isPluginRegistryEnabled()}:${this.versionSeq}`;
    if (this.cache && this.cache.key === key) return this.cache.sets;
    if (!isPluginRegistryEnabled()) {
      const empty: DisabledContributionSets = { registryEnabled: false, tools: [], panes: [], capabilities: [], objectTypes: [] };
      this.cache = { key, sets: empty };
      return empty;
    }
    const inactive: InternalRecord[] = [];
    const active: InternalRecord[] = [];
    for (const record of this.records.values()) {
      if (this.isEffectivelyEnabled(record.id)) active.push(record);
      else inactive.push(record);
    }
    const unionMinus = (pick: (r: InternalRecord) => string[]) => {
      const enabledSet = new Set<string>();
      for (const record of active) for (const value of pick(record)) enabledSet.add(value);
      const out = new Set<string>();
      for (const record of inactive) for (const value of pick(record)) if (!enabledSet.has(value)) out.add(value);
      return [...out].sort();
    };
    const sets: DisabledContributionSets = {
      registryEnabled: true,
      tools: unionMinus((r) => [
        ...(r.manifest.tools ?? []),
        ...(r.status !== "failed" && r.status !== "incompatible" ? r.contributions.tools.map((t) => t.descriptor.name) : []),
      ]),
      panes: unionMinus((r) => [...(r.manifest.panes ?? []), ...r.contributions.panes.map((p) => p.id)]),
      capabilities: unionMinus((r) => r.manifest.capabilities),
      objectTypes: unionMinus((r) => r.manifest.objectTypes ?? []),
    };
    this.cache = { key, sets };
    return sets;
  }

  getDisabledSets(): DisabledContributionSets {
    return this.computeDisabledSets();
  }

  isToolDisabled(name: string): boolean {
    if (!isPluginRegistryEnabled()) return false;
    return this.getDisabledSets().tools.includes(name);
  }

  setEnabled(id: string, enabled: boolean): PluginRecordView {
    const record = this.records.get(id);
    if (!record) throw new PluginLoadError("PLUGIN_NOT_FOUND", `能力插件 ${id} 不存在`, id);
    if (typeof enabled !== "boolean") throw new PluginLoadError("PLUGIN_MANIFEST_INVALID", "enabled 必须是布尔值", id);

    if (enabled) {
      if (record.status === "failed" || record.status === "incompatible") {
        throw new PluginLoadError(
          "PLUGIN_NOT_LOADABLE",
          `插件 ${id} 当前处于 ${record.status} 状态，不能启用：${record.error?.message ?? "加载失败"}`,
          id,
        );
      }
      for (const dep of record.manifest.dependencies ?? []) {
        const depRecord = this.records.get(dep);
        if (!depRecord || depRecord.status === "failed" || depRecord.status === "incompatible" || !depRecord.enabled) {
          throw new PluginLoadError(
            "PLUGIN_DEPENDENCY_UNAVAILABLE",
            `插件 ${id} 的依赖 ${dep} 当前不可用或未启用，请先启用依赖插件`,
            id,
            { dependency: dep },
          );
        }
      }
    } else {
      const dependents = [...this.records.values()]
        .filter((other) => other.id !== id && other.enabled && this.isEffectivelyEnabled(other.id) && (other.manifest.dependencies ?? []).includes(id))
        .map((other) => other.id);
      if (dependents.length) {
        throw new PluginLoadError(
          "PLUGIN_DEPENDENCY_IN_USE",
          `插件 ${id} 仍被启用中的插件依赖（${dependents.join("、")}），请先停用依赖它的插件`,
          id,
          { dependents },
        );
      }
    }

    this.overrides[id] = enabled;
    record.enabled = enabled;
    if (record.status === "loaded" || record.status === "disabled") {
      record.status = enabled ? "loaded" : "disabled";
    }
    this.persistOverrides();
    this.bump();
    return this.toView(record);
  }

  list(): PluginRecordView[] {
    return [...this.records.values()].map((record) => this.toView(record));
  }

  get(id: string): PluginRecordView | undefined {
    const record = this.records.get(id);
    return record ? this.toView(record) : undefined;
  }

  activeDocs(): DocRegistration[] {
    const out: DocRegistration[] = [];
    for (const record of this.records.values()) {
      if (this.isEffectivelyEnabled(record.id)) out.push(...record.contributions.docs);
    }
    return out;
  }

  getCapabilityRegistrations(): CapabilityRegistration[] {
    const out: CapabilityRegistration[] = [];
    for (const record of this.records.values()) {
      if (this.isEffectivelyEnabled(record.id)) out.push(...record.contributions.capabilities);
    }
    return out;
  }

  activePluginToolRegistrations(): Array<{ descriptor: MaxmaToolDescriptor; deferred: boolean }> {
    const out: Array<{ descriptor: MaxmaToolDescriptor; deferred: boolean }> = [];
    const seen = new Set<string>();
    for (const record of this.records.values()) {
      if (record.source !== "trusted" || !this.isEffectivelyEnabled(record.id)) continue;
      for (const item of record.contributions.tools) {
        if (seen.has(item.descriptor.name) || this.isToolDisabled(item.descriptor.name)) continue;
        seen.add(item.descriptor.name);
        out.push({ descriptor: item.descriptor, deferred: item.deferred });
      }
    }
    return out;
  }

  private toView(record: InternalRecord): PluginRecordView {
    const tools = record.contributions.tools.map((item) => item.descriptor.name);
    const diagnostics = record.diagnostics ?? getPluginBoundaryDiagnostics()[record.id];
    return {
      id: record.id,
      title: record.manifest.title,
      description: record.manifest.description,
      version: record.manifest.version,
      apiVersion: record.manifest.apiVersion,
      builtin: record.builtin,
      source: record.source,
      ...(record.originDir ? { originDir: record.originDir } : {}),
      enabled: record.enabled,
      active: this.isEffectivelyEnabled(record.id),
      status: record.status,
      ...(record.error ? { error: record.error } : {}),
      manifest: record.manifest,
      ...(diagnostics?.length ? { diagnostics } : {}),
      registered: {
        capabilities: record.contributions.capabilities.map((item) => item.id),
        tools,
        deferredTools: record.contributions.tools.filter((item) => item.deferred).map((item) => item.descriptor.name),
        panes: record.contributions.panes.map((item) => item.id),
        objectTypes: record.contributions.objects.map((item) => item.type),
        docs: record.contributions.docs,
        routes: record.contributions.routes,
      },
    };
  }

}

// ── 默认单例与进程内快捷函数（Sidecar 工具装配/拦截、Backend 路由共用） ──

export function defaultPluginStatePath(): string {
  return process.env.MAXMA_PLUGIN_STATE_PATH
    || path.join(process.env.MAXMA_DATA_DIR || process.cwd(), "api", "data", "maxma-capability-plugins.json");
}

export function defaultPluginsRoot(): string {
  return process.env.MAXMA_TRUSTED_PLUGINS_DIR || path.join(process.env.MAXMA_DATA_DIR || process.cwd(), "plugins");
}

let defaultRegistry: PluginRegistry | null = null;

export function getDefaultPluginRegistry(options?: { storePath?: string | null; trustedDir?: string | null }): PluginRegistry {
  if (defaultRegistry) {
    if (options?.storePath !== undefined && defaultRegistry.storePath !== (options.storePath ?? null)) {
      resetDefaultPluginRegistryForTests();
    } else {
      return defaultRegistry;
    }
  }
  defaultRegistry = new PluginRegistry({ storePath: options?.storePath, ...(options?.trustedDir !== undefined ? { trustedDir: options.trustedDir } : {}) });
  defaultRegistry.loadBuiltins();
  setCapabilityOverlayProvider((base, env) => buildPluginCapabilityOverlay(defaultRegistry!, defaultRegistry!.getCapabilityRegistrations(), base, env));
  return defaultRegistry;
}

let defaultInitPromise: Promise<PluginRegistry> | null = null;
let defaultInitTarget: PluginRegistry | null = null;

/** 确保内置 + 受信任目录插件均已加载（幂等；Backend 启动与插件路由前调用）。 */
export function ensureDefaultPluginRegistryLoaded(options?: { storePath?: string; trustedDir?: string }): Promise<PluginRegistry> {
  const registry = getDefaultPluginRegistry(options);
  if (!defaultInitPromise || defaultInitTarget !== registry) {
    defaultInitTarget = registry;
    defaultInitPromise = registry.loadTrusted(true).then(() => registry).catch(() => registry);
  }
  return defaultInitPromise;
}

export function resetDefaultPluginRegistryForTests(): void {
  defaultRegistry = null;
  defaultInitPromise = null;
  defaultInitTarget = null;
  setCapabilityOverlayProvider(null);
}

/** 工具名是否因插件被禁用而不可装配/不可执行（含旧会话已装配工具的运行时拦截）。 */
export function isToolDisabledByPlugin(name: string): boolean {
  if (!isPluginRegistryEnabled()) return false;
  return getDefaultPluginRegistry().isToolDisabled(name);
}

export function activePluginToolRegistrations(): Array<{ descriptor: MaxmaToolDescriptor; deferred: boolean }> {
  return getDefaultPluginRegistry().activePluginToolRegistrations();
}

export function getDisabledContributionSets(): DisabledContributionSets {
  return getDefaultPluginRegistry().getDisabledSets();
}

export function isPluginActiveById(id: string): boolean {
  if (!isPluginRegistryEnabled()) return true;
  return getDefaultPluginRegistry().isEffectivelyEnabled(id);
}

export function pluginIdForDocumentKind(kind: "deck" | "canvas"): string {
  return kind === "deck" ? "deck" : "canvas";
}

export const PLUGIN_CONTRACT_VERSION = PLUGIN_API_VERSION;
