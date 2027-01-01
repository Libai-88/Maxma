/**
 * kernel/tools.ts — Maxma 自定义工具 → pi 官方工具适配（阶段一 §6.2 任务 5）。
 *
 * 工具实现（src/tools/*）与引擎解耦：descriptor（plain JSON Schema + approval 倾向）
 * 在此适配为官方 `defineTool`：
 *   - parameters：`Type.Unsafe(descriptor.parameters)` —— 官方 TypeBox API，
 *     直接包装 plain JSON Schema，避免 schema 双写
 *   - approval → 官方 annotations：read → { readOnlyHint: true }；write → { readOnlyHint: false }
 *     （审批门据此判定；与 OMP 的 approval 字段语义一致）
 *   - execute 签名适配：官方 execute(toolCallId, params, signal, onUpdate, ctx) →
 *     Maxma execute(toolCallId, params)（本组工具不消费 signal/onUpdate/ctx）
 *
 * 名单按 §7.5 处置清单：4 个（remember_memory / search_memories / get_sticker /
 * list_rules）；list_automations 随 automation 下线决策不进 pi 引擎。
 */

import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import type { MaxmaToolDescriptor } from "../tools/descriptor";
import { projectToolResult } from "../tools/result-projection";
import { listRulesTool } from "../tools/rules";
import { isStickerAiEnabled, memeListTool, memeManageTool, sendMemeTool } from "../tools/stickers";
import { searchMemoriesTool } from "../tools/memory";
import { mergeMemoriesTool } from "../tools/merge-memory";
import { browserActTool, browserNavigateTool, browserReadTool, isBrowserAgentAvailable } from "../tools/browser";
import { buildDesktopToolDescriptors, isDesktopAgentAvailable } from "../tools/desktop";
import { registerRememberMemoryTool } from "../tools/remember-memory";
import { editOfficeFileTool, readOfficeFileTool, writeOfficeFileTool } from "../tools/office";
import { canvasApplyTool, canvasExportTool, canvasReadTool, type CanvasToolContext } from "../tools/canvas";
import { createDeckCompositionTools, deckApplyTool, deckCreateTool, deckExportTool, deckImportTool, deckReadTool, deckTemplatesTool } from "../tools/deck";
import { deckAssetsTool } from "../tools/deck-assets";
import { materialAddTool, materialGetTool, materialListTool } from "../tools/material";
import { materialResearchTool } from "../tools/material-research";
import { askUserTool } from "../tools/ask-user";
import { coworkUpdateStepsTool } from "../tools/cowork";
import { codeDefinitionTool, codeDiagnosticsTool, codeReferencesTool, codeSearchTool, codeSymbolsTool } from "../tools/code";
import { docReadTool, docSearchTool } from "../tools/doc";
import { materialEvidenceTool } from "../tools/material-evidence";
import { applyPatchTool } from "../tools/patch";
import { codexApplyPatchTool } from "../tools/apply-patch";
import { execCommandTool, writeStdinTool, getSessionTerminalManager } from "../tools/terminal";
import { webFetchTool, webSearchTool } from "../tools/web";
import { DEFERRED_TOOL_NAMES } from "./capability-registry";
import { classifyToolFailure, failureResult, normalizeToolFailureResult } from "../tools/tool-failure";
import type { MaxmaToolResult } from "../tools/descriptor";
import { capabilityGetTool, capabilityListTool } from "../tools/capability-tools";
import { objectSearchTool, runStatusTool } from "../tools/object-search";
import { activePluginToolRegistrations, isToolDisabledByPlugin } from "../plugins/plugin-registry";
import { TURN_SCOPED_TOOLS } from "./conversation-extras";

/** OMP approval 字段 → 官方 ToolAnnotations（审批门 needsApprovalForMode 消费）。 */
function annotationsFor(approval: MaxmaToolDescriptor["approval"]): ToolDefinition["annotations"] {
  return approval === "read" ? { readOnlyHint: true } : { readOnlyHint: false };
}

/**
 * 场景化成组工具：默认不声明给模型，由 `tool_search` 按需加载并在会话内保持激活。
 * 这些工具只在对应场景（演示、画布、Office、文档、代码索引、表情库管理、浏览器）用到，
 * 常驻声明等于每回合都为用不到的能力付费；约束与用法放在随包技能里，触发提示里引导先搜工具。
 */
export const MAXMA_DEFERRED_TOOLS: ReadonlySet<string> = new Set(DEFERRED_TOOL_NAMES);

