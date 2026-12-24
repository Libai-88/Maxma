/**
 * 插件贡献暂存区（事务暂存 + 声明校验）。
 *
 * 生产注册表（`plugin-registry.ts`）与测试夹具（`plugin-sdk/v1/testing.ts`）共用这一套规则：
 * 注册钩子只能登记清单里声明过的能力/工具/对象/面板/文档，工具描述符还要过
 * `validatePluginToolDescriptor`；任一校验失败即抛错，调用方据此整批作废。
 */

import { DEFAULT_RESULT_MAX_CHARS } from "../tools/result-projection";
import type { MaxmaToolDescriptor } from "../tools/descriptor";
import {
  PluginLoadError,
  validatePluginToolDescriptor,
  type CapabilityRegistration,
  type CapabilityRegistry,
  type DocRegistration,
  type DocsRegistry,
  type MaxmaPlugin,
  type MaxmaPluginManifest,
  type ObjectRegistry,
  type ObjectTypeRegistration,
  type PaneRegistration,
  type PaneRegistry,
  type PluginContributionSet,
  type RouteRegistration,
  type RouteRegistry,
  type ToolRegistrationOptions,
  type ToolRegistry,
} from "./plugin-contract";

export interface PluginRegistrySet {
  capabilities: CapabilityRegistry;
  tools: ToolRegistry;
  objects: ObjectRegistry;
  routes: RouteRegistry;
  panes: PaneRegistry;
  docs: DocsRegistry;
}

export interface ContributionStagingOptions {
  source: "builtin" | "trusted";
  /** 复用调用方已有的暂存对象（生产注册表靠它做「整批作废」）。 */
  staging?: PluginContributionSet;
  /** 其他已启用插件是否占用了该工具名（跨插件冲突检测）。 */
  isToolNameTaken?: (name: string) => boolean;
}

export interface ContributionStaging {
  staging: PluginContributionSet;
  registries: PluginRegistrySet;
}

export function emptyContributionSet(): PluginContributionSet {
  return { capabilities: [], tools: [], objects: [], routes: [], panes: [], docs: [] };
}

