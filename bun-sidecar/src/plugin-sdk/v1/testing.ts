/**
 * 插件测试夹具（`testPlugin`）。
 *
 * 用生产同一套暂存/校验注册器（`plugin-staging.ts`）跑插件的 `register*` 钩子，
 * 捕获它登记的能力、工具、面板、对象、文档与路由，并允许直接执行某个工具断回执。
 * 声明校验与生产一致：未在清单声明、描述符非法或重复工具名都会当场抛错。
 */

import type {
  CapabilityRegistration,
  DocRegistration,
  MaxmaPlugin,
  MaxmaPluginManifest,
  ObjectTypeRegistration,
  PaneRegistration,
  RegisteredTool,
  RouteRegistration,
} from "../../plugins/plugin-contract";
import { validatePluginManifest } from "../../plugins/plugin-contract";
import { createContributionStaging, runPluginRegistrationHooks } from "../../plugins/plugin-staging";
import type { MaxmaToolResult } from "../../tools/descriptor";
import { createPluginContextV1, type PluginContextV1, type PluginContextV1Options } from "./runtime";

export interface TestPluginOptions {
  /** 复用调用方自建上下文（不传则按插件 id 新建一个）。 */
  context?: PluginContextV1;
  logger?: PluginContextV1Options["logger"];
  fetchImpl?: typeof fetch;
  resolver?: PluginContextV1Options["resolver"];
}

export interface TestedPlugin {
  plugin: MaxmaPlugin;
  manifest: MaxmaPluginManifest;
  capabilities: CapabilityRegistration[];
  tools: RegisteredTool[];
  panes: PaneRegistration[];
  objects: ObjectTypeRegistration[];
  docs: DocRegistration[];
  routes: RouteRegistration[];
  context: PluginContextV1;
  /** 执行已注册工具；工具未注册时抛错（不静默返回空结果）。 */
  executeTool(name: string, params?: Record<string, unknown>, toolCallId?: string): Promise<MaxmaToolResult>;
}

/**
 * 在隔离的注册器里装载一个插件并返回其贡献与执行句柄。
 * 不触碰宿主默认注册表与 `plugin_kv`/`plugin_secrets` 之外的任何持久化状态。
 */
export async function testPlugin(plugin: MaxmaPlugin, options: TestPluginOptions = {}): Promise<TestedPlugin> {
  if (!plugin || typeof plugin !== "object") throw new Error("testPlugin 需要一个 MaxmaPlugin 对象");
  const manifest = validatePluginManifest(plugin.manifest);
  const { staging, registries } = createContributionStaging(manifest, { source: "trusted" });
  runPluginRegistrationHooks(plugin, registries);

  const context = options.context ?? createPluginContextV1(manifest.id, {
    ...(options.logger ? { logger: options.logger } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.resolver ? { resolver: options.resolver } : {}),
  });

  const tools = [...staging.tools];
  return {
    plugin,
    manifest,
    capabilities: [...staging.capabilities],
    tools,
    panes: [...staging.panes],
    objects: [...staging.objects],
    docs: [...staging.docs],
    routes: [...staging.routes],
    context,
    async executeTool(name: string, params: Record<string, unknown> = {}, toolCallId = "test-tool-call"): Promise<MaxmaToolResult> {
      const entry = tools.find((item) => item.descriptor.name === name);
      if (!entry) {
        const known = tools.map((item) => item.descriptor.name).join("、") || "(无工具)";
        throw new Error(`插件 ${manifest.id} 未注册工具 ${name}；已注册：${known}`);
      }
      return entry.descriptor.execute(toolCallId, params);
    },
  };
}
