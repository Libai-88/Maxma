/**
 * services/workspace-fs.ts — 文件面板的路径校验与只读文件访问（Workbench 2.0 P0）。
 *
 * 安全边界：
 *  - 只接受相对路径；拒绝绝对路径、盘符、UNC、`..`、NUL、Win32 ADS；
 *  - 每一级都检查 symlink/junction，P0 不跟随符号链接；
 *  - realpath 后必须仍落在工作区根内；
 *  - 读取走 open + fstat + read，避免用先前的 stat 直接信任路径；
 *  - 文本 2 MiB / 图片 PDF 50 MiB 上限。
 *
 * 这里不做 HTTP 状态映射；路由层统一把 WorkspaceError 变成可区分错误。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";

import type { WorkspaceRoot } from "./workspace-store";
import { findBlockerPath } from "../routes/maxma-blocker";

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

export const MAX_TEXT_BYTES = 2 * 1024 * 1024;
export const MAX_BLOB_BYTES = 50 * 1024 * 1024;
export const MAX_TREE_ENTRIES = 2000;

const IGNORED_NAMES = new Set([".git", ".hg", ".svn", "node_modules", "dist", "build", ".next", ".cache"]);

export type TreeEntryType = "file" | "dir" | "symlink" | "other";

export interface TreeEntry {
  name: string;
  path: string;
  type: TreeEntryType;
  size: number;
  mtime: number;
}

export interface TreeResult {
  path: string;
  entries: TreeEntry[];
  truncated: boolean;
}

export interface TextFileResult {
  path: string;
  content: string;
  mtime: number;
  size: number;
  hash: string;
}

export interface BlobFileResult {
  path: string;
  content: Buffer;
  mtime: number;
  size: number;
  contentType: string;
}

function fail(code: WorkspaceErrorCode, status: number, message: string): never {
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

function assertInsideRoot(root: WorkspaceRoot, candidate: string): void {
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

/**
 * 解析「尚不存在的目标路径」，用于新建与移动目的地。
 *
 * 与 resolveWorkspacePath 的差别只有一点：**最后一段允许不存在**（那是要创建的
 * 名字），但它的父目录必须存在且逐段通过同样的符号链接/越界校验。
 *
 * 为什么不能放宽到「任意段可缺失」：那等于允许自动创建多级目录，
 * 一个打错的路径就会在工作区里留下一串垃圾目录。父目录必须由用户先建。
 */
export function resolveWritablePath(root: WorkspaceRoot, relative: string): string {
  const segments = splitRelativePath(relative, false);
  if (segments.length === 0) fail("PATH_INVALID", 400, "目标路径不能为空");
  try {
    fs.accessSync(root.realpath, fs.constants.R_OK);
  } catch {
    fail("WORKSPACE_ROOT_NOT_FOUND", 404, "工作区根不存在或不可访问");
  }

  const parentSegments = segments.slice(0, -1);
  let parent = root.realpath;
  for (const segment of parentSegments) {
    parent = path.join(parent, segment);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(parent);
    } catch {
      fail("PATH_INVALID", 404, "上级目录不存在");
    }
    if (stat.isSymbolicLink()) {
      fail("PATH_OUTSIDE_ROOT", 403, "P0 不跟随符号链接或目录联接");
    }
    if (!stat.isDirectory()) fail("PATH_INVALID", 400, "上级路径不是目录");
  }

  // 父目录先按 realpath 归一，再拼最后一段——这样越界判断用的是真实位置。
  let canonicalParent: string;
  try {
    canonicalParent = fs.realpathSync.native(parent);
    assertInsideRoot(root, canonicalParent);
  } catch (error) {
    if (error instanceof WorkspaceError) throw error;
    fail("PATH_INVALID", 404, "上级目录不可访问");
  }

  const target = path.join(canonicalParent, segments[segments.length - 1]!);
  // 目标若已存在，仍要确认它不是指向根外的链接（否则删除会误伤）。
  try {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) fail("PATH_OUTSIDE_ROOT", 403, "P0 不跟随符号链接或目录联接");
  } catch (error) {
    if (error instanceof WorkspaceError) throw error;
    // 不存在是正常情况：这正是要创建的目标。
  }
  return target;
}

function relativeDisplay(root: WorkspaceRoot, fullPath: string): string {
  const rel = path.relative(root.realpath, fullPath);
  return rel.split(path.sep).join("/");
}

function blockerOf(fullPath: string): void {
  const blocker = findBlockerPath(fullPath);
  if (blocker) {
    fail("PATH_BLOCKED", 403, `路径包含 MaxmaBlocker 拒止锚：${blocker}`);
  }
}

