/**
 * services/rule-engine.ts — 质量规则的真实执行引擎。
 *
 * ## 为什么需要它
 *
 * 规则页一直写着「命中即按严重度提示或拦截」，但 `pattern` 全为空字符串，
 * 全仓库也没有任何一处把规则编译成正则——规则唯一用途是拼成文本喂给模型。
 * 也就是说那句承诺此前是空的。这个模块让规则真正可执行。
 *
 * ## 匹配语义
 *
 * 规则是**逐行**正则，命中一行即算一次违规。这样行号天然可得，
 * 用户能直接跳到出错那行，而不是拿到一个「文件里有问题」的模糊结论。
 *
 * 内置规则的 pattern 针对的是「明确的坏味道」，不是风格偏好：
 * 宁可少报也不要误报——误报会让用户关掉整个功能。
 */

export interface RuleLike {
  id: string;
  name: string;
  description: string;
  language: string;
  severity: string;
  pattern?: string;
  enabled: boolean;
}

export interface RuleViolation {
  ruleId: string;
  ruleName: string;
  severity: string;
  line: number;
  column: number;
  /** 命中的原文（已裁到 200 字符，避免把整行塞进响应）。 */
  excerpt: string;
  message: string;
}

export interface RuleCheckResult {
  violations: RuleViolation[];
  /** 实际参与检查的规则数（启用且有 pattern 的）。 */
  appliedRules: number;
  /** 因正则非法被跳过的规则 ID，供界面提示用户去修。 */
  invalidRules: string[];
}

/** 严重度排序：error 最高。用于「有 error 就阻断」的判断。 */
export const SEVERITY_ORDER: Record<string, number> = { error: 3, warning: 2, info: 1 };

/** 文件扩展名 → 规则 language 的映射；general 规则对所有代码文件生效。 */
const LANGUAGE_BY_EXT: Record<string, string> = {
  ".py": "python",
  ".pyi": "python",
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".rs": "rust",
  ".sh": "shell",
  ".bash": "shell",
  ".zsh": "shell",
};

/** 只对代码文件跑规则：文档、图片、二进制没有「代码质量」可言。 */
export function isCheckableFile(filePath: string): boolean {
  const ext = filePath.slice(filePath.lastIndexOf(".")).toLowerCase();
  return Object.prototype.hasOwnProperty.call(LANGUAGE_BY_EXT, ext);
}

export function languageForFile(filePath: string): string {
  const ext = filePath.slice(filePath.lastIndexOf(".")).toLowerCase();
  return LANGUAGE_BY_EXT[ext] ?? "general";
}

/**
 * 判断一条规则是否适用于该文件。
 *
 * typescript 规则也要覆盖 javascript 文件：TS 的坏味道在 JS 里同样成立，
 * 而用户往往只有一个 TS 规则集。
 */
export function ruleAppliesTo(rule: RuleLike, language: string): boolean {
  if (!rule.language || rule.language === "general") return true;
  if (rule.language === language) return true;
  if (rule.language === "typescript" && language === "javascript") return true;
  return false;
}

/** 编译一条规则的正则；非法正则返回 null 而不是抛错。 */
export function compileRulePattern(rule: RuleLike): RegExp | null {
  const raw = typeof rule.pattern === "string" ? rule.pattern.trim() : "";
  if (!raw) return null;
  try {
    return new RegExp(raw);
  } catch {
    return null;
  }
}

/** 校验一条规则的正则是否合法，供 API 在保存前拒绝坏数据。 */
export function validateRulePattern(pattern: unknown): { ok: boolean; error?: string } {
  if (pattern === undefined || pattern === null) return { ok: true };
  if (typeof pattern !== "string") return { ok: false, error: "pattern 必须是字符串" };
  const raw = pattern.trim();
  if (!raw) return { ok: true };
  try {
    // eslint-disable-next-line no-new
    new RegExp(raw);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: `正则表达式无效：${error instanceof Error ? error.message : String(error)}` };
  }
}

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

