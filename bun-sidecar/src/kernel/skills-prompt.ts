/**
 * kernel/skills-prompt.ts — 技能目录的紧凑渲染（成本审计 2026-12-25，Task#37）。
 *
 * 为什么要有它（实测，不是估算）：
 * Pi 原生把每个技能渲染成 5 行 XML（`<skill>` + name + description + 绝对 location +
 * `</skill>`），干净随包环境 20 个随包技能 = 4,923 字符/轮，占整个系统提示词
 * （12,045 字符）的 41%；开发机上额外的 30 个用户级技能又带来约 21,000 字符/轮。
 * 这些字符每一轮都发给模型，而其中真正被模型用于「是否读这个技能」的只有
 * name + description + 文件位置；XML 缩进与重复的绝对路径是纯格式开销。
 *
 * 做法（零能力删减、零上游源码改动）：
 * - 用 Pi 官方 `before_agent_start` 钩子（`systemPromptOptions` 可原地改）把
 *   `skills` 置空（去掉 XML 块），把紧凑目录写进自定义 section `maxma_skill_catalog`；
 * - 目录按「根目录」分组，每组只写一次根目录，条目一行一个 `- 名字：描述`，
 *   路径按 `<根>\<技能名>\SKILL.md` 还原（非标准嵌套才单列相对路径）；
 * - 描述超过上限（用户级技能常见 700+ 字符）截断，触发词在前部时无损，长尾用「…」标明。
 *
 * 为什么不是删技能：20 个随包技能全部保留、全部可按描述触发；这条只压缩「目录的
 * 写法」，不改变「目录里有什么」。
 */

import * as path from "node:path";

import type { ExtensionAPI, InlineExtension } from "@earendil-works/pi-coding-agent";

/** 与 Pi Skill 结构兼容的最小输入（只读字段，便于单测直接构造）。 */
export interface CatalogSkill {
  name: string;
  description: string;
  filePath: string;
  disableModelInvocation?: boolean;
}

/** 单条描述上限：随包技能描述 ≤90 不受影响；用户级技能里 700+ 字符的英文长描述会被截断。 */
export const MAX_CATALOG_DESCRIPTION_CHARS = 220;

const HEADER = [
  "## 技能目录",
  "任务匹配某条描述时，先 `read` 对应文件再照做（只读直接读，不要问用户）。每组首行是根目录，条目路径 = `<根>\\<技能名>\\SKILL.md`。",
].join("\n");

function normalizeDescription(raw: string): string {
  const text = raw.replace(/\s+/g, " ").trim();
  if (text.length <= MAX_CATALOG_DESCRIPTION_CHARS) return text;
  // 优先在从句边界截断（英文句号/分号、中文句号/分号/逗号），避免把触发词切成半个词；
  // 边界太靠前（<60% 上限）时退回硬截断。
  const head = text.slice(0, MAX_CATALOG_DESCRIPTION_CHARS);
  let cut = -1;
  for (const mark of ["。", "；", "，", ". ", "; ", "！", "？"]) {
    const at = head.lastIndexOf(mark);
    if (at > cut) cut = at;
  }
  const minBoundary = Math.floor(MAX_CATALOG_DESCRIPTION_CHARS * 0.6);
  if (cut >= minBoundary) return `${text.slice(0, cut).trimEnd()}…`;
  return `${head.trimEnd()}…`;
}

interface CatalogEntry {
  name: string;
  description: string;
  /** 仅当文件不在 `<根>/<技能名>/SKILL.md` 的标准位置时才填。 */
  rel?: string;
}

/**
 * 把技能数组渲染为紧凑目录；没有可见技能时返回 null（调用方据此保持原提示词不动）。
 * 输出对输入顺序不敏感（组按根目录、条目按名字排序），保证提示词前缀稳定利于缓存。
 * `roots` 是已知的技能根目录（随包/用户/项目）：给定后嵌套技能也能归到正确的根目录，
 * 只有文件确实不在根目录下时才单列相对路径；不传时退回「SKILL.md 上级目录的上级」。
 */
export function compactSkillCatalog(
  skills: readonly CatalogSkill[],
  options: { roots?: readonly string[] } = {},
): string | null {
  const knownRoots = (options.roots ?? [])
    .map((root) => path.resolve(root))
    .sort((a, b) => b.length - a.length);
  const groups = new Map<string, Map<string, CatalogEntry>>();
  const seenNames = new Set<string>();
  for (const skill of skills) {
    if (skill.disableModelInvocation === true) continue;
    const name = String(skill.name ?? "").trim();
    const filePath = String(skill.filePath ?? "").trim();
    if (!name || !filePath) continue;
    // Pi 也可能从多个根扫到同名技能；目录里只留一条（先到者），避免同一名字出现两遍。
    if (seenNames.has(name)) continue;
    seenNames.add(name);
    const abs = path.resolve(filePath);
    const skillDir = path.dirname(abs);
    const matchedRoot = knownRoots.find((root) => {
      const rel = path.relative(root, abs);
      return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
    });
    const root = matchedRoot ?? path.dirname(skillDir);
    const rel = path.relative(root, abs).replace(/\\/g, "/");
    const standard = rel === `${name}/SKILL.md`;
    let entries = groups.get(root);
    if (!entries) {
      entries = new Map();
      groups.set(root, entries);
    }
    entries.set(name, {
      name,
      description: normalizeDescription(String(skill.description ?? "")),
      ...(standard ? {} : { rel }),
    });
  }
  if (groups.size === 0) return null;

  const lines = [HEADER];
  for (const root of [...groups.keys()].sort()) {
    lines.push(`根目录 ${root}：`);
    const entries = groups.get(root)!;
    for (const name of [...entries.keys()].sort()) {
      const entry = entries.get(name)!;
      lines.push(`- ${entry.name}：${entry.description}${entry.rel ? `（文件：${entry.rel}）` : ""}`);
    }
  }
  return lines.join("\n");
}

/** 自定义 section 名（Pi 要求 `/^[a-z][a-z0-9_-]*$/`）。 */
export const SKILL_CATALOG_SECTION = "maxma_skill_catalog";

/**
 * 官方 `before_agent_start` 钩子：原地替换 `systemPromptOptions.skills` 为紧凑目录 section。
 * 没有任何可见技能时（skills 关闭 / desktop-voice 的 noSkills）完全不动提示词。
 */
export function createSkillCatalogExtension(options: { roots?: readonly string[] } = {}): InlineExtension {
  return {
    name: "maxma-skill-catalog",
    hidden: true,
    factory: (pi: ExtensionAPI) => {
      pi.on("before_agent_start", (event) => {
        const opts = event.systemPromptOptions as {
          skills?: CatalogSkill[];
          sections?: Record<string, string>;
        };
        const skills = opts.skills ?? [];
        if (skills.length === 0) return;
        const catalog = compactSkillCatalog(skills, options);
        if (!catalog) return;
        opts.skills = [];
        opts.sections = { ...(opts.sections ?? {}), [SKILL_CATALOG_SECTION]: catalog };
      });
    },
  };
}