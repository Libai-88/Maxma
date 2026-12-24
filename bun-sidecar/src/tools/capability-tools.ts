import type { MaxmaToolDescriptor, MaxmaToolResult } from "./descriptor";
import {
  CUSTOM_TOOL_SPEC_BY_NAME,
  CUSTOM_TOOL_SPECS,
  capabilityRegistryMode,
  evaluateCapabilities,
  findResolvedCapability,
  type ResolvedCapability,
  type CapabilityRuntimeEnv,
} from "../kernel/capability-registry";
import { isBrowserAgentAvailable } from "./browser";
import { isDesktopAgentAvailable } from "./desktop";
import { bundledSkillFile } from "../kernel/skills";
import { failureResult } from "./tool-failure";

export interface CapabilityToolContext {
  sessionId?: string;
  getPermissionMode?: () => string;
}

function runtimeEnv(ctx: CapabilityToolContext): CapabilityRuntimeEnv {
  const browserAvailable = isBrowserAgentAvailable();
  return {
    browserAvailable,
    desktopAvailable: browserAvailable,
    desktopControlAvailable: isDesktopAgentAvailable(),
    permissionMode: ctx.getPermissionMode?.() ?? "ask",
  };
}

function text(payload: unknown, details?: unknown): MaxmaToolResult {
  return { content: [{ type: "text", text: JSON.stringify(payload) }], ...(details ? { details } : {}) };
}

function legacyCatalog(): MaxmaToolResult {
  return text({ ok: true, registryMode: "off", source: "legacy-tool-catalog",
    tools: CUSTOM_TOOL_SPECS.map(({ name, label, deferred }) => ({ name, label, deferred })),
    hint: "能力注册表已关闭，返回旧版工具目录" });
}

function shadowCoverage(rows: ResolvedCapability[]) {
  const names = new Set(rows.flatMap((row) => row.descriptor.tools));
  return { shadow: { comparedTools: CUSTOM_TOOL_SPECS.length, matchesLegacySpec: CUSTOM_TOOL_SPECS.every(({ name }) => names.has(name)) } };
}

export function capabilityListTool(context: CapabilityToolContext = {}): MaxmaToolDescriptor {
  return {
    name: "capability_list",
    label: "查询能力列表",
    description: "查询当前会话可用能力、面板和工具的可用性、权限与审批要求。",
    parameters: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["global", "session", "object"] },
        query: { type: "string" },
      },
      additionalProperties: false,
    },
    approval: "read",
    resultBudget: { maxChars: 6_000, minArrayItems: 3 },
    async execute(_toolCallId, rawParams): Promise<MaxmaToolResult> {
      const mode = capabilityRegistryMode();
      if (mode === "off") return legacyCatalog();
      const params = rawParams && typeof rawParams === "object" ? rawParams : {};
      const env = runtimeEnv(context);
      const scope = typeof params.scope === "string" ? params.scope : "";
      const query = typeof params.query === "string" ? params.query.trim().toLowerCase() : "";
      const tokens = query.split(/\s+/).filter(Boolean);
      const catalog = evaluateCapabilities(env);
      const rows = catalog.filter((item) => {
        if (scope && item.descriptor.scope !== scope) return false;
        if (!query) return true;
        const hay = [item.descriptor.id, item.descriptor.title, item.descriptor.description,
          item.descriptor.tools.join(" "), item.descriptor.objectTypes.join(" "), item.descriptor.permissions.join(" ")].join(" ").toLowerCase();
        return tokens.every((token) => hay.includes(token));
      });
      const capabilities = rows.slice(0, 30).map((item) => ({
        id: item.descriptor.id,
        title: item.descriptor.title,
        scope: item.descriptor.scope,
        availability: item.descriptor.availability,
        ...(item.reason ? { availabilityReason: item.reason } : {}),
        permissions: item.descriptor.permissions,
        tools: item.descriptor.tools,
        requiresApproval: item.requiresApproval,
        ...(item.descriptor.docsRef ? { docsRef: item.descriptor.docsRef } : {}),
      }));
      return text({
        ok: true,
        sessionId: context.sessionId ?? null,
        permissionMode: env.permissionMode,
        count: capabilities.length,
        capabilities,
        ...(mode === "shadow" ? shadowCoverage(catalog) : {}),
        note: "deferred 工具先用 tool_search 按工具名加载再调用；requires_desktop 表示当前环境不可用，不要盲目调用。",
      }, { ok: true, count: capabilities.length });
    },
  };
}

export function capabilityGetTool(context: CapabilityToolContext = {}): MaxmaToolDescriptor {
  return {
    name: "capability_get",
    label: "查询能力详情",
    description: "按能力 id 或工具名查询能力详情、工具可用性、审批要求与技能文档路径。",
    parameters: {
      type: "object",
      properties: { capabilityId: { type: "string" } },
      required: ["capabilityId"],
      additionalProperties: false,
    },
    approval: "read",
    resultBudget: { maxChars: 6_000, minArrayItems: 2 },
    async execute(_toolCallId, rawParams): Promise<MaxmaToolResult> {
      const mode = capabilityRegistryMode();
      if (mode === "off") {
        const legacyId = typeof rawParams?.capabilityId === "string" ? rawParams.capabilityId.trim() : "";
        const legacySpec = legacyId ? CUSTOM_TOOL_SPEC_BY_NAME.get(legacyId) : undefined;
        if (!legacySpec) return legacyCatalog();
        return text({ ok: true, registryMode: "off", source: "legacy-tool-catalog", ...legacySpec });
      }
      const params = rawParams && typeof rawParams === "object" ? rawParams as Record<string, unknown> : {};
      const id = typeof params.capabilityId === "string" ? params.capabilityId.trim() : "";
      if (!id) return failureResult("invalid_input", "INVALID_INPUT", "capabilityId 不能为空。");
      const env = runtimeEnv(context);
      const resolved = findResolvedCapability(id, env);
      if (!resolved) {
        return failureResult("invalid_input", "CAPABILITY_NOT_FOUND", `未找到能力或工具：${id}`, {
          hint: "先用 capability_list 查询有效的能力 id 或工具名。",
        });
      }
      const docsSkill = resolved.docsSkill ?? (resolved.descriptor.docsRef?.startsWith("skill:") ? resolved.descriptor.docsRef.slice(6) : undefined);
      const docsPath = docsSkill ? bundledSkillFile(docsSkill) : null;
      const toolSpec = CUSTOM_TOOL_SPEC_BY_NAME.get(id);
      const requestedTool = toolSpec ? resolved.toolStates.find((t) => t.name === toolSpec.name) ?? null : undefined;
      return text({
        ok: true,
        ...resolved.descriptor,
        availabilityReason: resolved.reason ?? null,
        requiresApproval: resolved.requiresApproval,
        permissionMode: resolved.permissionMode,
        ...(resolved.approvalNote ? { approvalNote: resolved.approvalNote } : {}),
        ...(docsPath ? { docsPath } : {}),
        ...(resolved.uiPanel ? { uiPanel: resolved.uiPanel } : {}),
        toolStates: resolved.toolStates,
        ...(requestedTool ? { requestedTool } : {}),
        ...(mode === "shadow" ? shadowCoverage(evaluateCapabilities(env)) : {}),
        protocolHint: "先读材料与能力状态，缺口才联网；修改后核对 revision 和成功回执再报告完成。失败时按 failureKind 处理。",
      }, { ok: true, capabilityId: resolved.descriptor.id });
    },
  };
}
