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

export function maxmaSkillPaths(cwd: string, enabled = true): string[] {
  if (!enabled) return [];
  return [...new Set([
    path.join(cwd, ".agents", "skills"),
    path.join(os.homedir(), ".agents", "skills"),
    bundledSkillsRoot(),
  ])];
}

/** Discover Pi defaults and Agent Skills directories used by Maxma projects. */
export function discoverMaxmaSkills(cwd?: string): SkillDiscoveryResult {
  const root = path.resolve(cwd ?? process.env.MAXMA_DATA_DIR ?? process.env.MAXMA_PROJECT_ROOT ?? path.join(import.meta.dir, "../../.."));
  const result = loadSkills({ cwd: root, agentDir: getAgentDir(), skillPaths: maxmaSkillPaths(root), includeDefaults: true });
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
