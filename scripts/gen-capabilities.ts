#!/usr/bin/env node
/**
 * scripts/gen-capabilities.ts — 从统一能力注册表与工具契约生成跨端能力清单。
 *
 * 数据源：
 *   - 工作台面板：bun-sidecar/src/kernel/capability-registry.ts 的 CAPABILITY_PANES
 *   - 工具契约数组：bun-sidecar/src/kernel/pi-contract.ts
 *   - deferred 工具集合：注册表 CUSTOM_TOOL_SPECS 的 deferred 标记
 *
 * 产物（改源后运行 `node scripts/gen-capabilities.ts` 重新生成）：
 *   - bun-sidecar/src/kernel/capabilities.generated.ts
 *   - web/src/components/workbench/panes.generated.ts（纯元数据，供 Web 绑定 icon/load）
 *
 * 漂移守卫：`node scripts/gen-capabilities.ts --check`（CI 与 capabilities.test.ts 调用）。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { CAPABILITY_PANES, DEFERRED_TOOL_NAMES } from "../bun-sidecar/src/kernel/capability-registry.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONTRACT = path.join(ROOT, "bun-sidecar/src/kernel/pi-contract.ts");
const OUT = path.join(ROOT, "bun-sidecar/src/kernel/capabilities.generated.ts");
const WEB_OUT = path.join(ROOT, "web/src/components/workbench/panes.generated.ts");
const CHECK = process.argv.includes("--check");

export function parseStringArray(text: string, constName: string): string[] {
  const start = text.indexOf(`export const ${constName} = [`);
  if (start < 0) return [];
  const end = text.indexOf("] as const", start);
  if (end < 0) return [];
  return [...text.slice(start, end).matchAll(/"([^"]+)"/g)].map((x) => x[1]!);
}

export function buildGeneratedSource(): string {
  const contract = fs.readFileSync(CONTRACT, "utf8");
  const custom = parseStringArray(contract, "MAXMA_CUSTOM_TOOLS");
  const builtin = parseStringArray(contract, "PI_BUILTIN_TOOLS");
  const enabled = parseStringArray(contract, "MAXMA_ENABLED_DEFAULT_TOOLS");
  const conditional = parseStringArray(contract, "MAXMA_CONDITIONAL_TOOLS");
  const extras = parseStringArray(contract, "MAXMA_ENGINE_TOOL_EXTRAS");
  if (!custom.length) throw new Error("pi-contract.ts 里没解析到 MAXMA_CUSTOM_TOOLS");

  const paneLines = CAPABILITY_PANES
    .map((p) => `  { id: ${JSON.stringify(p.id)}, label: ${JSON.stringify(p.label)}, group: ${JSON.stringify(p.group)}, summary: ${JSON.stringify(p.summary)} },`)
    .join("\n");
  const toolLines = (arr: readonly string[]) => arr.map((t) => `  ${JSON.stringify(t)},`).join("\n");

  return `/**
 * kernel/capabilities.generated.ts — 由 scripts/gen-capabilities.ts 生成，请勿手改。
 *
 * 数据源：
 *   bun-sidecar/src/kernel/capability-registry.ts （统一面板与 deferred 注册表）
 *   bun-sidecar/src/kernel/pi-contract.ts         （工具契约数组）
 *
 * 改源后运行 \`node scripts/gen-capabilities.ts\`；--check 与 capabilities.test.ts 校验漂移。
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

/** Maxma 自定义工具。 */
export const GENERATED_CUSTOM_TOOLS: readonly string[] = [
${toolLines(custom)}
] as const;

/** 按需加载（deferred）的自定义工具。 */
export const GENERATED_DEFERRED_TOOLS: readonly string[] = [
${toolLines(DEFERRED_TOOL_NAMES)}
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

export function buildWebPanesSource(): string {
  const rows = CAPABILITY_PANES.map((p) =>
    `  { id: ${JSON.stringify(p.id)}, label: ${JSON.stringify(p.label)}, group: ${JSON.stringify(p.group)}, summary: ${JSON.stringify(p.summary)}, requires: ${JSON.stringify(p.requires)}, keepAlive: ${p.keepAlive}, popout: ${p.popout}, bodyClassName: ${JSON.stringify(p.bodyClassName)} },`
  ).join("\n");
  return `/**
 * 由 scripts/gen-capabilities.ts 从 capability-registry.ts 生成，请勿手改。
 * 只包含纯元数据；组件图标与动态 import loader 在 panes.ts 按 id 绑定。
 */
export const WORKBENCH_PANE_DATA = [
${rows}
] as const;
`;
}

const source = buildGeneratedSource();
const webSource = buildWebPanesSource();

if (CHECK) {
  const norm = (s: string) => s.replace(/\r\n/g, "\n");
  const current = fs.existsSync(OUT) ? norm(fs.readFileSync(OUT, "utf8")) : "";
  const webCurrent = fs.existsSync(WEB_OUT) ? norm(fs.readFileSync(WEB_OUT, "utf8")) : "";
  if (current !== source || webCurrent !== webSource) {
    console.error("✗ 能力生成文件与统一注册表不一致，请运行：node scripts/gen-capabilities.ts");
    process.exit(1);
  }
  console.log("✓ capabilities.generated.ts 与 panes.generated.ts 均与源一致");
  process.exit(0);
}

fs.writeFileSync(OUT, source, "utf8");
fs.writeFileSync(WEB_OUT, webSource, "utf8");
console.log(`✓ 已生成 ${path.relative(ROOT, OUT)} 与 ${path.relative(ROOT, WEB_OUT)}（${CAPABILITY_PANES.length} 个面板）`);
