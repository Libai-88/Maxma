#!/usr/bin/env node
/**
 * scripts/gen-capabilities.ts — 从代码生成「产品能力清单」给提示词用。
 *
 * ## 为什么需要它
 *
 * `config/personas/MAXMA.md` 曾手写「没有调度器/定时任务，也没有内置浏览器」，
 * 而代码里两者都存在（`BrowserPane` + `/api/cowork/schedules`）。模型据此主动
 * 告诉用户「没有这个功能」——提示词里的事实一旦与代码脱节，就变成用户能直接
 * 撞见的错误行为，而不是文案问题。
 *
 * 所以能力清单**不再手写**：从唯一的代码事实源生成。
 *   - 工作台面板：`web/src/components/workbench/panes.ts` 的 pane 注册表
 *   - 工具：`bun-sidecar/src/kernel/pi-contract.ts` 的工具常量
 *
 * ## 为什么生成到 kernel 而不是让 kernel import 前端
 *
 * `engine-boundary` 纪律禁止 kernel 依赖前端源码（前端会 import 引擎类型，
 * 反向依赖会成环）。所以这里用**文本解析**读出前端的面板表，写成 kernel 侧
 * 的一个纯常量文件，再由 `persona-prompt.ts` 拼进系统提示。
 *
 * ## 漂移守卫
 *
 * `bun-sidecar/tests/capabilities.test.ts` 会重新跑本脚本的逻辑并与生成文件比对：
 * 改了 `panes.ts` 却忘了重新生成 → 测试红。这比「记得手动更新文档」可靠。
 *
 * 用法：node scripts/gen-capabilities.ts
 *       node scripts/gen-capabilities.ts --check   # 只校验，不写（测试用）
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PANES = path.join(ROOT, "web/src/components/workbench/panes.ts");
const CONTRACT = path.join(ROOT, "bun-sidecar/src/kernel/pi-contract.ts");
const OUT = path.join(ROOT, "bun-sidecar/src/kernel/capabilities.generated.ts");

const CHECK = process.argv.includes("--check");

export interface PaneCapability {
  id: string;
  label: string;
  group: string;
  summary: string;
}

/** 从 pane 注册表文本里抽出每个面板的 id/label/group/summary。 */
export function parsePanes(text: string): PaneCapability[] {
  const out: PaneCapability[] = [];
  // 每个 pane 条目形如：{ id: 'browser', label: '浏览器', group: 'browse', summary: '...', ...
  const re = /\{\s*id:\s*'([^']+)',\s*label:\s*'([^']+)',\s*group:\s*'([^']+)',\s*summary:\s*'([^']*)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    out.push({ id: m[1]!, label: m[2]!, group: m[3]!, summary: m[4]! });
  }
  return out;
}

/** 从契约文件里抽出数组常量的字符串项。 */
export function parseStringArray(text: string, constName: string): string[] {
  const start = text.indexOf(`export const ${constName} = [`);
  if (start < 0) return [];
  const end = text.indexOf("] as const", start);
  if (end < 0) return [];
  const body = text.slice(start, end);
  return [...body.matchAll(/"([^"]+)"/g)].map((x) => x[1]!);
}

export function buildGeneratedSource(): string {
  const panes = parsePanes(fs.readFileSync(PANES, "utf8"));
  const contract = fs.readFileSync(CONTRACT, "utf8");
  const custom = parseStringArray(contract, "MAXMA_CUSTOM_TOOLS");
  const builtin = parseStringArray(contract, "PI_BUILTIN_TOOLS");
  const enabled = parseStringArray(contract, "MAXMA_ENABLED_DEFAULT_TOOLS");
  const conditional = parseStringArray(contract, "MAXMA_CONDITIONAL_TOOLS");
  const extras = parseStringArray(contract, "MAXMA_ENGINE_TOOL_EXTRAS");

  if (panes.length === 0) throw new Error("panes.ts 里没解析到任何面板——选择器形状变了？");
  if (custom.length === 0) throw new Error("pi-contract.ts 里没解析到 MAXMA_CUSTOM_TOOLS");

  const paneLines = panes
    .map((p) => `  { id: ${JSON.stringify(p.id)}, label: ${JSON.stringify(p.label)}, group: ${JSON.stringify(p.group)}, summary: ${JSON.stringify(p.summary)} },`)
    .join("\n");
  const toolLines = (arr: string[]) => arr.map((t) => `  ${JSON.stringify(t)},`).join("\n");

  return `/**
 * kernel/capabilities.generated.ts — 由 scripts/gen-capabilities.ts 生成，请勿手改。
 *
 * 数据源：
 *   web/src/components/workbench/panes.ts        （工作台面板）
 *   bun-sidecar/src/kernel/pi-contract.ts        （工具常量）
 *
 * 改这两个源后运行 \`node scripts/gen-capabilities.ts\`。
 * bun-sidecar/tests/capabilities.test.ts 会校验本文件与源一致，漂移即红。
 */

export interface GeneratedPane {
  id: string;
  label: string;
  group: string;
  summary: string;
}

/** 工作台面板（右侧可打开的能力面板）。 */
export const GENERATED_PANES: readonly GeneratedPane[] = [
${paneLines}
] as const;

/** 默认启用的引擎内置工具。 */
export const GENERATED_ENABLED_TOOLS: readonly string[] = [
${toolLines(enabled)}
] as const;

/** Maxma 自定义工具（按需注册）。 */
export const GENERATED_CUSTOM_TOOLS: readonly string[] = [
${toolLines(custom)}
] as const;

/** 条件装配的工具（面板/开关开启时才出现）。 */
export const GENERATED_CONDITIONAL_TOOLS: readonly string[] = [
${toolLines(conditional)}
] as const;

/** 引擎内建的工具型扩展点。 */
export const GENERATED_EXTRA_TOOLS: readonly string[] = [
${toolLines(extras)}
] as const;

/** 引擎提供但默认不启用的内置工具（如 powershell）。 */
export const GENERATED_DISABLED_BUILTINS: readonly string[] = [
${toolLines(builtin.filter((t) => !enabled.includes(t)))}
] as const;
`;
}

const source = buildGeneratedSource();

if (CHECK) {
  const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, "utf8") : "";
  if (current !== source) {
    console.error("✗ capabilities.generated.ts 与源不一致，请运行：node scripts/gen-capabilities.ts");
    process.exit(1);
  }
  console.log("✓ capabilities.generated.ts 与源一致");
  process.exit(0);
}

fs.writeFileSync(OUT, source, "utf8");
const panes = parsePanes(fs.readFileSync(PANES, "utf8"));
console.log(`✓ 已生成 ${path.relative(ROOT, OUT)}（${panes.length} 个面板）`);
