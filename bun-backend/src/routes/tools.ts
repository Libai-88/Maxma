/**
 * routes/tools.ts — 内置工具清单（api/routes/tools.py 的 Bun 直译，阶段二 2.5a）。
 *
 * TOOL-LIST-ACCURACY-001：清单与 Pi 会话默认注册的工具一致。MCP 工具由
 * 会话绑定后动态加入，不在这里伪造静态条目。
 */

import { Hono } from "hono";
import {
  GENERATED_CUSTOM_TOOLS,
  GENERATED_ENABLED_TOOLS,
  GENERATED_EXTRA_TOOLS,
} from "../../../bun-sidecar/src/kernel/capabilities.generated";
import { getPanel } from "./settings-panels";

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

/**
 * 引擎扩展点/自定义工具的展示元数据。名称清单来自 `capabilities.generated.ts`
 * （唯一源：`pi-contract.ts`），这里只补界面文案；没有文案的桌面专属工具
 * （browser/canvas 等）不会出现在 Web 能力页。
 */
const EXTRA_TOOL_METADATA: Record<string, PiToolMetadata & { source?: string }> = {
  submit_plan: { label: "Submit Plan", description: "提交实施计划供用户审批", category: "interactive", builtin: true, source: "custom" },
  tool_search: { label: "Tool Search", description: "搜索并按需加载未直接暴露的工具（MCP/deferred）", category: "system", builtin: true },
};

const CUSTOM_TOOL_METADATA: Record<string, PiToolMetadata & { source?: string }> = {
  remember_memory: { label: "Remember Memory", description: "记住一条长期记忆（用户明确要求时）", category: "memory", builtin: true, source: "custom" },
  search_memories: { label: "Search Memories", description: "检索长期记忆（人格/项目/会话三层）", category: "memory", builtin: true, source: "custom" },
  merge_memories: { label: "Merge Memories", description: "合并重复/冲突记忆并记录裁决理由", category: "memory", builtin: true, source: "custom" },
  meme_manage: { label: "Meme Manage", description: "收录或修改表情图库", category: "fun", builtin: true, source: "custom" },
  list_rules: { label: "List Rules", description: "查询质量规则", category: "system", builtin: true, source: "custom" },
  web_search: { label: "Web Search", description: "DuckDuckGo 网页搜索，返回来源 URL 与摘要", category: "web", builtin: true, source: "custom" },
  web_fetch: { label: "Web Fetch", description: "抓取公开网页正文，拒绝私网与元数据地址", category: "web", builtin: true, source: "custom" },
  read_office_file: { label: "Read Office File", description: "读取当前工作区内的 DOCX、XLSX、PPTX、PDF 和常见文本办公文件", category: "office", builtin: true, source: "custom" },
  write_office_file: { label: "Write Office File", description: "在当前工作区内生成 DOCX、XLSX、可编辑 PPTX、CSV 和常见文本办公文件", category: "office", builtin: true, source: "custom" },
  edit_office_file: { label: "Edit Office Selection", description: "按选区精确修改 DOCX/PPTX 文本或 XLSX 单个单元格，保留其余内容和版式", category: "office", builtin: true, source: "custom" },
  code_search: { label: "Code Search", description: "在已索引工作区做全文代码检索", category: "code", builtin: true, source: "custom" },
  code_symbols: { label: "Code Symbols", description: "列出文件符号或按名称检索符号", category: "code", builtin: true, source: "custom" },
  code_definition: { label: "Code Definition", description: "按符号名查找定义位置", category: "code", builtin: true, source: "custom" },
  code_references: { label: "Code References", description: "查找标识符引用（文本级）", category: "code", builtin: true, source: "custom" },
  code_diagnostics: { label: "Code Diagnostics", description: "TS/JS 语法级诊断", category: "code", builtin: true, source: "custom" },
  code_apply_patch: { label: "Apply Patch", description: "事务式多文件编辑，失败回滚；可 typecheck", category: "code", builtin: true, source: "custom" },
  doc_search: { label: "Document Search", description: "在已索引工作区检索 PDF/DOCX/XLSX/MD/TXT/HTML，返回页码/段落/工作表行", category: "doc", builtin: true, source: "custom" },
  doc_read: { label: "Document Read", description: "按页码/段落/工作表/行号读取文档索引中的原文块", category: "doc", builtin: true, source: "custom" },
};

function withName(name: string, meta: PiToolMetadata & { source?: string }): Record<string, unknown> {
  return { name, ...meta };
}

const PI_TOOLS = GENERATED_ENABLED_TOOLS
  .map((name) => (PI_TOOL_METADATA[name] ? withName(name, PI_TOOL_METADATA[name]!) : undefined))
  .filter((tool): tool is Record<string, unknown> => tool !== undefined);

const EXTRA_TOOLS = GENERATED_EXTRA_TOOLS
  .map((name) => (EXTRA_TOOL_METADATA[name] ? withName(name, EXTRA_TOOL_METADATA[name]!) : undefined))
  .filter((tool): tool is Record<string, unknown> => tool !== undefined);

const CUSTOM_TOOLS = GENERATED_CUSTOM_TOOLS
  .map((name) => (CUSTOM_TOOL_METADATA[name] ? withName(name, CUSTOM_TOOL_METADATA[name]!) : undefined))
  .filter((tool): tool is Record<string, unknown> => tool !== undefined);

/** 子 Agent 工具（pi SDK 进程内会话，见 bun-sidecar/src/kernel/subagent.ts）。
 *  它只在设置面板开启时装配进会话，所以清单也必须跟着面板走——
 *  静态表里常驻会让"工具可用"这句话在关闭时是假的。 */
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

/** 当前真实可用的工具清单：基础表 + 面板开启时的子 Agent 工具。 */
export function currentToolList(): Array<Record<string, unknown>> {
  let subagentEnabled = false;
  try {
    subagentEnabled = getPanel("sub_agents").enabled === true;
  } catch {
    /* 面板文件损坏时按关闭处理 */
  }
  return subagentEnabled ? [...BUILTIN_TOOLS, SUBAGENT_TOOL] : [...BUILTIN_TOOLS];
}

export function createToolsRoutes(): Hono {
  const app = new Hono();

  // 裸数组响应（非 {tools:[]} 包裹——前端类型 ToolInfo[]）
  app.get("/api/tools", (c) => c.json(currentToolList()));

  return app;
}
