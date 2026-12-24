/**
 * routes/tools.ts — 工具展示清单（来源：pi-contract 生成的内置/扩展名 + capability-registry 自定义工具目录）。
 *
 * CUSTOM_TOOL_SPECS 是唯一自定义工具源，避免过去只写了部分文案的 CUSTOM_TOOL_METADATA
 * 把 canvas/deck/browser/ask_user 等真实注册工具从 /api/tools 与能力页里静默漏掉。
 */

import { Hono } from "hono";
import {
  GENERATED_ENABLED_TOOLS,
  GENERATED_EXTRA_TOOLS,
} from "../../../bun-sidecar/src/kernel/capabilities.generated";
import { CUSTOM_TOOL_SPECS } from "../../../bun-sidecar/src/kernel/capability-registry";
import { getPanel } from "./settings-panels";
import { activePluginToolRegistrations, isToolDisabledByPlugin } from "../../../bun-sidecar/src/plugins/plugin-registry";

type PiToolMetadata = { label: string; description: string; category: string; builtin: true };

const PI_TOOL_METADATA: Record<string, PiToolMetadata> = {
  read: { label: "Read", description: "读取文件内容", category: "file", builtin: true },
  write: { label: "Write", description: "写入文件", category: "file", builtin: true },
  edit: { label: "Edit", description: "编辑文件内容", category: "file", builtin: true },
  bash: { label: "Bash", description: "执行 shell 命令", category: "code", builtin: true },
  grep: { label: "Grep", description: "文本搜索", category: "file", builtin: true },
  find: { label: "Find", description: "查找文件", category: "file", builtin: true },
  ls: { label: "Ls", description: "列出目录内容", category: "file", builtin: true },
};

const EXTRA_TOOL_METADATA: Record<string, PiToolMetadata & { source?: string }> = {
  submit_plan: { label: "Submit Plan", description: "提交实施计划供用户审批", category: "interactive", builtin: true, source: "custom" },
  tool_search: { label: "Tool Search", description: "搜索并按需加载未直接暴露的工具（MCP/deferred）", category: "system", builtin: true },
};

const PI_TOOLS: Array<Record<string, unknown>> = GENERATED_ENABLED_TOOLS.flatMap((name) => {
  const meta = PI_TOOL_METADATA[name];
  return meta ? [{ name, ...meta }] : [];
});

const EXTRA_TOOLS: Array<Record<string, unknown>> = GENERATED_EXTRA_TOOLS.flatMap((name) => {
  const meta = EXTRA_TOOL_METADATA[name];
  return meta ? [{ name, ...meta }] : [];
});

const CUSTOM_TOOLS: Array<Record<string, unknown>> = CUSTOM_TOOL_SPECS.map((spec) => ({
  name: spec.name,
  label: spec.label,
  description: spec.summary,
  category: spec.category,
  builtin: true,
  source: "custom",
  deferred: spec.deferred,
  permissions: spec.permissions,
  ...(spec.requiresDesktop ? { requiresDesktop: true } : {}),
}));

/** 子 Agent 工具只在设置面板开启时装配进会话，清单跟随面板开关。 */
const SUBAGENT_TOOL: Record<string, unknown> = {
  name: "subagent",
  label: "Subagent",
  description: "把彼此独立的子任务交给子 Agent 并行执行（独立上下文；默认只读，writable=true 时在隔离 git worktree 中写入并回传 patch）",
  category: "agent",
  builtin: true,
  source: "custom",
};

export const BUILTIN_TOOLS: Array<Record<string, unknown>> = [
  ...PI_TOOLS,
  ...EXTRA_TOOLS,
  ...CUSTOM_TOOLS,
];

/** 当前真实可用的工具清单：基础表 + 面板开启时的子 Agent 工具 + 已启用外部插件工具。 */
export function currentToolList(): Array<Record<string, unknown>> {
  let subagentEnabled = false;
  try {
    subagentEnabled = getPanel("sub_agents").enabled === true;
  } catch {
    /* 面板文件损坏时按关闭处理 */
  }
  const base = (subagentEnabled ? [...BUILTIN_TOOLS, SUBAGENT_TOOL] : [...BUILTIN_TOOLS])
    .filter((tool) => !isToolDisabledByPlugin(String(tool.name ?? "")));
  const existing = new Set(base.map((tool) => String(tool.name)));
  const pluginTools = activePluginToolRegistrations()
    .filter((item) => !existing.has(item.descriptor.name))
    .map((item) => ({
      name: item.descriptor.name,
      label: item.descriptor.label,
      description: item.descriptor.description,
      category: "plugin",
      builtin: false,
      source: "plugin",
      deferred: item.deferred,
      permissions: [],
    }));
  return [...base, ...pluginTools];
}

export function createToolsRoutes(): Hono {
  const app = new Hono();
  // 裸数组响应（非 {tools:[]} 包裹——前端类型 ToolInfo[]）
  app.get("/api/tools", (c) => c.json(currentToolList()));
  return app;
}
