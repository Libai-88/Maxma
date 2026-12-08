/**
 * tools/memory-doc.ts — 记忆 YAML 文档的读写原语。
 *
 * 从 `merge-memory.ts` 与 `remember-memory.ts` 各抽一份**逐字相同**的实现
 * （两份 `readDoc` / `writeDoc` / `shortHash` / `safeKey`）。原子写与 id 格式
 * 属于跨工具的一致性约束，分两份就迟早漂移：
 *   - `writeDoc` 必须走「临时文件 + rename」，直接截断写在崩溃或并发交错时
 *     会把 memory.yaml 写坏（MEMORY-WRITE-RACE-001 的历史修复）；
 *   - `shortHash` 是 FNV-1a 32 位 → 8 位十六进制，与既有 memory.yaml 的 id
 *     格式绑定，换算法等于让旧 id 全部失配。
 */

import * as path from "node:path";
import * as fs from "node:fs/promises";

/** Bun.YAML 通过 globalThis 访问，避免依赖 @types/bun。 */
const bunYaml = (
  globalThis as typeof globalThis & {
    Bun: { YAML: { parse(text: string): unknown; stringify(value: unknown): string } };
  }
).Bun.YAML;

/** 读一个 YAML 记忆文档；文件不存在或解析失败时返回空对象。 */
export async function readDoc(file: string): Promise<Record<string, unknown>> {
  try {
    const raw = await fs.readFile(file, "utf8");
    const parsed = bunYaml.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch { /* 不存在或不可读，按空文档处理 */ }
  return {};
}

/** 原子写：临时文件 + rename；失败时清掉临时文件再抛出。 */
export async function writeDoc(file: string, document: Record<string, unknown>): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, bunYaml.stringify(document), "utf8");
  try {
    await fs.rename(tmp, file);
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

/** FNV-1a 32-bit → 8 位十六进制，与 Maxma memory.yaml 的 id 格式一致。 */
export function shortHash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** 校验并返回一个可安全用作 YAML 键 / 路径段的字符串。 */
export function safeKey(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9._-]{1,80}$/.test(value.trim())) {
    throw new Error(`${label} 只允许字母数字 . _ -（最多 80 字符）`);
  }
  return value.trim();
}