function assertRegularFile(fullPath: string): fs.Stats {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(fullPath);
  } catch {
    fail("PATH_INVALID", 404, "文件不存在");
  }
  if (!stat.isFile()) fail("PATH_INVALID", 400, "目标不是普通文件");
  return stat;
}

function hashBuffer(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function isProbablyBinary(buffer: Buffer): boolean {
  if (buffer.length === 0) return false;
  let suspicious = 0;
  for (const byte of buffer) {
    if (byte === 0) return true;
    if (byte < 0x09 || (byte > 0x0d && byte < 0x20)) suspicious += 1;
  }
  return suspicious / buffer.length > 0.1;
}

function readWholeFd(fd: number, size: number): Buffer {
  const buffer = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const read = fs.readSync(fd, buffer, offset, size - offset, offset);
    if (read <= 0) break;
    offset += read;
  }
  return buffer.subarray(0, offset);
}

export function listTree(root: WorkspaceRoot, relative: string, showIgnored: boolean): TreeResult {
  const fullPath = resolveWorkspacePath(root, relative, true);
  blockerOf(fullPath);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(fullPath);
  } catch {
    fail("PATH_INVALID", 404, "目录不存在");
  }
  if (!stat.isDirectory()) fail("PATH_INVALID", 400, "目标不是目录");

  const entries: TreeEntry[] = [];
  let truncated = false;
  const list = fs.readdirSync(fullPath, { withFileTypes: true });
  for (const item of list) {
    if (!showIgnored && IGNORED_NAMES.has(item.name.toLowerCase())) continue;
    if (entries.length >= MAX_TREE_ENTRIES) {
      truncated = true;
      break;
    }
    const child = path.join(fullPath, item.name);
    const type: TreeEntryType = item.isDirectory()
      ? "dir"
      : item.isFile()
        ? "file"
        : item.isSymbolicLink()
          ? "symlink"
          : "other";
    // Dirent 已给出类型；目录不展示 size/mtime，跳过 lstat 省一次系统调用。
    // 文件与符号链接仍需 size/mtime（预览/排序），保留一次 lstat。
    if (type === "dir") {
      entries.push({ name: item.name, path: relativeDisplay(root, child), type, size: 0, mtime: 0 });
      continue;
    }
    let childStat: fs.Stats;
    try {
      childStat = fs.lstatSync(child);
    } catch {
      continue;
    }
    entries.push({
      name: item.name,
      path: relativeDisplay(root, child),
      type,
      size: childStat.size,
      mtime: childStat.mtimeMs,
    });
  }
  entries.sort((a, b) => {
    const aRank = a.type === "dir" ? 0 : a.type === "file" ? 1 : 2;
    const bRank = b.type === "dir" ? 0 : b.type === "file" ? 1 : 2;
    return aRank - bRank || a.name.localeCompare(b.name, "zh-CN");
  });
  return { path: relativeDisplay(root, fullPath), entries, truncated };
}

export interface SearchResult {
  query: string;
  entries: TreeEntry[];
  truncated: boolean;
  scanned: number;
}

/**
 * 递归文件名搜索（P1）：只按名称/路径匹配，不读文件内容。
 * 逐段拒绝符号链接；跳过默认忽略目录；最多返回 200 条、扫描 5000 个条目，
 * 防止在工作区根上把磁盘扫穿。
 */
export function searchWorkspaceFiles(
  root: WorkspaceRoot,
  query: string,
  showIgnored = false,
): SearchResult {
  const needle = query.trim().toLowerCase();
  if (!needle) fail("PATH_INVALID", 400, "搜索词不能为空");
  if (needle.length > 120) fail("PATH_INVALID", 400, "搜索词过长");

  const rootPath = resolveWorkspacePath(root, "", true);
  const entries: TreeEntry[] = [];
  let scanned = 0;
  let truncated = false;
  const dirs: string[] = [rootPath];

  while (dirs.length > 0 && !truncated) {
    const dir = dirs.shift() as string;
    let list: fs.Dirent[];
    try {
      list = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const item of list) {
      scanned += 1;
      if (scanned >= 5000) {
        truncated = true;
        break;
      }
      if (!showIgnored && IGNORED_NAMES.has(item.name.toLowerCase())) continue;
      if (item.isSymbolicLink()) continue;
      const child = path.join(dir, item.name);
      if (item.isDirectory()) {
        dirs.push(child);
        continue;
      }
      if (!item.isFile()) continue;
      const lowerName = item.name.toLowerCase();
      const lowerPath = relativeDisplay(root, child).toLowerCase();
      if (!lowerName.includes(needle) && !lowerPath.includes(needle)) continue;
      let childStat: fs.Stats;
      try {
        childStat = fs.lstatSync(child);
      } catch {
        continue;
      }
      entries.push({
        name: item.name,
        path: relativeDisplay(root, child),
        type: "file",
        size: childStat.size,
        mtime: childStat.mtimeMs,
      });
      if (entries.length >= 200) {
        truncated = true;
        break;
      }
    }
  }

  entries.sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));
  return { query, entries, truncated, scanned };
}

