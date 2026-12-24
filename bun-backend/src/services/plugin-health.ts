/**
 * 插件健康与进程健康汇总服务。
 *
 * 说明真实进程拓扑：Sidecar 内核与 Session Worker 运行在后端进程内（in-process），
 * Browser Bridge 在桌面壳主进程内监听回环端口；桌面端由 Supervisor 提供精确 pid/重启次数，
 * 纯后端 HTTP 端点提供同形状的健康回退视图。
 */

import { isBrowserAgentAvailable } from "../../../bun-sidecar/src/tools/browser";
import type { ProcessHealth } from "../../../bun-sidecar/src/plugins/plugin-contract";
import { evaluatePluginHealth, type PluginHealth } from "../../../bun-sidecar/src/plugins/plugin-health";
import { getDefaultPluginRegistry } from "../../../bun-sidecar/src/plugins/plugin-registry";
import { ensureCapabilityPluginServiceReady } from "./plugin-registry";
import { getExistingSessionWorkerRunner, sessionWorkerMode, type SessionWorkerInfo } from "./session-worker-runner";

export type ProcessHealthView = ProcessHealth & { mode?: string; detail?: string; workers?: SessionWorkerInfo[] };

const PROCESS_STARTED_AT = Date.now() - Math.floor(process.uptime() * 1000);

export async function getCapabilityPluginHealthList(): Promise<PluginHealth[]> {
  await ensureCapabilityPluginServiceReady();
  return evaluatePluginHealth(getDefaultPluginRegistry(), { browserAvailable: isBrowserAgentAvailable() });
}

export function getProcessHealthList(options: { activeSessions?: number; supervisorAttached?: boolean } = {}): ProcessHealthView[] {
  const browserAvailable = isBrowserAgentAvailable();
  const activeSessions = options.activeSessions ?? 0;
  const processMode = sessionWorkerMode() === "process";
  const workers = processMode ? (getExistingSessionWorkerRunner()?.listWorkers() ?? []) : [];
  const firstPid = workers[0]?.pid;
  return [
    { name: "backend", pid: process.pid, status: "ready", startedAt: PROCESS_STARTED_AT, restartCount: 0 },
    {
      name: "sidecar",
      ...(processMode ? (firstPid !== undefined ? { pid: firstPid } : {}) : { pid: process.pid }),
      status: "ready", startedAt: PROCESS_STARTED_AT, restartCount: 0,
      mode: processMode ? "session-workers" : "in-process",
      ...(processMode ? { detail: "Sidecar 会话内核运行于各会话独立 Worker 子进程", workers } : { detail: "Sidecar 内核运行在后端进程内，随后端一同重启" }),
    },
    {
      name: "browser", pid: process.pid, status: browserAvailable ? "ready" : "stopped", startedAt: PROCESS_STARTED_AT, restartCount: 0,
      mode: "desktop-main-loopback",
      ...(browserAvailable ? {} : { lastError: "桌面浏览器桥未连接（纯 Web 模式或桌面壳未启动）" }),
    },
    {
      name: "worker",
      ...(processMode ? (firstPid !== undefined ? { pid: firstPid } : {}) : { pid: process.pid }),
      status: processMode && !getExistingSessionWorkerRunner() ? "stopped" : "ready",
      startedAt: PROCESS_STARTED_AT,
      restartCount: workers.reduce((sum, item) => sum + item.restartCount, 0),
      mode: processMode ? "process" : "logical-runtime",
      detail: processMode ? `${workers.length} 个独立 Worker 子进程：${workers.map((w) => `${w.sessionId.slice(0, 8)}@pid=${w.pid}`).join(", ") || "暂无活跃进程"}` : `${activeSessions} 个活跃会话运行时`,
      ...(processMode ? { workers } : {}),
    },
  ];
}
