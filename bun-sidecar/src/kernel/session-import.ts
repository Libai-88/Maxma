/**
 * kernel/session-import.ts — 把导出的 pi JSONL（或裸 entries）重新落成新会话。
 *
 * W6 的结构化恢复入口：不在原会话上“追加”，而是用 `SessionManager.forkFrom`
 * 复制一份完整历史到新会话，保留 entry id / parentId / 分支结构。源文件只在
 * 临时目录存在，`forkFrom` 生成的 header 会被清掉 `parentSession`，避免新会话
 * 指向一个已删除的临时文件。
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { SessionManager, parseSessionEntries } from "@earendil-works/pi-coding-agent";

export interface ImportSessionResult {
  session_id: string;
  session_file: string;
  entry_count: number;
}

export interface ImportSessionOptions {
  /** 目标工作目录；导入的历史保留 entry 内容，header 的 cwd 会改成这里。 */
  cwd: string;
  /** 可选会话名，写入 `session_info`。 */
  name?: string;
}

const MAX_IMPORT_BYTES = 20 * 1024 * 1024;

function normalizeJsonl(raw: string, cwd: string): string {
  const text = raw.trim();
  if (!text) throw new Error("导入内容为空");
  if (Buffer.byteLength(text, "utf8") > MAX_IMPORT_BYTES) {
    throw new Error(`导入内容过大（上限 ${MAX_IMPORT_BYTES / 1024 / 1024}MB）`);
  }

  let parsed: ReturnType<typeof parseSessionEntries>;
  try {
    // parseSessionEntries 对损坏行会静默返回空；这里先逐行 JSON.parse，
    // 把“看起来像导入、其实是乱码”明确拒绝，而不是生成空会话。
    for (const line of text.split(/\r?\n/)) {
      if (line.trim()) JSON.parse(line);
    }
    parsed = parseSessionEntries(text);
  } catch (error) {
    throw new Error(`不是合法的 pi 会话 JSONL：${error instanceof Error ? error.message : String(error)}`);
  }
  if (parsed.length === 0) throw new Error("导入内容没有 entry");

  // 完整导出文件第一行是 header；裸 entries 也允许，补一个当前版本 header。
  const hasHeader = parsed[0]?.type === "session";
  if (hasHeader) return `${text}\n`;

  const header = {
    type: "session" as const,
    version: 3,
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    cwd,
  };
  return `${JSON.stringify(header)}\n${text}\n`;
}

/** 同步实现：forkFrom 本身是同步文件操作；RPC 层再决定是否 await。 */
export function importSessionContent(
  raw: string,
  opts: ImportSessionOptions,
): ImportSessionResult {
  const cwd = path.resolve(opts.cwd);
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
    throw new Error(`目标工作目录不存在：${cwd}`);
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-import-"));
  const tempFile = path.join(tempDir, "session.jsonl");
  try {
    fs.writeFileSync(tempFile, normalizeJsonl(raw, cwd), "utf8");
    const imported = SessionManager.forkFrom(tempFile, cwd);
    const sessionFile = imported.getSessionFile();
    if (!sessionFile) throw new Error("导入后没有生成会话文件");

    // forkFrom 会把 parentSession 指向临时源文件；临时目录随后删除，必须清掉。
    const lines = fs.readFileSync(sessionFile, "utf8").split(/\r?\n/);
    if (lines[0]) {
      try {
        const header = JSON.parse(lines[0]) as Record<string, unknown>;
        delete header.parentSession;
        lines[0] = JSON.stringify(header);
        fs.writeFileSync(sessionFile, `${lines.join("\n").replace(/\n+$/, "")}\n`, "utf8");
      } catch {
        // header 解析失败留给 pi 的 SessionManager 在 resume 时明确报错。
      }
    }

    if (opts.name?.trim()) {
      SessionManager.open(sessionFile).appendSessionInfo(opts.name.trim());
    }

    return {
      // Maxma 后端与前端统一用 32 位 hex（与 pi 文件名里的 uuid 去横线一致）；
      // pi 的 SessionManager 返回的是带横线 uuid，这里归一化后再交给 resume。
      session_id: imported.getSessionId().replace(/-/g, "").toLowerCase(),
      session_file: sessionFile,
      entry_count: imported.getEntries().length,
    };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