export function readTextFile(root: WorkspaceRoot, relative: string): TextFileResult {  const fullPath = resolveWorkspacePath(root, relative);
  blockerOf(fullPath);
  assertRegularFile(fullPath);

  let fd: number;
  try {
    fd = fs.openSync(fullPath, "r");
  } catch {
    fail("PATH_INVALID", 404, "文件不可读");
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) fail("PATH_INVALID", 400, "目标不是普通文件");
    if (stat.size > MAX_TEXT_BYTES) fail("FILE_TOO_LARGE", 413, `文本文件超过 ${MAX_TEXT_BYTES} 字节`);
    const head = Buffer.alloc(Math.min(8192, stat.size));
    if (head.length > 0) fs.readSync(fd, head, 0, head.length, 0);
    if (isProbablyBinary(head)) fail("BINARY_NOT_PREVIEWABLE", 415, "二进制文件不能按文本预览");
    const contentBuffer = readWholeFd(fd, stat.size);
    return {
      path: relativeDisplay(root, fullPath),
      content: contentBuffer.toString("utf8"),
      mtime: stat.mtimeMs,
      size: stat.size,
      hash: hashBuffer(contentBuffer),
    };
  } finally {
    try { fs.closeSync(fd); } catch { /* best effort */ }
  }
}

export function writeTextFile(
  root: WorkspaceRoot,
  relative: string,
  content: string,
  baseHash: string,
): TextFileResult {
  if (typeof content !== "string") fail("PATH_INVALID", 400, "文件内容必须是字符串");
  const byteLength = Buffer.byteLength(content, "utf8");
  if (byteLength > MAX_TEXT_BYTES) fail("FILE_TOO_LARGE", 413, `文本文件超过 ${MAX_TEXT_BYTES} 字节`);
  const fullPath = resolveWorkspacePath(root, relative);
  blockerOf(fullPath);
  assertRegularFile(fullPath);

  const currentBuffer = fs.readFileSync(fullPath);
  if (isProbablyBinary(currentBuffer)) fail("BINARY_NOT_PREVIEWABLE", 415, "二进制文件不能按文本编辑");
  const currentHash = hashBuffer(currentBuffer);
  if (!baseHash || baseHash !== currentHash) {
    fail("FILE_CONFLICT", 409, "文件已在外部修改；请重新加载后再保存");
  }

  const tempPath = `${fullPath}.maxma-${process.pid}-${Date.now().toString(36)}.tmp`;
  try {
    fs.writeFileSync(tempPath, content, { encoding: "utf8", flag: "wx" });
    fs.renameSync(tempPath, fullPath);
  } catch {
    try { fs.unlinkSync(tempPath); } catch { /* best effort */ }
    fail("FILE_WRITE_FAILED", 500, "写入文件失败，请检查磁盘权限");
  }

  const next = fs.statSync(fullPath);
  return {
    path: relativeDisplay(root, fullPath),
    content,
    mtime: next.mtimeMs,
    size: next.size,
    hash: hashBuffer(Buffer.from(content, "utf8")),
  };
}

/**
 * 新建文件或目录。
 *
 * `kind="file"` 时用 `flag: "wx"` 独占创建：已存在就报错，绝不覆盖用户内容。
 * 父目录必须已存在——自动创建多级目录会让「打错一个路径」变成一堆垃圾目录。
 */
export function createEntry(
  root: WorkspaceRoot,
  relative: string,
  kind: "file" | "dir",
): { path: string; kind: "file" | "dir" } {
  // 目标本身就是要创建的名字，所以用「允许末段不存在」的解析。
  const fullPath = resolveWritablePath(root, relative);
  blockerOf(fullPath);
  if (fs.existsSync(fullPath)) fail("FILE_EXISTS", 409, "同名文件或目录已存在");
  const parent = path.dirname(fullPath);
  if (!fs.existsSync(parent)) fail("PATH_INVALID", 404, "上级目录不存在，请先创建目录");
  try {
    if (kind === "dir") fs.mkdirSync(fullPath);
    else fs.writeFileSync(fullPath, "", { encoding: "utf8", flag: "wx" });
  } catch {
    fail("FILE_WRITE_FAILED", 500, "创建失败，请检查磁盘权限");
  }
  return { path: relativeDisplay(root, fullPath), kind };
}