/** 单个 descriptor → 官方 ToolDefinition（TypeBox parameters + annotations + 签名适配）。 */
export function adaptDescriptorToPi(
  descriptor: MaxmaToolDescriptor,
  exposure?: ToolDefinition["exposure"],
): ToolDefinition {
  return defineTool({
    name: descriptor.name,
    label: descriptor.label,
    description: descriptor.description,
    parameters: Type.Unsafe(descriptor.parameters) as ToolDefinition["parameters"],
    annotations: annotationsFor(descriptor.approval),
    ...(TURN_SCOPED_TOOLS.has(descriptor.name) ? { defaultActive: false } : {}),
    ...(exposure ? { exposure } : {}),
    async execute(toolCallId, params, signal) {
      // 插件禁用后，已存在的会话无需重建也会在此出口被拦截，统一走结果投影。
      if (isToolDisabledByPlugin(descriptor.name)) {
        const blocked = failureResult(
          "unavailable",
          "PLUGIN_DISABLED",
          `工具 ${descriptor.name} 所属的能力插件已禁用，当前调用已被拦截。`,
          { hint: "改用仍启用的替代能力，或告知用户在运行诊断的能力插件面板重新启用该插件后再试。" },
        );
        const details = { ...(blocked.details as Record<string, unknown>), runId: toolCallId };
        return { details: undefined, ...projectToolResult(normalizeToolFailureResult({ ...blocked, details }), descriptor.resultBudget) };
      }
      // Maxma 执行体不消费 signal/onUpdate/ctx（纯读写本地文件）。
      // 抛出的业务异常与 {ok:false} 返回值统一走失败归一化，保证模型总能读到 failureKind/hint，
      // 且后端 agent_runs 以 ok:false 的 tool_end 落为 failed 而非无 failureKind 的裸异常。
      let result: MaxmaToolResult;
      try {
        result = await descriptor.execute(toolCallId, params as Record<string, unknown>, signal ?? undefined);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const rawCode = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
        const code = rawCode.trim() || "TOOL_EXECUTION_ERROR";
        const info = classifyToolFailure({ code, message });
        result = failureResult(info.failureKind, code, message);
      }
      const details = result.details && typeof result.details === "object" && !Array.isArray(result.details)
        ? { ...(result.details as Record<string, unknown>), runId: (result.details as Record<string, unknown>).runId ?? toolCallId }
        : { runId: toolCallId };
      const resultWithRun = { ...result, details };
      // 引擎的 AgentToolResult 要求 `details` **必填**，而 descriptor 的 MaxmaToolResult
      // 里它是可选。这个差异在适配层补齐——不改 descriptor（它对引擎无知是刻意的）。
      // 顺序有意：先给默认值再展开，descriptor 真给了 details 时以它为准。
      //
      // 结果投影也在这里做：所有自定义工具共享同一个出口，新增工具不会漏。
      return { details: undefined, ...projectToolResult(normalizeToolFailureResult(resultWithRun), descriptor.resultBudget) };
    },
  }) as ToolDefinition;
}

/**
 * pi 引擎的 Maxma 自定义工具集（不含已下线的 list_automations）。
 * remember_memory 的实现在 tools/remember-memory.ts。
 */
