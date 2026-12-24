/**
 * 后端能力插件服务：负责把 Sidecar 默认注册表与桌面/便携数据目录对齐，
 * 并提供快照、启停、重扫受信任目录的幂等接口。
 */

import * as path from "node:path";

import { getApiDataDir, getPluginsDir } from "../app-paths";
import { isBrowserAgentAvailable } from "../../../bun-sidecar/src/tools/browser";
import {
  ensureDefaultPluginRegistryLoaded,
  getDefaultPluginRegistry,
  isPluginRegistryEnabled,
  resetDefaultPluginRegistryForTests,
  type PluginRecordView,
} from "../../../bun-sidecar/src/plugins/plugin-registry";
import { evaluatePluginHealth, type PluginHealth } from "../../../bun-sidecar/src/plugins/plugin-health";
import { PLUGIN_API_VERSION } from "../../../bun-sidecar/src/plugins/plugin-contract";

export type PluginRegistryPluginView = PluginRecordView & {
  health: PluginHealth["status"];
  warnings: string[];
};

function storePath(): string {
  return process.env.MAXMA_PLUGIN_STATE_PATH || path.join(getApiDataDir(), "maxma-capability-plugins.json");
}

function trustedDir(): string {
  return process.env.MAXMA_TRUSTED_PLUGINS_DIR || getPluginsDir();
}

export function ensureCapabilityPluginServiceReady() {
  return ensureDefaultPluginRegistryLoaded({ storePath: storePath(), trustedDir: trustedDir() });
}

function healthMap(): Map<string, PluginHealth> {
  const registry = getDefaultPluginRegistry();
  const rows = evaluatePluginHealth(registry, { browserAvailable: isBrowserAgentAvailable() });
  return new Map(rows.map((row) => [row.id, row]));
}

function toView(record: PluginRecordView, health: PluginHealth | undefined): PluginRegistryPluginView {
  return {
    ...record,
    health: health?.status ?? (record.active ? "healthy" : record.status === "loaded" ? "disabled" : "failed"),
    warnings: health?.warnings ?? [],
  };
}

export async function getCapabilityPluginSnapshot() {
  const registry = await ensureCapabilityPluginServiceReady();
  const health = healthMap();
  return {
    ok: true,
    apiVersion: PLUGIN_API_VERSION,
    registryEnabled: isPluginRegistryEnabled(),
    plugins: registry.list().map((item) => toView(item, health.get(item.id))),
    disabled: registry.getDisabledSets(),
    docs: registry.activeDocs(),
  };
}

export async function setCapabilityPluginEnabled(id: string, enabled: boolean) {
  const registry = await ensureCapabilityPluginServiceReady();
  const updated = registry.setEnabled(id, enabled);
  const health = healthMap().get(id);
  return {
    ok: true,
    restartRequired: false,
    restart_required: false,
    enabled: updated.enabled,
    active: updated.active,
    plugin: toView(updated, health),
    disabled: registry.getDisabledSets(),
  };
}

export async function reloadCapabilityPlugins() {
  const registry = await ensureCapabilityPluginServiceReady();
  const result = await registry.loadTrusted(true);
  const snapshot = await getCapabilityPluginSnapshot();
  return { ...snapshot, reload: result };
}

/**
 * 单插件热重载（只限受信任目录插件）：新实例构建失败时注册表保留旧实例，
 * 这里只做「调用 + 把新的记录视图与贡献 diff 转出去」。
 */
export async function reloadCapabilityPlugin(id: string) {
  const registry = await ensureCapabilityPluginServiceReady();
  const result = await registry.reloadTrustedPlugin(id);
  const health = healthMap().get(id);
  return {
    ok: true,
    plugin: toView(result.plugin, health),
    diff: result.diff,
    disabled: registry.getDisabledSets(),
  };
}

export function resetCapabilityPluginServiceForTests(): void {
  resetDefaultPluginRegistryForTests();
}
