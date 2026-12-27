import * as fs from "node:fs";
import * as path from "node:path";
import type { WorkspaceRoot } from "./workspace-roots";

export type WorkspaceErrorCode =
  | "PATH_INVALID"
  | "PATH_OUTSIDE_ROOT"
  | "PATH_BLOCKED"
  | "FILE_CONFLICT"
  | "FILE_WRITE_FAILED"
  | "FILE_TOO_LARGE"
  | "FILE_EXISTS"
  | "DIR_NOT_EMPTY"
  | "BINARY_NOT_PREVIEWABLE"
  | "WORKSPACE_ROOT_NOT_FOUND";

export class WorkspaceError extends Error {
  constructor(
    readonly code: WorkspaceErrorCode,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "WorkspaceError";
  }
}

export function fail(code: WorkspaceErrorCode, status: number, message: string): never {
  throw new WorkspaceError(code, status, message);
}

/** 将前端传来的相对路径拆成安全的路径段。 */
export function splitRelativePath(input: string, allowEmpty: boolean): string[] {
  if (typeof input !== "string" || input.includes("\x00")) fail("PATH_INVALID", 400, "路径包含非法字符");
  if (/\x00|\x01|\x02|\x03|\x04|\x05|\x06|\x07|\x08|\x0b|\x0c|\x0e|\x0f/.test(input)) {
    fail("PATH_INVALID", 400, "路径包含控制字符");
  }
  // 绝对路径、盘符、UNC、POSIX 根路径都拒绝。
  if (/^[A-Za-z]:/.test(input) || input.startsWith("/") || input.startsWith("\\")) {
    fail("PATH_OUTSIDE_ROOT", 403, "只接受工作区内的相对路径");
  }
  const raw = input.replace(/\\/g, "/");
  if (raw === "" || raw === ".") {
    if (allowEmpty) return [];
    fail("PATH_INVALID", 400, "路径不能为空");
  }
  const segments = raw.split("/").filter((segment) => segment.length > 0);
  if (segments.length === 0) {
    if (allowEmpty) return [];
    fail("PATH_INVALID", 400, "路径不能为空");
  }
  for (const segment of segments) {
    if (segment === "..") fail("PATH_OUTSIDE_ROOT", 403, "路径不能跳出工作区");
    if (segment === ".") continue;
    // Win32 ADS / 盘符残留：文件面板不接受任何冒号路径。
    if (segment.includes(":")) fail("PATH_INVALID", 400, "路径包含非法冒号");
  }
  return segments.filter((segment) => segment !== ".");
}

export function assertInsideRoot(root: WorkspaceRoot, candidate: string): void {
  const rootReal = fs.realpathSync.native(root.realpath);
  const candidateReal = fs.realpathSync.native(candidate);
  const rel = path.relative(rootReal, candidateReal);
  if (rel === "") return;
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    fail("PATH_OUTSIDE_ROOT", 403, "路径不在工作区内");
  }
}

/**
 * 解析并校验路径。P0 明确拒绝符号链接/junction：
 * 目录树可以展示它们，但不能通过它们读取内容。
 */
export function resolveWorkspacePath(root: WorkspaceRoot, relative: string, allowEmpty = false): string {
  const segments = splitRelativePath(relative, allowEmpty);
  let current = root.realpath;

  try {
    // 根目录本身必须存在；realpath 统一此处的大小写/链接形态。
    fs.accessSync(current, fs.constants.R_OK);
  } catch {
    fail("WORKSPACE_ROOT_NOT_FOUND", 404, "工作区根不存在或不可访问");
  }

  for (const segment of segments) {
    current = path.join(current, segment);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(current);
    } catch {
      fail("PATH_INVALID", 404, "文件或目录不存在");
    }
    if (stat.isSymbolicLink()) {
      fail("PATH_OUTSIDE_ROOT", 403, "P0 不跟随符号链接或目录联接");
    }
  }

  try {
    assertInsideRoot(root, current);
    // 关键：校验的是 realpath，就必须用 realpath 打开。原来返回词法路径，
    // 校验与 openSync 之间目录被换成 junction 即可读到根外文件（TOCTOU）。
    const canonical = fs.realpathSync.native(current);
    assertInsideRoot(root, canonical);
    return canonical;
  } catch (error) {
    if (error instanceof WorkspaceError) throw error;
    fail("PATH_INVALID", 404, "路径不可访问");
  }
}
