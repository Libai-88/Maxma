/**
 * tools/remember-memory.ts — remember_memory（MEM-1：三层写入）。
 *
 * 写路径要点（历史修复，勿回退）：
 *   - MEMORY-WRITE-RACE-001：写入前重读合并，缩小与后端并发读改写的丢更新窗口；
 *   - 原子写：临时文件 + rename（直接截断写在崩溃/交错时会损坏 YAML）；
 *   - 去重：同层相同 description 跳过。
 *
 * scope：
 *   persona（默认）→ config/personas/memory.yaml
 *   project       → <data>/memory/projects/<key>.yaml
 *   session       → <data>/memory/sessions/<key>.jsonl（追加事件）
 */

import * as path from "node:path";
import * as fs from "node:fs/promises";
import type { MaxmaToolDescriptor } from "./descriptor";
import { memoryReceipt, type MemoryReceiptContext } from "./memory-receipt";
import { readDoc, safeKey, shortHash, writeDoc } from "./memory-doc";
import { memoryFilePath, projectMemoryDir, sessionMemoryDir, localTimestamp } from "./memory";

function hasDuplicate(document: Record<string, unknown>, content: string): boolean {
  for (const value of Object.values(document)) {
    if (value && typeof value === "object" && (value as { description?: unknown }).description === content) return true;
  }
  return false;
}

const rememberSchema = {
  type: "object",
  properties: {
    content: {
      type: "string",
      description: "记忆内容",
    },
    category: {
      type: "string",
      description: "分类",
    },
    scope: {
      type: "string",
      enum: ["persona", "project", "session"],
      description: "人格(默认)/项目/会话",
    },
    key: {
      type: "string",
      description: "project/session 层必填",
    },
  },
  required: ["content"],
  additionalProperties: false,
} as const;

export function registerRememberMemoryTool(context?: MemoryReceiptContext): MaxmaToolDescriptor {
  return {
    name: "remember_memory",
    label: "记住记忆",
    description:
      "用户明确要求记住某事实、偏好或信息时持久化；默认人格长期记忆，scope=project/session 需 key。",
    parameters: rememberSchema as unknown as MaxmaToolDescriptor["parameters"],
    approval: "write",
    async execute(
      _toolCallId: string,
      params: { content: string; category?: string; scope?: string; key?: string },
    ) {
      const content = (params.content ?? "").trim();
      const category = (params.category ?? "").trim() || "其他";
      const scope = params.scope === "project" || params.scope === "session" ? params.scope : "persona";
      if (!content) {
        return { content: [{ type: "text", text: "记忆内容为空，未写入。" }], details: { stored: false, reason: "empty" } };
      }

      const id = shortHash(`${scope}:${content}`);
      const entry = { description: content, history: [], latest_update_time: localTimestamp(), theme: category };

      if (scope === "session") {
        const key = safeKey(params.key, "会话 key");
        const file = path.join(sessionMemoryDir(), `${key}.jsonl`);
        await fs.mkdir(path.dirname(file), { recursive: true });
        const existing = await fs.readFile(file, "utf8").catch(() => "");
        if (existing.includes(`"content":${JSON.stringify(content)}`)) {
          return { content: [{ type: "text", text: "该会话事件已存在,跳过重复写入。" }], details: { stored: false, reason: "duplicate" } };
        }
        await fs.appendFile(file, `${JSON.stringify({ id, content, category, updatedAt: localTimestamp() })}\n`, "utf8");
        return { content: [{ type: "text", text: `已记住（会话 ${key}）: ${content}` }], details: { stored: true, id, scope, key, ...memoryReceipt(context, { id, description: content, category, scope, source: key }) } };
      }

      if (scope === "project") {
        const key = safeKey(params.key, "项目 key");
        const file = path.join(projectMemoryDir(), `${key}.yaml`);
        const doc = await readDoc(file);
        if (hasDuplicate(doc, content)) {
          return { content: [{ type: "text", text: "该项目知识已存在,跳过重复写入。" }], details: { stored: false, reason: "duplicate" } };
        }
        const fresh = await readDoc(file);
        if (hasDuplicate(fresh, content)) {
          return { content: [{ type: "text", text: "该项目知识已存在,跳过重复写入。" }], details: { stored: false, reason: "duplicate" } };
        }
        fresh[id] = entry;
        await writeDoc(file, fresh);
        return { content: [{ type: "text", text: `已记住（项目 ${key}）: ${content}` }], details: { stored: true, id, scope, key, ...memoryReceipt(context, { id, description: content, category, scope, source: key }) } };
      }

      const file = memoryFilePath();
      const doc = await readDoc(file);
      if (hasDuplicate(doc, content)) {
        return { content: [{ type: "text", text: "该记忆已存在,跳过重复写入。" }], details: { stored: false, reason: "duplicate" } };
      }
      // MEMORY-WRITE-RACE-001：写入前重读一次再合并。
      const fresh = await readDoc(file);
      if (hasDuplicate(fresh, content)) {
        return { content: [{ type: "text", text: "该记忆已存在,跳过重复写入。" }], details: { stored: false, reason: "duplicate" } };
      }
      fresh[id] = entry;
      await writeDoc(file, fresh);
      return { content: [{ type: "text", text: `已记住: ${content}` }], details: { stored: true, id, scope, ...memoryReceipt(context, { id, description: content, category, scope }) } };
    },
  };
}