/**
 * 需要「全文级」判断的规则 ID（与 sidecar 的拦截器保持同一名单）。
 *
 * 「脚本开头必须 set -euo pipefail」这类规则要求文件开头出现某个东西，
 * 逐行匹配无法表达，且会把每一行都报成违规。只认显式名单，不靠正则形态猜。
 */
const FILE_LEVEL_RULE_IDS = new Set(["sh-set-flags"]);

function isFileLevelRule(rule: RuleLike): boolean {
  return FILE_LEVEL_RULE_IDS.has(rule.id);
}

/**
 * 对一份文件内容跑规则检查。
 *
 * `filePath` 只用于挑选适用规则与展示，不读盘——调用方传入的 content
 * 才是唯一事实源，这样检查的是「即将写入的内容」而不是磁盘旧内容。
 */
export function checkContent(
  filePath: string,
  content: string,
  rules: RuleLike[],
  options: { maxViolations?: number; maxLines?: number } = {},
): RuleCheckResult {
  const maxViolations = options.maxViolations ?? 200;
  const maxLines = options.maxLines ?? 20_000;
  const result: RuleCheckResult = { violations: [], appliedRules: 0, invalidRules: [] };

  if (!isCheckableFile(filePath) || typeof content !== "string" || content.length === 0) return result;

  const language = languageForFile(filePath);
  const applicable = rules.filter((rule) => rule.enabled !== false && ruleAppliesTo(rule, language));

  const compiled: Array<{ rule: RuleLike; regex: RegExp; fileLevel: boolean }> = [];
  for (const rule of applicable) {
    const hasPattern = typeof rule.pattern === "string" && rule.pattern.trim().length > 0;
    if (!hasPattern) continue;
    const regex = compileRulePattern(rule);
    if (!regex) {
      result.invalidRules.push(rule.id);
      continue;
    }
    compiled.push({ rule, regex, fileLevel: isFileLevelRule(rule) });
  }
  result.appliedRules = compiled.length;
  if (compiled.length === 0) return result;

  const lines = content.split(/\r?\n/);
  const limit = Math.min(lines.length, maxLines);

  // 全文级规则：对开头几行整体判断，模式命中即合格。
  const headLines = lines.slice(0, 3);
  for (const { rule, regex, fileLevel } of compiled) {
    if (!fileLevel) continue;
    regex.lastIndex = 0;
    if (regex.test(headLines.join("\n"))) continue;
    result.violations.push({
      ruleId: rule.id,
      ruleName: rule.name,
      severity: rule.severity,
      line: 1,
      column: 1,
      excerpt: clip(headLines[0] ?? "", 200),
      message: rule.description,
    });
  }

  for (let index = 0; index < limit; index += 1) {
    const line = lines[index]!;
    if (!line) continue;
    for (const { rule, regex, fileLevel } of compiled) {
      if (fileLevel) continue;
      // 逐行匹配：行号可直接给出，用户能跳到出错位置。
      regex.lastIndex = 0;
      const match = regex.exec(line);
      if (!match) continue;
      result.violations.push({
        ruleId: rule.id,
        ruleName: rule.name,
        severity: rule.severity,
        line: index + 1,
        column: (match.index ?? 0) + 1,
        excerpt: clip(line, 200),
        message: rule.description,
      });
      if (result.violations.length >= maxViolations) return result;
    }
  }
  return result;
}

/** 是否有达到阻断级别的违规（默认只拦 error）。 */
export function hasBlockingViolation(
  violations: RuleViolation[],
  threshold = "error",
): boolean {
  const min = SEVERITY_ORDER[threshold] ?? 3;
  return violations.some((violation) => (SEVERITY_ORDER[violation.severity] ?? 0) >= min);
}

/** 把违规压成一行人话，用于工具调用被拦截时的 reason。 */
export function summarizeViolations(violations: RuleViolation[], max = 3): string {
  const top = violations.slice(0, max);
  const parts = top.map((v) => `第 ${v.line} 行 ${v.ruleName}（${v.severity}）`);
  const rest = violations.length - top.length;
  return rest > 0 ? `${parts.join("；")}；另有 ${rest} 处` : parts.join("；");
}
