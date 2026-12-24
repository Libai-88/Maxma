/**
 * 将能力插件的启停与插件扩展能力合并进统一 CapabilityRegistry 结果。
 * 只依赖注册表公开视图，不修改基础注册表常量。
 */

import {
  CUSTOM_TOOL_SPEC_BY_NAME,
  type CapabilityPermission,
  type CapabilityRuntimeEnv,
  type CapabilityScope,
  type ResolvedCapability,
  type ResolvedToolCapability,
} from "../kernel/capability-registry";
import type { CapabilityRegistration } from "./plugin-contract";
import { isPluginRegistryEnabled, type PluginRegistry } from "./plugin-registry";

const CAP_PERMISSIONS = new Set(["read", "write", "network", "browser", "filesystem", "execute"]);
const COWORK_STEP_TOOL = "cowork_update_steps";

export function buildPluginCapabilityOverlay(
  registry: PluginRegistry,
  capRegs: CapabilityRegistration[],
  base: ResolvedCapability[],
  env: CapabilityRuntimeEnv,
): ResolvedCapability[] {
  if (!isPluginRegistryEnabled()) return base;
  const disabled = registry.getDisabledSets();
  const disabledTools = new Set(disabled.tools);
  const disabledCaps = new Set(disabled.capabilities);
  const disabledPanes = new Set(disabled.panes);
  const mode = env.permissionMode ?? "ask";

  const patchTool = (state: ResolvedToolCapability): ResolvedToolCapability => {
    if (!disabledTools.has(state.name)) return state;
    return {
      ...state,
      registered: false,
      availability: "disabled",
      reason: "所属能力插件已禁用；重新启用插件后自动恢复。",
    };
  };

  const out: ResolvedCapability[] = base.map((item) => {
    const capDisabled = disabledCaps.has(item.descriptor.id);
    const toolStates = item.toolStates.map(patchTool);
    const allToolsDisabled = item.descriptor.tools.length > 0 && item.descriptor.tools.every((name) => disabledTools.has(name));
    const unavailable = capDisabled || allToolsDisabled;
    const panelDisabled = item.uiPanel ? disabledPanes.has(item.uiPanel.id) : false;
    const reason = unavailable
      ? "所属能力插件已禁用；已有对象与文档内容保留，可在诊断抽屉中重新启用。"
      : item.reason;
    return {
      ...item,
      descriptor: { ...item.descriptor, availability: unavailable ? "disabled" : item.descriptor.availability },
      ...(reason ? { reason } : {}),
      toolStates,
      ...(item.uiPanel ? {
        uiPanel: {
          ...item.uiPanel,
          panelAvailability: panelDisabled ? ("disabled" as const) : item.uiPanel.panelAvailability,
        },
      } : {}),
    };
  });

  const presentIds = new Set(out.map((item) => item.descriptor.id));
  for (const record of registry.list()) {
    if (record.status !== "loaded" && record.status !== "disabled") continue;
    const recordInactive = !record.active || !record.enabled;
    const capIds = record.manifest.capabilities;
    for (const capId of capIds) {
      if (presentIds.has(capId)) continue;
      presentIds.add(capId);
      const capReg = capRegs.find((item) => item.id === capId && record.manifest.capabilities.includes(item.id))
        ?? capRegs.find((item) => item.id === capId);
      const tools = capReg?.tools ?? (capIds.length === 1 ? (record.manifest.tools ?? []) : []);
      const permissions = (capReg?.permissions ?? (record.manifest.permissions ?? []).filter((p): p is CapabilityPermission => CAP_PERMISSIONS.has(p)));
      const objectTypes = capReg?.objectTypes ?? record.manifest.objectTypes ?? [];
      const docsSkill = capReg?.docsSkill ?? record.registered.docs.find((doc) => doc.skill)?.skill;
      const toolStates: ResolvedToolCapability[] = tools.map((name) => {
        const spec = CUSTOM_TOOL_SPEC_BY_NAME.get(name);
        const isRegisteredByPlugin = record.registered.tools.includes(name);
        const deferred = spec ? spec.deferred : isRegisteredByPlugin ? record.registered.deferredTools.includes(name) : name !== COWORK_STEP_TOOL;
        const approval: "read" | "write" = spec?.approval ?? (name === COWORK_STEP_TOOL ? "write" : "read");
        const isDisabled = disabledTools.has(name);
        const requiresDesktop = Boolean(spec?.requiresDesktop);
        const availability = isDisabled ? "disabled" : (requiresDesktop && !env.browserAvailable ? "requires_desktop" : "available");
        return {
          name,
          label: spec?.label ?? name,
          exposure: deferred ? "deferred" : "direct",
          registered: !isDisabled,
          availability,
          approval,
          requiresApproval: approval === "write" && mode !== "auto",
          permissions: spec?.permissions ?? permissions,
          ...(isDisabled ? { reason: "所属能力插件已禁用。" } : {}),
        };
      });
      const usable = toolStates.filter((state) => state.availability === "available");
      const availability = recordInactive || disabledCaps.has(capId)
        ? "disabled" as const
        : toolStates.length > 0 && usable.length === 0
          ? (toolStates.some((state) => state.availability === "requires_desktop") ? "requires_desktop" as const : "disabled" as const)
          : "available" as const;
      out.push({
        descriptor: {
          id: capId,
          version: record.version,
          title: capReg?.title ?? record.title,
          description: capReg?.description ?? record.description,
          scope: (capReg?.scope ?? "session") as CapabilityScope,
          tools,
          objectTypes,
          permissions: permissions as CapabilityPermission[],
          availability,
          ...(docsSkill ? { docsRef: `skill:${docsSkill}` } : {}),
        },
        ...(availability === "requires_desktop" ? { reason: "该插件能力的工具需要桌面端浏览器桥。" } : availability === "disabled" ? { reason: "该插件能力的工具当前不可用。" } : {}),
        requiresApproval: toolStates.some((state) => state.requiresApproval),
        permissionMode: mode,
        ...(docsSkill ? { docsSkill } : {}),
        toolStates,
      });
    }
  }
  return out;
}