/** 按 manifest 声明校验并暂存各类注册；未声明或重复的贡献直接抛 PluginLoadError。 */
export function createContributionStaging(
  manifest: MaxmaPluginManifest,
  options: ContributionStagingOptions,
): ContributionStaging {
  const staging = options.staging ?? emptyContributionSet();

  const capabilities: CapabilityRegistry = {
    register: (cap: CapabilityRegistration) => {
      if (!manifest.capabilities.includes(cap.id)) {
        throw new PluginLoadError("PLUGIN_CAPABILITY_UNDECLARED", `插件 ${manifest.id} 未在 manifest.capabilities 声明能力 ${cap.id}`, manifest.id);
      }
      if (staging.capabilities.some((item) => item.id === cap.id)) {
        throw new PluginLoadError("PLUGIN_CAPABILITY_UNDECLARED", `插件 ${manifest.id} 重复注册能力 ${cap.id}`, manifest.id);
      }
      staging.capabilities.push({
        ...cap,
        tools: cap.tools ? [...cap.tools] : undefined,
        objectTypes: cap.objectTypes ? [...cap.objectTypes] : undefined,
        permissions: cap.permissions ? [...cap.permissions] : undefined,
      });
    },
    list: () => [...staging.capabilities],
  };

  const tools: ToolRegistry = {
    register: (descriptor: MaxmaToolDescriptor, toolOptions?: ToolRegistrationOptions) => {
      const name = descriptor?.name ?? "";
      if (!manifest.tools?.includes(name)) {
        throw new PluginLoadError("PLUGIN_TOOL_UNDECLARED", `插件 ${manifest.id} 未在 manifest.tools 声明工具 ${name || "(空)"}`, manifest.id);
      }
      validatePluginToolDescriptor(descriptor);
      if (options.isToolNameTaken?.(name) || staging.tools.some((item) => item.descriptor.name === name)) {
        throw new PluginLoadError("PLUGIN_TOOL_UNDECLARED", `插件工具 ${name} 与另一已启用插件冲突或重复注册`, manifest.id);
      }
      const requestedBudget = descriptor.resultBudget?.maxChars ?? DEFAULT_RESULT_MAX_CHARS;
      const maxChars = Math.max(1000, Math.min(DEFAULT_RESULT_MAX_CHARS, Math.floor(requestedBudget)));
      const wrapped: MaxmaToolDescriptor = {
        ...descriptor,
        resultBudget: { ...descriptor.resultBudget, maxChars },
      };
      // 外部插件工具强制 deferred；内置元数据注册可显式指定但默认也是 deferred。
      const deferred = options.source === "builtin" ? (toolOptions?.deferred ?? true) : true;
      staging.tools.push({ descriptor: wrapped, deferred, summary: toolOptions?.summary ?? descriptor.description.slice(0, 160) });
    },
    list: () => [...staging.tools],
  };

  const objects: ObjectRegistry = {
    register: (obj: ObjectTypeRegistration) => {
      if (!manifest.objectTypes?.includes(obj.type)) {
        throw new PluginLoadError("PLUGIN_OBJECT_UNDECLARED", `插件 ${manifest.id} 未在 manifest.objectTypes 声明对象类型 ${obj.type}`, manifest.id);
      }
      if (!staging.objects.some((item) => item.type === obj.type)) staging.objects.push({ ...obj });
    },
    list: () => [...staging.objects],
  };

  const routes: RouteRegistry = {
    register: (route: RouteRegistration) => {
      if (!manifest.scopes.includes("backend") || !route.path.startsWith("/api/") || !/^[A-Z]+$/.test(route.method)) {
        throw new PluginLoadError("PLUGIN_ROUTE_UNDECLARED", `插件 ${manifest.id} 注册路由需声明 backend scope、合法 HTTP 方法与 /api/ 路径`, manifest.id);
      }
      staging.routes.push({ ...route });
    },
    list: () => [...staging.routes],
  };

  const panes: PaneRegistry = {
    register: (pane: PaneRegistration) => {
      if (!manifest.panes?.includes(pane.id)) {
        throw new PluginLoadError("PLUGIN_PANE_UNDECLARED", `插件 ${manifest.id} 未在 manifest.panes 声明面板 ${pane.id}`, manifest.id);
      }
      if (!staging.panes.some((item) => item.id === pane.id)) staging.panes.push({ ...pane });
    },
    list: () => [...staging.panes],
  };

  const docs: DocsRegistry = {
    register: (doc: DocRegistration) => {
      const allowedByCapability = Boolean(doc.capabilityId && manifest.capabilities.includes(doc.capabilityId));
      const allowedById = doc.id.startsWith(`${manifest.id}.`) || doc.id.startsWith(`${manifest.id}:`);
      if (!doc.title || (!allowedByCapability && !allowedById)) {
        throw new PluginLoadError("PLUGIN_DOCS_UNDECLARED", `插件 ${manifest.id} 注册的文档 ${doc.id} 未归属其声明的 capability 或插件前缀`, manifest.id);
      }
      staging.docs.push({ ...doc });
    },
    list: () => [...staging.docs],
  };

  return { staging, registries: { capabilities, tools, objects, routes, panes, docs } };
}

/** 按固定顺序执行插件的注册钩子（任一项抛错直接冒泡，由调用方整批作废）。 */
export function runPluginRegistrationHooks(plugin: MaxmaPlugin | null | undefined, registries: PluginRegistrySet): void {
  plugin?.registerCapabilities?.(registries.capabilities);
  plugin?.registerTools?.(registries.tools);
  plugin?.registerObjects?.(registries.objects);
  plugin?.registerRoutes?.(registries.routes);
  plugin?.registerPanes?.(registries.panes);
  plugin?.registerDocs?.(registries.docs);
}

/** 两组贡献的差异（热重载前后对比：工具 / 面板 / 能力）。 */
export function diffContributions(before: PluginContributionSet, after: PluginContributionSet): {
  tools: { added: string[]; removed: string[] };
  panes: { added: string[]; removed: string[] };
  capabilities: { added: string[]; removed: string[] };
} {
  const pick = (set: PluginContributionSet) => ({
    tools: set.tools.map((item) => item.descriptor.name),
    panes: set.panes.map((item) => item.id),
    capabilities: set.capabilities.map((item) => item.id),
  });
  const previous = pick(before);
  const next = pick(after);
  const delta = (from: string[], to: string[]) => ({
    added: to.filter((value) => !from.includes(value)).sort(),
    removed: from.filter((value) => !to.includes(value)).sort(),
  });
  return {
    tools: delta(previous.tools, next.tools),
    panes: delta(previous.panes, next.panes),
    capabilities: delta(previous.capabilities, next.capabilities),
  };
}