/**
 * 删除文件或目录。
 *
 * 目录只在**空**时删除：递归删除是最容易误伤的操作，交给用户自己先清空。
 * 想强制递归的场景应该走命令运行器，那里有显式确认。
 */
export function deleteEntry(root: WorkspaceRoot, relative: string): { path: string } {
  const fullPath = resolveWorkspacePath(root, relative);
  // 删除比写入更危险：根目录本身绝不允许删。
  if (path.resolve(fullPath) === path.resolve(root.path)) {
    fail("PATH_INVALID", 400, "不能删除工作区根目录");
  }
  blockerOf(fullPath);
  const stat = fs.existsSync(fullPath) ? fs.lstatSync(fullPath) : null;
  if (!stat) fail("PATH_INVALID", 404, "目标不存在");
  if (stat.isSymbolicLink()) {
    // 只删链接本身，不跟随到目标。
    fs.unlinkSync(fullPath);
    return { path: relativeDisplay(root, fullPath) };
  }
  if (stat.isDirectory()) {
    const children = fs.readdirSync(fullPath);
    if (children.length > 0) fail("DIR_NOT_EMPTY", 409, "目录非空；请先清空内容再删除");
    fs.rmdirSync(fullPath);
    return { path: relativeDisplay(root, fullPath) };
  }
  fs.unlinkSync(fullPath);
  return { path: relativeDisplay(root, fullPath) };
}

/**
 * 重命名或移动（同一工作区内）。
 *
 * 目标已存在时拒绝，不静默覆盖——覆盖用户文件是不可逆的。
 * 跨设备移动（EXDEV）用「复制 + 删除」兜底，但同盘重命名走 rename 最快。
 */
export function moveEntry(
  root: WorkspaceRoot,
  fromRelative: string,
  toRelative: string,
): { from: string; to: string } {
  const fromPath = resolveWorkspacePath(root, fromRelative);
  // 目的地通常还不存在（这正是移动的意义），用「允许末段不存在」的解析。
  const toPath = resolveWritablePath(root, toRelative);
  if (path.resolve(fromPath) === path.resolve(root.path)) {
    fail("PATH_INVALID", 400, "不能移动工作区根目录");
  }
  blockerOf(fromPath);
  blockerOf(toPath);
  if (!fs.existsSync(fromPath)) fail("PATH_INVALID", 404, "源路径不存在");
  if (fs.existsSync(toPath)) fail("FILE_EXISTS", 409, "目标路径已存在");
  if (!fs.existsSync(path.dirname(toPath))) fail("PATH_INVALID", 404, "目标上级目录不存在");
  // 目录不能移进自己的子目录：那会让源变成不可达的孤儿。
  const fromResolved = path.resolve(fromPath);
  const toResolved = path.resolve(toPath);
  if (toResolved.startsWith(`${fromResolved}${path.sep}`)) {
    fail("PATH_INVALID", 400, "不能把目录移动到它自己的子目录里");
  }
  try {
    fs.renameSync(fromPath, toPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EXDEV") fail("FILE_WRITE_FAILED", 500, "移动失败，请检查磁盘权限");
    // 跨盘：复制后删源。
    fs.cpSync(fromPath, toPath, { recursive: true });
    fs.rmSync(fromPath, { recursive: true, force: true });
  }
  return {
    from: relativeDisplay(root, fromPath),
    to: relativeDisplay(root, toPath),
  };
}

const BLOB_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  avif: "image/avif",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function readBlobFile(root: WorkspaceRoot, relative: string): BlobFileResult {
  const fullPath = resolveWorkspacePath(root, relative);
  blockerOf(fullPath);
  const fileStat = assertRegularFile(fullPath);
  if (fileStat.size > MAX_BLOB_BYTES) fail("FILE_TOO_LARGE", 413, `二进制文件超过 ${MAX_BLOB_BYTES} 字节`);
  const ext = path.extname(fullPath).slice(1).toLowerCase();
  const contentType = BLOB_TYPES[ext];
  if (!contentType) fail("BINARY_NOT_PREVIEWABLE", 415, "该类型不支持文件面板预览");

  let fd: number;
  try {
    fd = fs.openSync(fullPath, "r");
  } catch {
    fail("PATH_INVALID", 404, "文件不可读");
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) fail("PATH_INVALID", 400, "目标不是普通文件");
    if (stat.size > MAX_BLOB_BYTES) fail("FILE_TOO_LARGE", 413, `二进制文件超过 ${MAX_BLOB_BYTES} 字节`);
    const content = readWholeFd(fd, stat.size);
    return {
      path: relativeDisplay(root, fullPath),
      content,
      mtime: stat.mtimeMs,
      size: stat.size,
      contentType,
    };
  } finally {
    try { fs.closeSync(fd); } catch { /* best effort */ }
  }
}
