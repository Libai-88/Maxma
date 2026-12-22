/**
 * kernel/capabilities.generated.ts — 由 scripts/gen-capabilities.ts 生成，请勿手改。
 *
 * 数据源：
 *   web/src/components/workbench/panes.ts        （工作台面板）
 *   bun-sidecar/src/kernel/pi-contract.ts        （工具常量）
 *
 * 改这两个源后运行 `node scripts/gen-capabilities.ts`。
 * bun-sidecar/tests/capabilities.test.ts 会校验本文件与源一致，漂移即红。
 */

export interface GeneratedPane {
  id: string;
  label: string;
  group: string;
  summary: string;
}

/** 工作台面板（右侧可打开的能力面板）。 */
export const GENERATED_PANES: readonly GeneratedPane[] = [
  { id: "reasoning", label: "推理", group: "conversation", summary: "思考与推理" },
  { id: "tasks", label: "任务与决策", group: "conversation", summary: "目标、进度与决定" },
  { id: "canvas", label: "画布", group: "design", summary: "设计画板：编辑与导出" },
  { id: "deck", label: "演示", group: "design", summary: "制作演示文稿并导出 PPTX" },
  { id: "assets", label: "素材", group: "workspace", summary: "收集素材，发送到对话、画布或演示" },
  { id: "files", label: "文件", group: "workspace", summary: "浏览编辑工作区文件" },
  { id: "changes", label: "变更", group: "workspace", summary: "审阅 diff 并提交" },
  { id: "commands", label: "命令", group: "workspace", summary: "执行命令与输出" },
  { id: "browser", label: "浏览器", group: "browse", summary: "隔离打开网页，交给 Agent" },
] as const;

/** 默认启用的引擎内置工具。 */
export const GENERATED_ENABLED_TOOLS: readonly string[] = [
  "read",
  "bash",
  "edit",
  "write",
  "grep",
  "find",
  "ls",
] as const;

/** Maxma 自定义工具（按需注册）。 */
export const GENERATED_CUSTOM_TOOLS: readonly string[] = [
  "remember_memory",
  "search_memories",
  "merge_memories",
  "browser_navigate",
  "browser_read",
  "browser_act",
  "web_search",
  "web_fetch",
  "send_meme",
  "meme_list",
  "meme_manage",
  "list_rules",
  "read_office_file",
  "write_office_file",
  "edit_office_file",
  "canvas_read",
  "canvas_apply",
  "canvas_export",
  "deck_create",
  "deck_read",
  "deck_apply",
  "deck_export",
  "deck_import",
  "deck_templates",
  "code_search",
  "code_symbols",
  "code_definition",
  "code_references",
  "code_diagnostics",
  "code_apply_patch",
  "doc_search",
  "doc_read",
] as const;

/** 条件装配的工具（面板/开关开启时才出现）。 */
export const GENERATED_CONDITIONAL_TOOLS: readonly string[] = [
  "subagent",
] as const;

/** 引擎内建的工具型扩展点。 */
export const GENERATED_EXTRA_TOOLS: readonly string[] = [
  "submit_plan",
  "tool_search",
] as const;

/** 引擎提供但默认不启用的内置工具（如 powershell）。 */
export const GENERATED_DISABLED_BUILTINS: readonly string[] = [
  "powershell",
] as const;
