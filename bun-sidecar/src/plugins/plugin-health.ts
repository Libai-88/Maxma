/**
 * 插件健康状态：综合加载状态、启用状态、依赖链与运行环境给出健康结论。
 *
 * - healthy：已启用、依赖均健康、注册成功
 * - degraded：已启用但依赖被停用/异常，或环境依赖缺失（如浏览器桥未连接）
 * - disabled：用户显式停用或所属插件依赖被停用导致整体未生效
 * - failed / incompatible：加载失败或 apiVersion 不兼容
 */

import type { PluginRecordView, PluginRegistry } from "./plugin-registry";

export type PluginHealthStatus = "healthy" | "degraded" | "disabled" | "failed" | "incompatible";

export interface PluginDependencyHealth {
  id: string;
  ok: boolean;
  status: string;
  active: boolean;
}

export interface PluginHealth {
  id: string;
  status: PluginHealthStatus;
  enabled: boolean;
  active: boolean;
  dependencies: PluginDependencyHealth[];
  contributions: {
    tools: number;
    panes: number;
    capabilities: number;
    objectTypes: number;
    docs: number;
  };
  warnings: string[];
  error?: { code: string; message: string };
}

export interface PluginHealthOptions {
  browserAvailable?: boolean;
}

export function evaluatePluginHealth(registry: PluginRegistry, options: PluginHealthOptions = {}): PluginHealth[] {
  const records = registry.list();
  const byId = new Map(records.map((item) => [item.id, item]));

  return records.map((record) => {
    const dependencies: PluginDependencyHealth[] = (record.manifest.dependencies ?? []).map((depId) => {
      const dep = byId.get(depId);
      const ok = Boolean(dep && dep.active && dep.status !== "failed" && dep.status !== "incompatible");
      return { id: depId, ok, status: dep?.status ?? "missing", active: Boolean(dep?.active) };
    });
    const warnings: string[] = [];
    if (record.id === "browser" && record.active && options.browserAvailable === false) {
      warnings.push("桌面浏览器桥当前未连接；浏览器工具不会装配，联网调研可改用 web_search / web_fetch。");
    }
    for (const dep of dependencies) {
      if (!dep.ok) warnings.push(`依赖插件 ${dep.id} 未处于可用状态（${dep.status}）。`);
    }

    let status: PluginHealthStatus;
    if (record.status === "incompatible") status = "incompatible";
    else if (record.status === "failed") status = "failed";
    else if (!record.enabled || record.status === "disabled") status = "disabled";
    else if (!record.active || dependencies.some((dep) => !dep.ok) || warnings.length > 0) status = "degraded";
    else status = "healthy";

    return {
      id: record.id,
      status,
      enabled: record.enabled,
      active: record.active,
      dependencies,
      contributions: {
        tools: record.registered.tools.length,
        panes: record.registered.panes.length,
        capabilities: record.manifest.capabilities.length,
        objectTypes: record.manifest.objectTypes?.length ?? 0,
        docs: record.registered.docs.length,
      },
      warnings,
      ...(record.error ? { error: record.error } : {}),
    };
  });
}