export function buildPiCustomTools(
  cwd?: string,
  /** 可选的子 Agent 工具（由 bridge 用已解析的 ModelRuntime 构造，见 kernel/subagent.ts）。 */
  extra: ToolDefinition[] = [],
  /** 画布工具需要真实会话与事件出口；缺省时不注册，避免静态/测试环境误发命令。 */
  canvas?: CanvasToolContext,
  /** Cowork 的写根与步骤事件出口；只有隔离会话需要。 */
  options?: {
    writeRoots?: string[];
    cowork?: { sessionId: string; sendEvent: CanvasToolContext["sendEvent"] };
  },
): ToolDefinition[] {
  const desktopAvailable = isDesktopAgentAvailable();
  const descriptors: MaxmaToolDescriptor[] = [
    registerRememberMemoryTool(canvas),
    searchMemoriesTool(),
    mergeMemoriesTool(canvas),
    // 桌面端不在跑就不注册：这三个工具的描述约 5KB，注册了也只会返回
    // desktop_required，等于每回合白烧一段上下文。Web 端因此完全看不到它们。
    ...(isBrowserAgentAvailable()
      ? [browserNavigateTool(), browserReadTool({ cwd, sessionId: canvas?.sessionId, pathPolicy: canvas?.pathPolicy }), browserActTool()]
      : []),
    ...(desktopAvailable ? buildDesktopToolDescriptors({ sessionId: canvas?.sessionId, getPermissionMode: canvas?.getPermissionMode }) : []),
    // Codex 编码对标扩展：deferred 按需加载（不进默认活动工具列表），桌面会话注册且受独立开关控制；
    // 未连接桌面桥（如 token 预算探针纯临时数据目录）时不注册，避免顶破既有 deferred 预算棘轮。
    ...(desktopAvailable && process.env.MAXMA_TERMINAL_PTY !== "off"
      ? [execCommandTool(getSessionTerminalManager(canvas?.sessionId || "__default__", cwd), cwd), writeStdinTool(getSessionTerminalManager(canvas?.sessionId || "__default__", cwd))]
      : []),
    ...(desktopAvailable && cwd && process.env.MAXMA_APPLY_PATCH !== "off" && process.env.MAXMA_PATCH_PARSER !== "legacy" ? [codexApplyPatchTool(cwd)] : []),
    webSearchTool(canvas ? { sessionId: canvas.sessionId } : undefined),
    webFetchTool(canvas ? { sessionId: canvas.sessionId } : undefined),
    ...(canvas ? [askUserTool(canvas)] : []),
    // 发表情按轮激活，已有会话也能实时响应 AI 开关。
    sendMemeTool(),
    ...(isStickerAiEnabled() ? [memeListTool(), memeManageTool()] : []),
    listRulesTool(),
    codeSearchTool(),
    codeDefinitionTool(),
    codeReferencesTool(),
    ...(cwd ? [codeSymbolsTool(cwd), codeDiagnosticsTool(cwd), applyPatchTool(cwd)] : []),
    ...(cwd ? [docSearchTool(cwd), docReadTool(cwd)] : []),
    ...(canvas && cwd ? [materialEvidenceTool(canvas.sessionId, cwd, canvas.pathPolicy)] : []),
    ...(cwd ? [readOfficeFileTool(cwd, options?.writeRoots), writeOfficeFileTool(cwd, options?.writeRoots), editOfficeFileTool(cwd, options?.writeRoots)] : []),
    ...(options?.cowork ? [coworkUpdateStepsTool(options.cowork)] : []),
    ...(canvas ? [
      canvasReadTool(canvas),
      canvasApplyTool(canvas),
      canvasExportTool(canvas),
      deckCreateTool(canvas),
      ...createDeckCompositionTools(canvas),
      deckTemplatesTool(),
      deckReadTool(canvas),
      deckApplyTool(canvas),
      deckExportTool(canvas),
      deckImportTool(canvas),
      deckAssetsTool(canvas),
      materialAddTool(canvas),
      materialListTool(canvas),
      materialGetTool(canvas),
      materialResearchTool(canvas),
      capabilityListTool(canvas),
      capabilityGetTool(canvas),
      objectSearchTool(canvas),
      runStatusTool(canvas),
    ] : []),
  ];
  const builtin = descriptors.filter((descriptor) => !isToolDisabledByPlugin(descriptor.name));
  const names = new Set(builtin.map((descriptor) => descriptor.name));
  const pluginTools = activePluginToolRegistrations().filter((item) => !names.has(item.descriptor.name));
  return [
    ...builtin.map((descriptor) =>
      adaptDescriptorToPi(
        descriptor,
        MAXMA_DEFERRED_TOOLS.has(descriptor.name) ? "deferred" : undefined,
      )
    ),
    ...pluginTools.map((item) => adaptDescriptorToPi(item.descriptor, item.deferred ? "deferred" : undefined)),
    ...extra,
  ];
}

/**
 * 会话级工具集装配：把子 Agent、Cowork 写根与步骤工具按 create_session 参数接好。
 * bridge 只保留一次调用，避免会话装配细节继续膨胀主流程。
 */
export function buildSessionCustomTools(
  cwd: string | undefined,
  subagentTool: ToolDefinition | undefined,
  session: CanvasToolContext,
  params: Record<string, unknown>,
  writeRoots?: string[],
): ToolDefinition[] {
  return buildPiCustomTools(cwd, subagentTool ? [subagentTool] : [], session, {
    ...(writeRoots !== undefined ? { writeRoots } : {}),
    ...(params.cowork === true ? { cowork: session } : {}),
  });
}
