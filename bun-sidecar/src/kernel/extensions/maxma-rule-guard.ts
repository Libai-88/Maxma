/**
 * kernel/extensions/maxma-rule-guard.ts — 质量规则的真实拦截（写入前）。
 *
 * ## 为什么是「写入前」而不是「事后自检」
 *
 * 事后自检只能告诉用户「已经写坏了」。规则页承诺的是「命中即拦截」，
 * 所以这里挂在官方 `tool_call` 钩子上：在工具开跑之前检查即将写入的内容，
 * 有 error 级违规就 block，工具根本不会执行——不会留下半截坏代码。
 *
 * ## 只拦 error，warning/info 放行
 *
 * 阻断必须克制：一个 warning 就拦下会让 Agent 寸步难行，用户最终会关掉
 * 整个功能。所以默认阈值是 error；用户可以在规则页把某条规则降级。
 *
 * ## 与路径策略的关系
 *
 * 路径策略（maxma-path-policy）管「能不能碰这个路径」，这里管「内容质量」。
 * 两者都是 tool_call 钩子，顺序无关：任一 block 都会阻止执行。
 */

import type { ExtensionAPI, InlineExtension, ToolCallEvent, ToolCallEventResult } from "@earendil-works/pi-coding-agent";
import * as path from "node:path";

import { recordToolDenied } from "../agent-audit";

export const MAXMA_RULE_GUARD_EXTENSION_NAME = "maxma-rule-guard";

/** 这些工具的入参里带有「即将写入的完整内容」。 */
const CONTENT_TOOLS = new Set(["write", "write_file"]);

export interface QualityRuleLike {
  id: string;
  name: string;
  description: string;
  language: string;
  severity: string;
  pattern?: string;
  enabled: boolean;
}

interface RuleViolation {
  ruleId: string;
  ruleName: string;
  severity: string;
  line: number;
  column: number;
  excerpt: string;
  message: string;
}

const SEVERITY_ORDER: Record<string, number> = { error: 3, warning: 2, info: 1 };

const LANGUAGE_BY_EXT: Record<string, string> = {
  ".py": "python", ".pyi": "python",
  ".ts": "typescript", ".tsx": "typescript", ".mts": "typescript", ".cts": "typescript",
  ".js": "javascript", ".jsx": "javascript", ".mjs": "javascript", ".cjs": "javascript",
  ".rs": "rust",
  ".sh": "shell", ".bash": "shell", ".zsh": "shell",
};

function languageFor(filePath: string): string {
  const ext = filePath.slice(filePath.lastIndexOf(".")).toLowerCase();
  return LANGUAGE_BY_EXT[ext] ?? "general";
}

function isCheckable(filePath: string): boolean {
  const ext = filePath.slice(filePath.lastIndexOf(".")).toLowerCase();
  return Object.prototype.hasOwnProperty.call(LANGUAGE_BY_EXT, ext);
}

function ruleApplies(rule: QualityRuleLike, language: string): boolean {
  if (!rule.language || rule.language === "general") return true;
  if (rule.language === language) return true;
  // TS 规则同样适用于 JS：坏味道是相通的。
  if (rule.language === "typescript" && language === "javascript") return true;
  return false;
}

/**
 * 从工具入参里取出「路径 + 内容」。
 *
 * write 用 `path`+`content`；write_file 用 `file_path`+`content`。
 * 其他工具（edit/code_apply_patch）是增量替换，拿不到完整文件内容，
 * 强行检查会产生大量假阳性，所以这里只处理整文件写入。
 */
function extractWrite(event: ToolCallEvent): { filePath: string; content: string } | null {
  const input = (event as { input?: Record<string, unknown> }).input ?? {};
  const rawPath = input.path ?? input.file_path ?? input.filePath;
  const content = input.content;
  if (typeof rawPath !== "string" || !rawPath.trim()) return null;
  if (typeof content !== "string") return null;
  return { filePath: rawPath, content };
}

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

/**
 * 需要「全文级」判断的规则 ID。
 *
 * 这类规则要求的是「文件开头必须出现某个东西」（如 set -euo pipefail），
 * 逐行匹配无法表达，而且会污染每一行。
 *
 * 只认显式名单，不靠正则形态猜：`(?!…)` 这种负向断言单独使用时
 * 「命中即合格」的语义会反过来，猜法只会制造混乱。
 */
const FILE_LEVEL_RULE_IDS = new Set(["sh-set-flags"]);

function isFileLevelRule(rule: QualityRuleLike): boolean {
  return FILE_LEVEL_RULE_IDS.has(rule.id);
}

