/**
 * tools/apply-patch.ts — Codex `apply_patch` JSON 兼容工具（{ patch: string }）。
 *
 * Grammar semantics Ported/adapted from openai/codex (Apache-2.0) `apply_patch.lark`；
 * 执行层复用本仓库 `patch.ts` 的 resolveInside（符号链接防逃逸）与 writeAtomic（临时文件 rename），
 * 全量内存预演成功后才落盘，任一文件写失败按内存备份回滚（不做半截补丁）。
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { textResult, type MaxmaToolDescriptor, type MaxmaToolResult } from "./descriptor";
import { resolveInside, writeAtomic } from "./patch";
import { applyHunksToLines, parseCodexPatch, PatchParseError, type PatchOp } from "./patch-parser";

interface PlannedFile {
  abs: string;
  rel: string;
  kind: "A" | "M" | "D";
  existed: boolean;
  oldText: string | null;
  newText: string | null;
  added: number;
  removed: number;
}

const MAX_PATCH_BYTES = 2 * 1024 * 1024;
const MAX_OPS = 50;

function countLines(s: string): number {
  if (!s) return 0;
  return s.replace(/\n$/, "").split("\n").length;
}

export function applyPatchOpsToDisk(cwd: string, ops: PatchOp[]): { ok: true; summary: string; files: PlannedFile[] } {
  // 1) 全量预检 + 内存预演（同路径多操作按顺序在内存态上叠加）
  const planned = new Map<string, PlannedFile>();
  for (const op of ops) {
    const abs = resolveInside(cwd, op.path);
    const rel = path.relative(path.resolve(cwd), abs).split(path.sep).join("/");
    const prev = planned.get(abs);
    const currentExisted = prev ? prev.newText !== null : fs.existsSync(abs);
    const currentText = prev ? prev.newText : (currentExisted ? fs.readFileSync(abs, "utf8") : null);

    if (op.type === "add") {
      if (currentExisted) throw new Error(`Add File 目标已存在，拒绝覆盖：${rel}（如需修改请用 Update File）`);
      const text = op.contentLines.join("\n") + "\n";
      planned.set(abs, { abs, rel, kind: "A", existed: false, oldText: null, newText: text, added: op.contentLines.length, removed: 0 });
    } else if (op.type === "delete") {
      if (!currentExisted || currentText === null) throw new Error(`Delete File 目标不存在：${rel}`);
      planned.set(abs, { abs, rel, kind: "D", existed: true, oldText: currentText, newText: null, added: 0, removed: countLines(currentText) });
    } else {
      if (!currentExisted || currentText === null) throw new Error(`Update File 目标不存在：${rel}`);
      const r = applyHunksToLines(currentText, op.hunks, rel);
      if (!op.moveTo) {
        planned.set(abs, { abs, rel, kind: prev ? prev.kind : "M", existed: currentExisted, oldText: prev ? prev.oldText : currentText, newText: r.text, added: (prev?.added ?? 0) + r.added, removed: (prev?.removed ?? 0) + r.removed });
      } else {
        const moveAbs = resolveInside(cwd, op.moveTo);
        const moveRel = path.relative(path.resolve(cwd), moveAbs).split(path.sep).join("/");
        const targetPrev = planned.get(moveAbs);
        const targetExists = targetPrev ? targetPrev.newText !== null : fs.existsSync(moveAbs);
        if (targetExists) throw new Error(`Move to 目标已存在，拒绝覆盖：${moveRel}`);
        // 原路径标记删除，新路径写入更新后的文本
        planned.set(abs, { abs, rel, kind: "D", existed: true, oldText: currentText, newText: null, added: 0, removed: 0 });
        planned.set(moveAbs, { abs: moveAbs, rel: moveRel, kind: "A", existed: false, oldText: null, newText: r.text, added: r.added, removed: r.removed });
      }
    }
  }

  const files = [...planned.values()].filter((f) => !(f.existed && f.newText === f.oldText));
  // 2) 原子写入 + 内存备份回滚（先写改动/新建，最后处理删除；失败全部恢复）
  const backups: Array<{ abs: string; existed: boolean; text: string | null }> = files.map((f) => ({ abs: f.abs, existed: f.existed, text: f.oldText }));
  try {
    for (const f of files) {
      if (f.kind === "D" && f.newText === null) {
        if (fs.existsSync(f.abs)) fs.rmSync(f.abs);
      } else if (f.newText !== null) {
        writeAtomic(f.abs, f.newText);
      }
    }
  } catch (err) {
    for (const b of backups.reverse()) {
      try {
        if (b.existed && b.text !== null) writeAtomic(b.abs, b.text);
        else if (!b.existed && fs.existsSync(b.abs)) fs.rmSync(b.abs, { force: true });
      } catch { /* best effort */ }
    }
    throw new Error(`补丁写入失败，已回滚所有文件：${err instanceof Error ? err.message : String(err)}`);
  }

  const lines = files.map((f) => f.kind === "A" ? `A ${f.rel} (+${f.added})` : f.kind === "D" ? `D ${f.rel} (-${f.removed})` : `M ${f.rel} (+${f.added}/-${f.removed})`);
  const totalAdd = files.reduce((n, f) => n + f.added, 0);
  const totalDel = files.reduce((n, f) => n + f.removed, 0);
  const summary = `补丁已应用：${files.length} 个文件变更（+${totalAdd}/-${totalDel}）\n${lines.join("\n")}`;
  return { ok: true, summary, files };
}

export function codexApplyPatchTool(cwd: string): MaxmaToolDescriptor {
  return {
    name: "apply_patch",
    label: "Codex 补丁编辑",
    description: "应用 Codex 格式补丁批量改文件。格式：*** Begin Patch → *** Add File: 路径（+行）/ *** Update File: 路径（@@ 上下文，空格保留 -删 +增）/ *** Delete File: 路径 → *** End Patch。多匹配上下文会拒绝并给行号。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["patch"],
      properties: {
        patch: { type: "string", description: "*** Begin Patch 到 *** End Patch 的补丁文本" },
      },
    },
    approval: "write",
    resultBudget: { maxChars: 8000 },
    async execute(_toolCallId, params): Promise<MaxmaToolResult> {
      const patchText = typeof params.patch === "string" ? params.patch : "";
      if (!patchText.trim()) return textResult("patch 必须是非空补丁字符串。", { ok: false, code: "INVALID_ARGS" });
      if (Buffer.byteLength(patchText, "utf8") > MAX_PATCH_BYTES) return textResult("补丁超过 2MB 上限。", { ok: false, code: "PATCH_TOO_LARGE" });
      let ops: PatchOp[];
      try {
        ops = parseCodexPatch(patchText);
        if (ops.length > MAX_OPS) return textResult(`单次补丁最多 ${MAX_OPS} 个文件操作。`, { ok: false, code: "TOO_MANY_OPS" });
      } catch (err) {
        const msg = err instanceof PatchParseError ? err.message : (err instanceof Error ? err.message : String(err));
        return textResult(`补丁解析失败，未修改任何文件：${msg}`, { ok: false, code: "PATCH_PARSE_ERROR" });
      }
      try {
        const r = applyPatchOpsToDisk(cwd, ops);
        return textResult(r.summary, { ok: true, files: r.files.map((f) => ({ path: f.rel, kind: f.kind, added: f.added, removed: f.removed })) });
      } catch (err) {
        return textResult(`补丁应用失败：${err instanceof Error ? err.message : String(err)}`, { ok: false, code: "PATCH_APPLY_ERROR" });
      }
    },
  };
}
