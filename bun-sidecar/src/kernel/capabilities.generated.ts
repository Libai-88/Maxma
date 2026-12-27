/**
 * kernel/capabilities.generated.ts — 由 scripts/gen-capabilities.ts 生成，请勿手改。
 *
 * 数据源：
 *   bun-sidecar/src/kernel/capability-registry.ts （统一面板与 deferred 注册表）
 *   bun-sidecar/src/kernel/pi-contract.ts         （工具契约数组）
 *
 * 改源后运行 `node scripts/gen-capabilities.ts`；--check 与 capabilities.test.ts 校验漂移。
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
  { id: "tasks", label: "任务与决策", group: "conversation", summary: "目标、创作阶段与决定" },
  { id: "canvas", label: "画布", group: "design", summary: "设计画板：编辑与导出" },
  { id: "deck", label: "演示", group: "design", summary: "制作演示文稿并导出 PPTX" },
  { id: "materials", label: "资料", group: "workspace", summary: "查找、预览和投递资料，核验结论及原文出处" },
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

/** Maxma 自定义工具。 */
export const GENERATED_CUSTOM_TOOLS: readonly string[] = [
  "remember_memory",
  "search_memories",
  "merge_memories",
  "browser_navigate",
  "browser_read",
  "browser_act",
  "desktop_observe",
  "desktop_act",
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
  "deck_compose",
  "deck_compose_finish",
  "deck_read",
  "deck_apply",
  "deck_export",
  "deck_import",
  "deck_templates",
  "material_add",
  "material_list",
  "material_get",
  "material_research",
  "material_evidence",
  "code_search",
  "code_symbols",
  "code_definition",
  "code_references",
  "code_diagnostics",
  "code_apply_patch",
  "exec_command",
  "write_stdin",
  "apply_patch",
  "doc_search",
  "doc_read",
  "ask_user",
  "deck_assets",
  "capability_list",
  "capability_get",
  "object_search",
  "run_status",
] as const;

/** 按需加载（deferred）的自定义工具。 */
export const GENERATED_DEFERRED_TOOLS: readonly string[] = [
  "ask_user",
  "meme_list",
  "meme_manage",
  "code_definition",
  "code_references",
  "code_symbols",
  "code_diagnostics",
  "exec_command",
  "write_stdin",
  "apply_patch",
  "doc_search",
  "doc_read",
  "read_office_file",
  "write_office_file",
  "edit_office_file",
  "canvas_read",
  "canvas_apply",
  "canvas_export",
  "deck_compose",
  "deck_compose_finish",
  "deck_create",
  "deck_templates",
  "deck_read",
  "deck_apply",
  "deck_export",
  "deck_import",
  "deck_assets",
  "material_add",
  "material_list",
  "material_get",
  "material_evidence",
  "material_research",
  "browser_navigate",
  "browser_read",
  "browser_act",
  "desktop_observe",
  "desktop_act",
  "capability_list",
  "capability_get",
  "object_search",
  "run_status",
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