/** 对即将写入的内容跑规则，返回达到阈值的违规。 */
export function checkWriteContent(
  filePath: string,
  content: string,
  rules: QualityRuleLike[],
  threshold = "error",
): RuleViolation[] {
  if (!isCheckable(filePath) || !content) return [];
  const language = languageFor(filePath);
  const minSeverity = SEVERITY_ORDER[threshold] ?? 3;

  const compiled: Array<{ rule: QualityRuleLike; regex: RegExp; fileLevel: boolean }> = [];
  for (const rule of rules) {
    if (rule.enabled === false) continue;
    if (!ruleApplies(rule, language)) continue;
    const raw = typeof rule.pattern === "string" ? rule.pattern.trim() : "";
    if (!raw) continue;
    try {
      compiled.push({ rule, regex: new RegExp(raw), fileLevel: isFileLevelRule(rule) });
    } catch {
      // 坏正则跳过：一条规则写错不该让整个写入流程失败。
    }
  }
  if (compiled.length === 0) return [];

  const violations: RuleViolation[] = [];
  const lines = content.split(/\r?\n/);

  // 全文级规则：只看前 3 行（允许 shebang + 空行 + 一行注释）。
  // 语义是「这里应该出现某个东西」：模式命中 = 合格，不命中 = 违规。
  const fileLevelLines = lines.slice(0, 3);
  for (const { rule, regex, fileLevel } of compiled) {
    if (!fileLevel) continue;
    if ((SEVERITY_ORDER[rule.severity] ?? 0) < minSeverity) continue;
    const joined = fileLevelLines.join("\n");
    regex.lastIndex = 0;
    if (regex.test(joined)) continue;
    violations.push({
      ruleId: rule.id,
      ruleName: rule.name,
      severity: rule.severity,
      line: 1,
      column: 1,
      excerpt: clip(fileLevelLines[0] ?? "", 200),
      message: rule.description,
    });
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (!line) continue;
    for (const { rule, regex, fileLevel } of compiled) {
      if (fileLevel) continue;
      regex.lastIndex = 0;
      const match = regex.exec(line);
      if (!match) continue;
      if ((SEVERITY_ORDER[rule.severity] ?? 0) < minSeverity) continue;
      violations.push({
        ruleId: rule.id,
        ruleName: rule.name,
        severity: rule.severity,
        line: index + 1,
        column: (match.index ?? 0) + 1,
        excerpt: clip(line, 200),
        message: rule.description,
      });
      if (violations.length >= 50) return violations;
    }
  }
  return violations;
}

function summarize(violations: RuleViolation[], max = 3): string {
  const top = violations.slice(0, max).map((v) => `第 ${v.line} 行「${v.ruleName}」`);
  const rest = violations.length - Math.min(max, violations.length);
  return rest > 0 ? `${top.join("；")}；另有 ${rest} 处` : top.join("；");
}

/**
 * 创建规则拦截扩展。
 *
 * `loadRules` 每次调用都重新读：用户在规则页改了规则应当立刻生效，
 * 不能等到重启。读盘开销由调用方（readAllRules）自己缓存。
 */
export function createMaxmaRuleGuardExtension(
  loadRules: () => Promise<QualityRuleLike[]>,
  shellRoot: string,
  sessionId = "unknown",
): InlineExtension {
  return {
    name: MAXMA_RULE_GUARD_EXTENSION_NAME,
    factory: (pi: ExtensionAPI) => {
      pi.on("tool_call", async (event: ToolCallEvent): Promise<ToolCallEventResult | undefined> => {
        const name = event.toolName.toLowerCase();
        if (!CONTENT_TOOLS.has(name)) return undefined;

        const write = extractWrite(event);
        if (!write) return undefined;

        let rules: QualityRuleLike[];
        try {
          rules = await loadRules();
        } catch {
          // 规则读不到时不阻断：规则是增强项，读盘失败不该让 Agent 无法工作。
          return undefined;
        }
        if (rules.length === 0) return undefined;

        const violations = checkWriteContent(write.filePath, write.content, rules);
        if (violations.length === 0) return undefined;

        const absolute = path.resolve(shellRoot, write.filePath);
        const reason = [
          `写入被质量规则拦截：${summarize(violations)}`,
          `文件 ${path.relative(shellRoot, absolute) || write.filePath}`,
          `这些规则在「规则」页标为 error 级；请按规则修正内容后重试，或由用户在规则页停用该规则。`,
        ].join("；");

        recordToolDenied({
          sessionId,
          toolName: event.toolName,
          toolCallId: typeof event.toolCallId === "string" ? event.toolCallId : undefined,
          args: (event as { input?: Record<string, unknown> }).input ?? {},
          reason,
        });
        return { block: true, reason };
      });
    },
  };
}

/** 供测试：确认哪些文件类型参与内容检查。 */
export function isCheckableFileForTest(filePath: string): boolean {
  return isCheckable(filePath);
}
