import * as path from "node:path";
import * as os from "node:os";
import { getAgentDir, loadSkills } from "@earendil-works/pi-coding-agent";

import { maxmaBundleRoot } from "./project-paths";

export interface DiscoveredSkill {
  name: string;
  description: string;
  source: string;
  file_path: string;
  base_dir: string;
  disable_model_invocation: boolean;
}

export interface SkillDiscoveryResult {
  skills: DiscoveredSkill[];
  diagnostics: unknown[];
}

/** 随包技能根目录（只读）：Agent 的 read 工具必须能读它，否则技能"发现了却读不到"。 */
export function bundledSkillsRoot(): string {
  return path.join(maxmaBundleRoot(), ".maxma", "skills");
}

/** 只允许合法技能名，解析到随包 SKILL.md，杜绝 capability 文档接口的路径穿越。 */
export function bundledSkillFile(skillName: string): string | null {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(skillName)) return null;
  return path.join(bundledSkillsRoot(), skillName, "SKILL.md");
}

/**
 * 技能搜索路径。
 *
 * `projectTrusted` 是安全开关：`cwd/.agents/skills` 属于项目资源，只有项目被
 * 显式信任后才交给 pi 的 `additionalSkillPaths`。默认 false——调用方忘了传时
 * 宁可少加载项目技能，也不能把未信任项目里的指令注入会话。
 *
 * `discoverMaxmaSkills()` 是“发现/展示”接口，可以显式传 true 先把项目技能
 * 列出来；真正建会话的 `pi-session.ts` 必须传信任解析结果。
 */
export function maxmaSkillPaths(cwd: string, enabled = true, projectTrusted = false): string[] {
  if (!enabled) return [];
  return [...new Set([
    ...(projectTrusted ? [path.join(cwd, ".agents", "skills")] : []),
    path.join(os.homedir(), ".agents", "skills"),
    bundledSkillsRoot(),
  ])];
}

export interface DiscoverMaxmaSkillsOptions {
  /** 发现接口默认展示项目技能；建会话路径必须按项目信任结果显式传入。 */
  projectTrusted?: boolean;
}

/** Discover Pi defaults and Agent Skills directories used by Maxma projects. */
export function discoverMaxmaSkills(cwd?: string, options: DiscoverMaxmaSkillsOptions = {}): SkillDiscoveryResult {
  const root = path.resolve(cwd ?? process.env.MAXMA_DATA_DIR ?? process.env.MAXMA_PROJECT_ROOT ?? path.join(import.meta.dir, "../../.."));
  const result = loadSkills({
    cwd: root,
    agentDir: getAgentDir(),
    skillPaths: maxmaSkillPaths(root, true, options.projectTrusted ?? true),
    includeDefaults: true,
  });
  return {
    skills: result.skills.map((skill) => ({
      name: skill.name,
      description: skill.description,
      // SourceInfo 只导出 source；kind 是 pi 文档里出现、未进公开类型的字段，
      // 这里按"可选补充"读，取不到就落 "unknown"（登记见 pi-contract.ts 的
      // PI_DUCK_TYPED_ENTRY_SHAPES）。
      source: skill.sourceInfo?.source
        ?? (skill.sourceInfo as { kind?: string } | undefined)?.kind
        ?? "unknown",
      file_path: skill.filePath,
      base_dir: skill.baseDir,
      disable_model_invocation: skill.disableModelInvocation,
    })),
    diagnostics: result.diagnostics,
  };
}
