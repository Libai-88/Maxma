/**
 * tools/patch-parser.ts — Codex `apply_patch` 补丁格式解析与纯函数匹配执行（不触碰文件系统）。
 *
 * Patch grammar and matching semantics adapted from openai/codex (Apache-2.0):
 * `codex-rs/core/assets/tools/apply_patch.lark` 与 `apply_patch` handler 的 seek_sequence 思路；
 * 本实现补充「精确匹配多候选拒绝 + 空白/缩进归一模糊匹配仅唯一命中应用 + 路径防越界」安全约束。
 */

export interface PatchHunkLine {
  kind: "context" | "del" | "add";
  text: string;
}

export interface PatchHunk {
  hint: string;
  lines: PatchHunkLine[];
  eofHint: boolean;
  lineNo: number;
}

export type PatchOp =
  | { type: "add"; path: string; contentLines: string[]; lineNo: number }
  | { type: "delete"; path: string; lineNo: number }
  | { type: "update"; path: string; moveTo?: string; hunks: PatchHunk[]; lineNo: number };

export class PatchParseError extends Error {
  constructor(message: string, readonly lineNo?: number) {
    super(lineNo !== undefined ? `补丁第 ${lineNo} 行：${message}` : message);
    this.name = "PatchParseError";
  }
}

/** 补丁路径校验：只接受工作区内相对路径，拒绝盘符/UNC/.. 段与 .git 目录。 */
export function validatePatchPath(raw: string, lineNo?: number): string {
  const t = raw.trim();
  if (!t) throw new PatchParseError("文件路径不能为空", lineNo);
  if (/[\x00-\x1f]/.test(t)) throw new PatchParseError("文件路径包含控制字符", lineNo);
  if (/^[A-Za-z]:/.test(t) || t.startsWith("/") || t.startsWith("\\")) {
    throw new PatchParseError(`只接受相对路径，拒绝绝对路径/UNC：${t}`, lineNo);
  }
  const parts = t.replace(/\\/g, "/").split("/").filter((s) => s.length > 0 && s !== ".");
  if (parts.length === 0 || parts.some((s) => s === "..")) {
    throw new PatchParseError(`路径越界或含 '..' 段：${t}`, lineNo);
  }
  const norm = parts.join("/");
  if (norm === ".git" || norm.startsWith(".git/")) throw new PatchParseError(`禁止通过补丁修改 .git 内部文件：${norm}`, lineNo);
  return norm;
}

function directivePath(line: string, prefix: string): string | null {
  const t = line.trimEnd();
  if (!t.startsWith(prefix)) return null;
  return validatePatchPath(t.slice(prefix.length), undefined);
}

export function parseCodexPatch(input: string): PatchOp[] {
  if (typeof input !== "string" || !input.trim()) throw new PatchParseError("patch 内容不能为空");
  const rawLines = input.replace(/\r\n/g, "\n").split("\n");
  // 去掉末尾完全空白行，但绝不放宽 End Patch 必须存在的要求
  let end = rawLines.length;
  while (end > 0 && rawLines[end - 1]!.trim() === "") end--;
  if (end === 0 || rawLines[0]!.trim() !== "*** Begin Patch") {
    throw new PatchParseError(`补丁首行必须是 "*** Begin Patch"（第 1 行），收到：${(rawLines[0] ?? "").slice(0, 60)}`);
  }
  if (rawLines[end - 1]!.trim() !== "*** End Patch") {
    const endIdx = rawLines.findIndex((l) => l.trim() === "*** End Patch");
    if (endIdx >= 0) throw new PatchParseError(`"*** End Patch" 之后不允许再有内容（第 ${endIdx + 2} 行起）`, endIdx + 2);
    throw new PatchParseError('补丁缺少结束标记 "*** End Patch"，已拒绝（不完整补丁不执行）');
  }

  const ops: PatchOp[] = [];
  let i = 1;
  while (i < end - 1) {
    const line = rawLines[i]!;
    const lineNo = i + 1;
    if (!line.trim()) { i++; continue; }
    if (line.startsWith("*** Add File:")) {
      const p = directivePath(line, "*** Add File:")!;
      i++;
      const contentLines: string[] = [];
      while (i < end - 1) {
        const l = rawLines[i]!;
        if (l.trimStart().startsWith("*** ")) break;
        if (l.startsWith("+")) contentLines.push(l.slice(1));
        else if (l === "") contentLines.push("");
        else throw new PatchParseError(`Add File 内容行需以 '+' 开头，收到：${l.slice(0, 50)}`, i + 1);
        i++;
      }
      ops.push({ type: "add", path: p, contentLines, lineNo });
    } else if (line.startsWith("*** Delete File:")) {
      const p = directivePath(line, "*** Delete File:")!;
      ops.push({ type: "delete", path: p, lineNo });
      i++;
    } else if (line.startsWith("*** Update File:")) {
      const p = directivePath(line, "*** Update File:")!;
      i++;
      let moveTo: string | undefined;
      if (i < end - 1 && rawLines[i]!.trimEnd().startsWith("*** Move to:")) {
        const rawMove = rawLines[i]!.trimEnd().slice("*** Move to:".length);
        moveTo = validatePatchPath(rawMove, i + 1);
        i++;
      }
      const hunks: PatchHunk[] = [];
      let cur: PatchHunk | null = null;
      while (i < end - 1) {
        const l = rawLines[i]!;
        if (l.startsWith("*** ") && !l.trimStart().startsWith("*** End of File")) break;
        if (l.startsWith("@@")) {
          if (cur && cur.lines.length > 0) hunks.push(cur);
          cur = { hint: l.slice(2).trim(), lines: [], eofHint: false, lineNo: i + 1 };
          i++;
          continue;
        }
        if (l.trim() === "*** End of File") {
          if (!cur) cur = { hint: "", lines: [], eofHint: false, lineNo: i + 1 };
          cur.eofHint = true;
          hunks.push(cur);
          cur = null;
          i++;
          continue;
        }
        if (!cur) {
          if (!l.trim()) { i++; continue; }
          cur = { hint: "", lines: [], eofHint: false, lineNo: i + 1 };
        }
        if (l.startsWith(" ")) cur.lines.push({ kind: "context", text: l.slice(1) });
        else if (l.startsWith("-")) cur.lines.push({ kind: "del", text: l.slice(1) });
        else if (l.startsWith("+")) cur.lines.push({ kind: "add", text: l.slice(1) });
        else if (l === "") cur.lines.push({ kind: "context", text: "" });
        else throw new PatchParseError(`Update 块行需以空格/'-'/'+'开头或 @@ 头，收到：${l.slice(0, 50)}`, i + 1);
        i++;
      }
      if (cur && cur.lines.length > 0) hunks.push(cur);
      if (hunks.length === 0) throw new PatchParseError(`Update File 没有任何修改块：${p}`, lineNo);
      ops.push({ type: "update", path: p, moveTo, hunks, lineNo });
    } else {
      throw new PatchParseError(`无法识别的补丁指令：${line.slice(0, 60)}`, lineNo);
    }
  }
  if (ops.length === 0) throw new PatchParseError("补丁内没有任何文件操作（Add/Update/Delete）");
  return ops;
}

