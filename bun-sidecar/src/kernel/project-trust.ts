/**
 * kernel/project-trust.ts — 项目级信任闸门。
 *
 * pi 的 DefaultResourceLoader.reload() 只有在调用方传入 `resolveProjectTrust`
 * 时才会解析项目信任；不传时 SettingsManager 的 projectTrusted 缺省为 true，
 * 项目 `.pi/extensions` 会在没有确认的情况下执行。Maxma 之前正是漏了这一步。
 *
 * 这里不复制 pi 的信任模型：默认值仍读 pi settings 的 `defaultProjectTrust`，
 * Maxma 只补一个按 `realpath(cwd)` 记录的项目信任存储，供 `"ask"` 使用。
 * 非交互 RPC 没有弹窗能力，所以 `"ask"` 在未登记项目时按拒绝处理。
 */

import * as fs from "node:fs";
import * as path from "node:path";

import type { SettingsManager } from "@earendil-works/pi-coding-agent";

export type ProjectTrustSource = "default:always" | "default:never" | "project-store" | "default:ask";

export interface ProjectTrustDecision {
  trusted: boolean;
  source: ProjectTrustSource;
  /** 给日志/能力页用的简短原因；不要放 shell 命令或敏感路径以外的内容。 */
  reason: string;
  /** 本次读取到的 pi 全局默认值。 */
  defaultProjectTrust: "ask" | "always" | "never";
}

interface ProjectTrustStore {
  version: 1;
  projects: Record<string, { trustedAt: string }>;
}

const STORE_FILE = "maxma-project-trust.json";

function emptyStore(): ProjectTrustStore {
  return { version: 1, projects: {} };
}

/**
 * 信任键必须用真实路径：cwd 可能是符号链接，否则同一个项目换一个入口
 * 就能绕过信任；Windows 路径大小写不敏感，统一小写避免 `D:\Repo` / `d:\repo`
 * 被当成两个项目。
 */
export function projectTrustKey(cwd: string): string {
  let resolved = path.resolve(cwd);
  try {
    resolved = fs.realpathSync.native(resolved);
  } catch {
    // cwd 尚不存在时 realpath 会抛；resolve 后的路径仍可用于匹配，但不会
    // 自动信任——调用方应先确保项目目录存在。
  }
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function projectTrustStorePath(agentDir: string): string {
  return path.join(agentDir, STORE_FILE);
}

export function readProjectTrustStore(agentDir: string): ProjectTrustStore {
  try {
    const raw = fs.readFileSync(projectTrustStorePath(agentDir), "utf8");
    const parsed = JSON.parse(raw) as Partial<ProjectTrustStore>;
    if (parsed.version !== 1 || typeof parsed.projects !== "object" || parsed.projects === null) {
      return emptyStore();
    }
    const projects: ProjectTrustStore["projects"] = {};
    for (const [key, value] of Object.entries(parsed.projects)) {
      if (
        typeof key === "string"
        && key.length > 0
        && value
        && typeof value === "object"
        && typeof (value as { trustedAt?: unknown }).trustedAt === "string"
      ) {
        projects[key] = { trustedAt: (value as { trustedAt: string }).trustedAt };
      }
    }
    return { version: 1, projects };
  } catch {
    // 文件不存在或损坏都按“没有信任记录”处理；安全侧默认拒绝，不因读失败放行。
    return emptyStore();
  }
}

/** 原子写：先写同目录临时文件再 rename，避免进程中断留下半份 JSON。 */
function writeProjectTrustStore(agentDir: string, store: ProjectTrustStore): void {
  const file = projectTrustStorePath(agentDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
}

export function isProjectTrusted(agentDir: string, cwd: string): boolean {
  const store = readProjectTrustStore(agentDir);
  return Boolean(store.projects[projectTrustKey(cwd)]);
}

/** 供 W0b 的信任 UI / 管理接口使用；返回是否发生了状态变化。 */
export function setProjectTrusted(agentDir: string, cwd: string, trusted: boolean): boolean {
  const store = readProjectTrustStore(agentDir);
  const key = projectTrustKey(cwd);
  const had = Boolean(store.projects[key]);
  if (trusted) {
    if (had) return false;
    store.projects[key] = { trustedAt: new Date().toISOString() };
  } else {
    if (!had) return false;
    delete store.projects[key];
  }
  writeProjectTrustStore(agentDir, store);
  return true;
}

/**
 * 解析本次会话是否信任项目资源。
 *
 * - `always`：显式信任所有项目（pi 语义）；
 * - `never`：显式拒绝所有项目；
 * - `ask`：查 Maxma 的项目信任存储，没有记录按拒绝（RPC 非交互，不能等弹窗）。
 *
 * settingsManager 必须以 `projectTrusted:false` 创建，否则它在构造时已经把
 * 项目 settings 合并进来，这里读到的默认值可能被项目文件影响。调用方拿到
 * 结果后要 `setProjectTrusted(decision.trusted)` 再 reload。
 */
export async function resolveProjectTrust(
  cwd: string,
  agentDir: string,
  settingsManager: SettingsManager,
): Promise<ProjectTrustDecision> {
  const configured = settingsManager.getSettings().defaultProjectTrust ?? "ask";
  const defaultProjectTrust: "ask" | "always" | "never" =
    configured === "always" || configured === "never" ? configured : "ask";

  if (defaultProjectTrust === "always") {
    return {
      trusted: true,
      source: "default:always",
      reason: "pi settings defaultProjectTrust=always",
      defaultProjectTrust,
    };
  }
  if (defaultProjectTrust === "never") {
    return {
      trusted: false,
      source: "default:never",
      reason: "pi settings defaultProjectTrust=never",
      defaultProjectTrust,
    };
  }
  if (isProjectTrusted(agentDir, cwd)) {
    return {
      trusted: true,
      source: "project-store",
      reason: "explicit project trust record",
      defaultProjectTrust,
    };
  }
  return {
    trusted: false,
    source: "default:ask",
    reason: "defaultProjectTrust=ask and no project trust record (non-interactive)",
    defaultProjectTrust,
  };
}
