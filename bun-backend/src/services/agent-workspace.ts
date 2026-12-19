/**
 * services/agent-workspace.ts — Agent 工作区（`workspace.root`）的单一解析点。
 *
 * 为什么单独拎出来：`create_session` 有**三个**入口（REST `/api/sessions`、
 * WS 分发器 `server.ts`、路由内的 `callRpc`），只在一处注入等于另外两处漏掉——
 * 2026-12 首次实测就是：设置里选了项目目录，UI 新建的会话仍然在应用 data 目录
 * 里 `ls`。三个入口现在统一走 `withAgentWorkspaceDefaults()`。
 *
 * 规矩：
 * - 客户端显式传了 `cwd` 就尊重它（子 Agent / Cowork 会自己指定目录）。
 * - `workspace.root` 为空 → 不动参数（保持应用自身目录）。
 * - 目录不存在/不可读 → 忽略并告警，不让一个过期路径把新会话全打死。
 * - 一定转 realpath：软链接/相对路径交给内核会绕开路径策略的词法比较。
 */

import { realpathSync, statSync } from "node:fs";
import * as path from "node:path";

import {
  findPersistedSessionAcross,
  type PersistedSessionLocation,
} from "../../../bun-sidecar/src/kernel/session-catalog";
import { maxmaDataRoot } from "../../../bun-sidecar/src/kernel/project-paths";
import { getSettingValue } from "../settings-global";
import { listWorkspaceRoots } from "./workspace-store";

/** 用户在设置里选择的工作区；未设置或不可用时返回 undefined。 */
export function resolveAgentWorkspaceRoot(): string | undefined {
  const raw = getSettingValue("workspace.root");
  if (typeof raw !== "string" || raw.trim().length === 0) return undefined;
  try {
    const real = realpathSync(raw.trim());
    if (!statSync(real).isDirectory()) return undefined;
    return real;
  } catch (err) {
    console.warn(`[workspace] 设置里的工作区不可用（${raw}）：${String(err)}`);
    return undefined;
  }
}

/**
 * 显式选择工作区时的校验与规范化。
 *
 * 与设置项不同，显式选择失败必须把原因告诉用户，不能悄悄退回应用目录。
 */
export function resolveExplicitWorkspaceRoot(
  raw: unknown,
): { ok: true; cwd: string } | { ok: false; detail: string } {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { ok: false, detail: "工作区路径不能为空" };
  }
  const candidate = raw.trim();
  if (candidate.includes("\0")) return { ok: false, detail: "工作区路径无效" };
  try {
    const absolute = path.resolve(candidate);
    const stat = statSync(absolute);
    if (!stat.isDirectory()) return { ok: false, detail: "工作区路径不是文件夹" };
    return { ok: true, cwd: realpathSync.native(absolute) };
  } catch {
    return { ok: false, detail: "工作区文件夹不存在或不可访问" };
  }
}

/**
 * 已知的会话工作区根：应用默认目录、当前设置目录、以及用户授权过的工作区。
 * 用于跨目录列出、恢复和删除 pi 的历史会话。
 */
export function knownAgentWorkspaceRoots(): string[] {
  const candidates: string[] = [maxmaDataRoot(), process.cwd()];
  const configured = resolveAgentWorkspaceRoot();
  if (configured) candidates.push(configured);
  for (const root of listWorkspaceRoots()) {
    if (root.realpath) candidates.push(root.realpath);
    else if (root.path) candidates.push(root.path);
  }

  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of candidates) {
    if (typeof raw !== "string" || raw.trim().length === 0) continue;
    const resolved = path.resolve(raw);
    const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(resolved);
  }
  return result;
}

/** 在所有已知工作区里定位一份磁盘会话。 */
export function locatePersistedSession(sessionId: string): PersistedSessionLocation | null {
  return findPersistedSessionAcross(sessionId, knownAgentWorkspaceRoots());
}

/**
 * 给 create_session 参数补上工作区：cwd + 允许根。显式 cwd 优先。
 * 返回新对象，不改入参（三个分发器共享同一个 params 引用时避免互相污染）。
 */
/**
 * 纯函数：把工作区并进 create_session 参数。显式 cwd 优先；root 为空则原样返回。
 * 单独拆出来是为了能测——这里错了，UI 新建的会话就会在应用目录里干活。
 */
export function mergeWorkspaceDefaults(
  params: Record<string, unknown>,
  root: string | undefined,
): Record<string, unknown> {
  const explicit = typeof params.cwd === "string" && params.cwd.trim().length > 0;
  if (explicit || !root) return params;
  const roots = Array.isArray(params.allowed_roots)
    ? (params.allowed_roots as unknown[]).filter(
        (entry): entry is string => typeof entry === "string" && entry.length > 0,
      )
    : [];
  return {
    ...params,
    cwd: root,
    allowed_roots: roots.includes(root) ? roots : [...roots, root],
  };
}

export function withAgentWorkspaceDefaults(
  params: Record<string, unknown>,
): Record<string, unknown> {
  return mergeWorkspaceDefaults(params, resolveAgentWorkspaceRoot());
}