function normalizeForFuzzy(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function findSubseqMatches(lines: string[], needle: string[], from: number, normalize: boolean): number[] {
  const out: number[] = [];
  if (needle.length === 0) return [Math.min(Math.max(from, 0), lines.length)];
  const last = lines.length - needle.length;
  for (let i = Math.max(0, from); i <= last; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) {
      const a = normalize ? normalizeForFuzzy(lines[i + j]!) : lines[i + j]!;
      const b = normalize ? normalizeForFuzzy(needle[j]!) : needle[j]!;
      if (a !== b) { ok = false; break; }
    }
    if (ok) out.push(i);
  }
  return out;
}

export interface HunkApplySummary { added: number; removed: number }

/** 对单个文件的行数组按顺序应用全部 hunk（纯函数，失败抛出带候选行号/上下文预览的 Error）。 */
export function applyHunksToLines(source: string, hunks: PatchHunk[], fileLabel: string): { text: string; added: number; removed: number } {
  const crlf = source.includes("\r\n");
  const hadTrailingNl = /\r?\n$/.test(source);
  const body = source.replace(/\r?\n$/, "");
  const lines = body.length === 0 ? [] : body.split(/\r?\n/);
  let cursor = 0;
  let added = 0;
  let removed = 0;

  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi]!;
    const oldSeq = h.lines.filter((l) => l.kind !== "add").map((l) => l.text);
    const newSeq: string[] = [];
    for (const l of h.lines) {
      if (l.kind === "context") newSeq.push(l.text);
      else if (l.kind === "add") { newSeq.push(l.text); added++; }
      else removed++;
    }

    let searchFrom = cursor;
    if (h.hint) {
      const hintText = h.hint.trim();
      let anchor = -1;
      for (let i = Math.max(0, cursor); i < lines.length; i++) {
        if (lines[i]!.trim() === hintText || lines[i]!.includes(hintText)) { anchor = i; break; }
      }
      if (anchor < 0) {
        throw new Error(`${fileLabel} 第 ${hi + 1} 个修改块找不到 @@ 上下文锚点「${hintText}」（从第 ${cursor + 1} 行向后查找）`);
      }
      searchFrom = anchor;
    }

    let pos = -1;
    if (oldSeq.length === 0) {
      pos = h.eofHint ? lines.length : Math.min(searchFrom, lines.length);
    } else {
      const exactAll = findSubseqMatches(lines, oldSeq, 0, false);
      const exactAfter = exactAll.filter((p) => p >= searchFrom);
      let candidates = exactAfter.length > 0 ? exactAfter : exactAll;
      let mode = "精确";
      if (candidates.length === 0) {
        const fuzzyAll = findSubseqMatches(lines, oldSeq, 0, true);
        const fuzzyAfter = fuzzyAll.filter((p) => p >= searchFrom);
        candidates = fuzzyAfter.length > 0 ? fuzzyAfter : fuzzyAll;
        mode = "空白归一模糊";
      }
      if (candidates.length > 1) {
        const nums = candidates.slice(0, 12).map((p) => p + 1).join(", ");
        throw new Error(`${fileLabel} 第 ${hi + 1} 个修改块上下文歧义（${mode}匹配到 ${candidates.length} 处，候选起始行号：${nums}），拒绝盲改；请补充更多上下文行`);
      }
      if (candidates.length === 0) {
        const around = lines.slice(Math.max(0, searchFrom - 1), Math.min(lines.length, searchFrom + 5)).map((l, k) => `${Math.max(0, searchFrom - 1) + k + 1}: ${l}`).join("\n");
        throw new Error(`${fileLabel} 第 ${hi + 1} 个修改块未匹配到上下文（已尝试精确与空白归一模糊匹配）。附近文件内容：\n${around || "(空文件)"}`);
      }
      pos = candidates[0]!;
    }

    lines.splice(pos, oldSeq.length, ...newSeq);
    cursor = pos + newSeq.length;
  }

  const nl = crlf ? "\r\n" : "\n";
  let text = lines.join(nl);
  if ((hadTrailingNl || lines.length > 0) && text.length > 0) text += nl;
  return { text, added, removed };
}
