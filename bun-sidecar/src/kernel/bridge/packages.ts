/**
 * kernel/bridge/packages.ts — R6：pi packages 管理面。
 *
 * pi 的 `DefaultPackageManager` 已经处理了 npm / git / local 三类来源、安装、
 * 更新、移除、settings 持久化与项目信任。Maxma 之前完全没有入口，用户无法
 * 直接消费 pi 生态里的扩展包。这里只做宿主适配：
 *
 *   - 用当前工作区 + pi agentDir 构造官方 manager；
 *   - 沿用 Maxma 的项目信任判定（未信任的项目不能装 project scope）；
 *   - 返回与 RPC/前端固定的窄回执，不把 npm 的原始输出直接摊到界面。
 *
 * 进度：pi 的 ProgressEvent 是给终端渲染的，Maxma 目前用 HTTP 同步回执 +
 * 按钮 spinner 表达“正在安装”；等前端有独立的包管理事件通道再接，避免先发
 * 一个没人消费的 WS 事件。
 *
 * 不自己解析 npm/git、不自己复制包、不改 pi 的 settings 结构——那些都是
 * `DefaultPackageManager` 的职责，复制一份必然随 pi 版本漂移。
 */

import * as path from "node:path";

import {
  DefaultPackageManager,
  SettingsManager,
  getAgentDir,
} from "@earendil-works/pi-coding-agent";

import { maxmaProjectRoot } from "../project-paths";
import { resolveProjectTrust, type ProjectTrustDecision } from "../project-trust";
import type { PiBridgeDeps } from "./shared";

/**
 * 与 pi `PackageManager` 回执同形的最小类型。根导出没有 re-export 这两个
 * interface，深 import `dist/core/package-manager` 又会绕过 engine-boundary
 * 的公开面约束；这里只声明 Maxma 实际消费的字段。
 */
export interface ConfiguredPackage {
  source: string;
  scope: "user" | "project";
  filtered: boolean;
  installedPath?: string;
}

export interface PackageUpdate {
  source: string;
  displayName: string;
  type: "npm" | "git";
  scope: "user" | "project";
}

const MAX_SOURCE_LENGTH = 2048;

/** 同一工作区不允许并发安装/更新：npm 的 node_modules 不是并发安全的。 */
const busy = new Set<string>();

export interface PackagesListResult {
  packages: ConfiguredPackage[];
  trust: ProjectTrustDecision;
  cwd: string;
  agent_dir: string;
}

function cleanSource(value: unknown): string {
  if (typeof value !== "string") throw new Error("包来源不能为空");
  const source = value.trim();
  if (source.length === 0) throw new Error("包来源不能为空");
  if (source.length > MAX_SOURCE_LENGTH) throw new Error("包来源过长");
  if (/[\u0000-\u001f\u007f]/.test(source)) throw new Error("包来源包含非法控制字符");
  return source;
}

function scopeKey(cwd: string, agentDir: string): string {
  return `${cwd}\u0000${agentDir}`;
}

async function createContext(params: Record<string, any>) {
  const cwd = typeof params.cwd === "string" && params.cwd.trim()
    ? path.resolve(params.cwd)
    : maxmaProjectRoot();
  const agentDir = typeof params.agent_dir === "string" && params.agent_dir.trim()
    ? path.resolve(params.agent_dir)
    : getAgentDir();

  // 和 createMaxmaSessionWithExtensions 一致：先以“未信任”构造 settings manager，
  // 再让 Maxma 的 project trust 判定决定是否合并项目 settings。否则项目里的
  // `packages` 会在用户确认信任之前就被读进来。
  const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
  const trust = await resolveProjectTrust(cwd, agentDir, settingsManager);
  settingsManager.setProjectTrusted(trust.trusted);
  await settingsManager.reload();

  const manager = new DefaultPackageManager({
    cwd,
    agentDir,
    settingsManager,
    commandOutput: "capture",
  });

  return { cwd, agentDir, settingsManager, manager, trust };
}

async function listResult(
  manager: DefaultPackageManager,
  trust: ProjectTrustDecision,
  cwd: string,
  agentDir: string,
): Promise<PackagesListResult> {
  return {
    packages: manager.listConfiguredPackages(),
    trust,
    cwd,
    agent_dir: agentDir,
  };
}

export interface PackageHandlerResult {
  result?: PackagesListResult | PackageUpdate[] | { removed: boolean; source: string; local: boolean };
  error?: string;
}

/**
 * 全局 RPC 入口。包管理不依赖某个会话的 AgentSession——只依赖工作区与 pi 的
 * settings manager，所以由 dispatcher 在 session 查表之前调用。
 */
export async function handlePiPackagesRpc(
  deps: PiBridgeDeps,
  method: string,
  params: Record<string, any>,
  id: number | null,
): Promise<void> {
  const io = deps.io;
  const ctx = await createContext(params).catch((error) => {
    io.sendError(id, `包管理初始化失败：${error instanceof Error ? error.message : String(error)}`);
    return null;
  });
  if (!ctx) return;

  const key = scopeKey(ctx.cwd, ctx.agentDir);
  if (busy.has(key)) {
    io.sendError(id, "包管理操作正在进行，请稍后再试");
    return;
  }

  const finish = async () => {
    await ctx.settingsManager.flush();
    io.send(id, {
      ok: true,
      ...(await listResult(ctx.manager, ctx.trust, ctx.cwd, ctx.agentDir)),
    });
  };

  try {
    switch (method) {
      case "packages_list":
        await finish();
        return;

      case "packages_check_updates": {
        busy.add(key);
        try {
          const updates = await ctx.manager.checkForAvailableUpdates();
          io.send(id, { ok: true, updates });
        } finally {
          busy.delete(key);
        }
        return;
      }

      case "packages_install": {
        const source = cleanSource(params.source);
        const local = params.local === true;
        busy.add(key);
        try {
          await ctx.manager.installAndPersist(source, { local });
          await finish();
        } finally {
          busy.delete(key);
        }
        return;
      }

      case "packages_remove": {
        const source = cleanSource(params.source);
        const local = params.local === true;
        busy.add(key);
        try {
          const removed = await ctx.manager.removeAndPersist(source, { local });
          await ctx.settingsManager.flush();
          io.send(id, { ok: true, removed, source, local });
        } finally {
          busy.delete(key);
        }
        return;
      }

      case "packages_update": {
        const source = params.source === undefined ? undefined : cleanSource(params.source);
        busy.add(key);
        try {
          await ctx.manager.update(source);
          await finish();
        } finally {
          busy.delete(key);
        }
        return;
      }

      default:
        io.sendError(id, `unsupported packages method: ${method}`);
    }
  } catch (error) {
    io.sendError(id, error instanceof Error ? error.message : String(error));
  }
}

