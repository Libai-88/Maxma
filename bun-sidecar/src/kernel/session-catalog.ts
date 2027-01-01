/**
 * kernel/session-catalog.ts — 磁盘上历史会话的发现与恢复（P1 修复）。
 *
 * 背景：pi 的会话载体是 `SessionManager`（JSONL 树）。进程重启后 hub 里的
 * 会话表为空，而 `GET /api/sessions` 只遍历内存表 —— 结果磁盘文件还在，
 * 界面却看不到、也打不开。这里补齐"列出"和"解析成可恢复路径"两件事，
 * 全部走 pi 官方 API：
 *   - `SessionManager.create(cwd).getSessionDir()` 取官方 session 目录
 *     （不自己拼 `sessions/<slug>`：编码规则属于引擎）。
 *   - 会话列表只读取摘要字段；恢复仍交给 SessionManager。
 *
 * 会话 id 归一化：pi header 里的 id 是带连字符的 uuid，而 Maxma 的 WS/前端
 * 约定是 32 位小写 hex（`useChat.ts` 有校验）。两边统一用归一化后的 id。
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { migrateSessionEntries, parseSessionEntries, SessionManager, type FileEntry } from "@earendil-works/pi-coding-agent";

import { maxmaProjectRoot } from "./project-paths";

export interface PersistedSessionInfo {
  session_id: string;
  /** 绝对路径（仅 backend 内部用于 resume，不外泄到 REST 响应）。 */
  file: string;
  message_count: number;
  created_at: string;
  updated_at: string;
  /** 最后一条用户消息的纯文本摘要（≤60 字），用于会话列表。 */
  preview: string;
  /** 用户设的会话名（pi 的 session name，未设时为空串）。 */
  name: string;
  cwd: string;
}

/** 32 位 hex，或可无损转成 32 位 hex 的 uuid（含连字符/大写）。 */
export function normalizeSessionId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const compact = raw.replace(/-/g, "").toLowerCase();
  return /^[0-9a-f]{32}$/.test(compact) ? compact : null;
}

/** 官方 session 目录（由 pi 的 cwd→目录编码规则决定，不在 Maxma 复刻）。 */
export function sessionDir(cwd: string = maxmaProjectRoot()): string {
  return SessionManager.create(cwd).getSessionDir();
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
      ? (part as { text: string }).text
      : ""))
    .join("");
}

function previewOf(entries: Array<{ type?: string; message?: { role?: string; content?: unknown } }>): string {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry?.type !== "message") continue;
    const role = entry.message?.role;
    if (role !== "user" && role !== "human") continue;
    const text = textOf(entry.message?.content).replace(/\s+/g, " ").trim();
    if (text) return text.slice(0, 60);
  }
  return "";
}

/**
 * 解析结果按 (路径, mtime, size) 缓存：会话列表在启动与每次刷新都会调用，
 * 大目录里反复整文件解析会把 UI 卡住。文件一改，mtime/size 变化自然失效。
 */
interface SessionSummary {
  mtime: number;
  size: number;
  info: PersistedSessionInfo | null;
}

const metaCache = new Map<string, SessionSummary>();

interface SessionFile {
  file: string;
  mtime: number;
  size: number;
}

const MAX_SUMMARY_READ_BYTES = 2 * 1024 * 1024;
const MAX_READ_AHEAD_FILE_BYTES = 256 * 1024;
const SUMMARY_BATCH_SIZE = 32;
const READ_AHEAD_BATCH_SIZE = 64;

function parseSummaryEntries(text: string): FileEntry[] {
  const entries = parseSessionEntries(text).filter(Boolean);
  if (entries[0]?.type !== "session") return [];
  migrateSessionEntries(entries);
  return entries;
}

function makeSummary({ file, mtime }: SessionFile, entries: FileEntry[], name?: string): PersistedSessionInfo | null {
  const header = entries[0];
  if (header?.type !== "session") return null;
  const sessionId = normalizeSessionId(header.id);
  if (!sessionId) return null;
  return {
    session_id: sessionId,
    file,
    message_count: entries.filter((entry) => entry.type === "message").length,
    created_at: header.timestamp,
    updated_at: new Date(mtime).toISOString(),
    preview: previewOf(entries),
    name: name ?? entries.findLast((entry) => entry.type === "session_info")?.name?.trim() ?? "",
    cwd: header.cwd,
  };
}

function cachedSummary({ file, mtime, size }: SessionFile): SessionSummary | undefined {
  const cached = metaCache.get(file);
  return cached?.mtime === mtime && cached.size === size ? cached : undefined;
}

function statSessionFile(file: string): SessionFile | null {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() ? { file, mtime: stat.mtimeMs, size: stat.size } : null;
  } catch {
    return null;
  }
}

function readOne(file: string, snapshot = statSessionFile(file)): PersistedSessionInfo | null {
  if (!snapshot) return null;
  const cached = cachedSummary(snapshot);
  if (cached) return cached.info;

  try {
    const { mtime, size } = snapshot;
    let info: PersistedSessionInfo | null;
    if (size <= MAX_SUMMARY_READ_BYTES) {
      info = makeSummary(snapshot, parseSummaryEntries(fs.readFileSync(file, "utf8")));
    } else {
      const manager = SessionManager.open(file);
      const header = manager.getHeader();
      info = header ? makeSummary(snapshot, [header, ...manager.getEntries()], manager.getSessionName() ?? "") : null;
    }
    metaCache.set(file, { mtime, size, info });
    return info;
  } catch {
    // 损坏/半截文件（崩溃写入）不阻断列表：跳过并在 UI 上自然消失。
    return null;
  }
}

const pendingSummaries = new Map<string, { item: SessionFile; read: Promise<PersistedSessionInfo | null> }>();

function readSummary(item: SessionFile): Promise<PersistedSessionInfo | null> {
  const cached = cachedSummary(item);
  if (cached) return Promise.resolve(cached.info);
  const { file, mtime, size } = item;
  if (size > MAX_SUMMARY_READ_BYTES) return Promise.resolve(readOne(file, item));
  const pending = pendingSummaries.get(file);
  if (pending?.item.mtime === mtime && pending.item.size === size) return pending.read;

  const previous = metaCache.get(file);
  const read = Bun.file(file).text().then((text) => {
    const info = makeSummary(item, parseSummaryEntries(text));
    if (pendingSummaries.get(file)?.read === read && metaCache.get(file) === previous) {
      metaCache.set(file, { mtime, size, info });
    }
    return info;
  }).catch(() => null).finally(() => {
    if (pendingSummaries.get(file)?.read === read) pendingSummaries.delete(file);
  });
  pendingSummaries.set(file, { item, read });
  return read;
}

let warmingSummaries = false;

async function warmSummaries(files: SessionFile[]): Promise<void> {
  if (warmingSummaries) return;
  // Keep background I/O small even when a session contains large inline attachments.
  const missing = files.filter((item) => item.size <= MAX_READ_AHEAD_FILE_BYTES && !cachedSummary(item));
  if (!missing.length) return;
  warmingSummaries = true;
  try {
    for (let start = 0; start < missing.length; start += READ_AHEAD_BATCH_SIZE) {
      await Promise.all(missing.slice(start, start + READ_AHEAD_BATCH_SIZE).map(readSummary));
    }
  } finally {
    warmingSummaries = false;
  }
}

/**
 * 目录扫描缓存：TTL 内复用文件清单，避免每次列表都全量 readdir + stat。
 * 目录 mtime 不参与校验——增删文件同样会改目录 mtime，而列表本身每 5s 内
 * 的新鲜度要求不高（界面有事件驱动的刷新）。
 */
interface DirScanCache {
  scannedAt: number;
  files: SessionFile[];
}

const DIR_SCAN_TTL_MS = 5_000;
const DIR_SCAN_MAX_ENTRIES = 128;
const dirScanCache = new Map<string, DirScanCache>();

/** 扫描会话目录（带缓存）。导出供测试验证缓存命中与刷新。 */
export function listSessionFiles(dir: string, refreshMetadata = false): SessionFile[] | null {
  try {
    fs.statSync(dir);
    const cached = dirScanCache.get(dir);
    const reuseListing = cached && Date.now() - cached.scannedAt < DIR_SCAN_TTL_MS;
    if (reuseListing && !refreshMetadata) return cached.files;
    const paths = reuseListing
      ? cached.files.map(({ file }) => file)
      : fs.readdirSync(dir).filter((name) => name.endsWith(".jsonl")).map((name) => path.join(dir, name));
    const files = paths
      .map(statSessionFile)
      .filter((item): item is SessionFile => item !== null)
      .sort((a, b) => b.mtime - a.mtime);
    if (reuseListing) return files;
    if (dirScanCache.size >= DIR_SCAN_MAX_ENTRIES) {
      const oldest = [...dirScanCache.entries()].sort((a, b) => a[1].scannedAt - b[1].scannedAt)[0]!;
      dirScanCache.delete(oldest[0]);
    }
    dirScanCache.set(dir, { scannedAt: Date.now(), files });
    return files;
  } catch {
    return null;
  }
}

/** 清空目录扫描缓存（测试与显式刷新用）。 */
export function resetSessionCatalogCache(): void {
  dirScanCache.clear();
}

/**
 * 列出历史会话，按文件修改时间倒序。损坏文件静默跳过。
 *
 * `query` 在服务端按会话名/最后一条用户消息/会话 id 过滤；`offset` 用于
 * 抽屉“加载更多”。此前只接受 limit，前端拿到 50 条后只能本地搜索/滚动，
 * 第 51 条起的历史永远不可见（S3）。
 */
export function listPersistedSessions(
  limit = 50,
  cwd: string = maxmaProjectRoot(),
  query = "",
  offset = 0,
): { sessions: PersistedSessionInfo[]; hasMore: boolean } {
  const dir = sessionDir(cwd);
  const files = listSessionFiles(dir) ?? [];
  const needle = query.trim().toLowerCase();
  const safeLimit = Math.max(1, Math.trunc(limit));
  const safeOffset = Math.max(0, Math.trunc(offset));
  const wanted = safeOffset + safeLimit + 1;
  const sessions: PersistedSessionInfo[] = [];

  // 搜索要数足够多的命中，不能只看未过滤的前几页。
  let cursor = 0;
  for (; cursor < files.length && sessions.length < wanted; cursor++) {
    const item = files[cursor]!;
    const info = readOne(item.file);
    if (!info) continue;
    if (needle) {
      const haystack = `${info.name}\n${info.preview}\n${info.session_id}`.toLowerCase();
      if (!haystack.includes(needle)) continue;
    }
    sessions.push(info);
  }
  if (!needle && safeOffset === 0) void warmSummaries(files.slice(cursor));

  return {
    sessions: sessions.slice(safeOffset, safeOffset + safeLimit),
    hasMore: sessions.length > safeOffset + safeLimit,
  };
}

function uniqueSessionRoots(roots: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of roots) {
    if (typeof raw !== "string" || raw.trim().length === 0) continue;
    const resolved = path.resolve(raw);
    const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(resolved);
  }
  return result;
}

/**
 * 跨工作区列出磁盘会话。
 *
 * pi 的会话目录按 cwd 分桶，用户切换工作区后如果只扫描应用目录，之前
 * 在其他项目里产生的对话会从历史列表消失。这里把已知工作区根逐个扫描，
 * 以 session_id 去重，再按最近修改时间排序分页。
 */
export async function listPersistedSessionsAcross(
  limit = 50,
  roots: string[] = [maxmaProjectRoot()],
  query = "",
  offset = 0,
): Promise<{ sessions: PersistedSessionInfo[]; hasMore: boolean }> {
  const uniqueRoots = uniqueSessionRoots(roots);
  if (uniqueRoots.length === 0) return listPersistedSessions(limit, undefined, query, offset);
  if (uniqueRoots.length === 1) return listPersistedSessions(limit, uniqueRoots[0], query, offset);

  const needle = query.trim().toLowerCase();
  const safeLimit = Math.max(1, Math.trunc(limit));
  const safeOffset = Math.max(0, Math.trunc(offset));
  const wanted = safeOffset + safeLimit + 1;
  // Re-stat the cached filenames so a recently edited session can move onto the current page.
  // ISO timestamps use whole milliseconds. Stable sorting preserves root priority for duplicate IDs at a tie.
  const candidates = uniqueRoots.flatMap((root) =>
    (listSessionFiles(sessionDir(root), true) ?? []).map((item) => ({ item, root })))
    .sort((a, b) => Math.trunc(b.item.mtime) - Math.trunc(a.item.mtime));
  const byId = new Map<string, PersistedSessionInfo>();
  let lastMatch = Infinity;
  let batchStart = 0;
  let batch: Array<PersistedSessionInfo | null> = [];
  const readBatch = (start: number, count: number) => Promise.all(candidates.slice(start, start + count).map(({ item }) =>
    item.size > MAX_SUMMARY_READ_BYTES ? null : readSummary(item)));
  if (!needle && safeOffset === 0) {
    // Enqueue the first page before warming older summaries and keep their results off the critical path.
    const firstBatchSize = Math.min(wanted, READ_AHEAD_BATCH_SIZE);
    const firstBatch = readBatch(0, firstBatchSize);
    void warmSummaries(candidates.slice(firstBatchSize).map(({ item }) => item));
    batch = await firstBatch;
  }
  for (let cursor = 0; cursor < candidates.length; cursor++) {
    const { item, root } = candidates[cursor]!;
    const timestamp = Math.trunc(item.mtime);
    // Read through the entire boundary timestamp before sorting ties by session ID.
    if (byId.size >= wanted && timestamp < lastMatch) break;
    const cached = cachedSummary(item);
    if (!cached && cursor >= batchStart + batch.length) {
      batchStart = cursor;
      batch = await readBatch(cursor, SUMMARY_BATCH_SIZE);
    }
    const info = cached ? cached.info
      : item.size > MAX_SUMMARY_READ_BYTES ? readOne(item.file, item) : batch[cursor - batchStart];
    if (!info || byId.has(info.session_id)) continue;
    if (needle) {
      const haystack = `${info.name}\n${info.preview}\n${info.session_id}`.toLowerCase();
      if (!haystack.includes(needle)) continue;
    }
    // 便携包可能整体搬目录；列表展示与恢复都以实际命中的工作区根为准。
    byId.set(info.session_id, { ...info, cwd: root });
    lastMatch = timestamp;
  }

  const sessions = [...byId.values()].sort((a, b) => {
    const delta = Date.parse(b.updated_at) - Date.parse(a.updated_at);
    return Number.isFinite(delta) && delta !== 0 ? delta : a.session_id.localeCompare(b.session_id);
  });
  return {
    sessions: sessions.slice(safeOffset, safeOffset + safeLimit),
    hasMore: sessions.length > safeOffset + safeLimit,
  };
}

export interface PersistedSessionLocation {
  info: PersistedSessionInfo;
  /** 该会话所在的工作区根；恢复时作为 cwd 传给引擎。 */
  root: string;
}

/** 在多个已知工作区根中按 session_id 查找历史会话。 */
export function findPersistedSessionAcross(
  sessionId: string,
  roots: string[] = [maxmaProjectRoot()],
): PersistedSessionLocation | null {
  const wanted = normalizeSessionId(sessionId);
  if (!wanted) return null;
  for (const root of uniqueSessionRoots(roots)) {
    const found = findPersistedSession(wanted, root);
    if (found) return { info: { ...found, cwd: root }, root };
  }
  return null;
}

/** 在多个已知工作区根中删除历史会话文件。 */
export function deletePersistedSessionAcross(
  sessionId: string,
  roots: string[] = [maxmaProjectRoot()],
): boolean {
  const wanted = normalizeSessionId(sessionId);
  if (!wanted) return false;
  for (const root of uniqueSessionRoots(roots)) {
    if (deletePersistedSession(wanted, root)) return true;
  }
  return false;
}

/** 删除历史会话文件（仅磁盘，不碰内存会话）。返回是否删除。 */
export function deletePersistedSession(sessionId: string, cwd: string = maxmaProjectRoot()): boolean {
  const found = findPersistedSession(sessionId, cwd);
  if (!found) return false;
  try {
    fs.unlinkSync(found.file);
    return true;
  } catch {
    return false;
  }
}

/** 按归一化 id 找历史会话文件；找不到返回 null。 */
export function findPersistedSession(sessionId: string, cwd: string = maxmaProjectRoot()): PersistedSessionInfo | null {
  const wanted = normalizeSessionId(sessionId);
  if (!wanted) return null;
  const dir = sessionDir(cwd);
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith(".jsonl"));
  } catch {
    return null;
  }
  // 快路径：文件名里就带 id（pi 的 `<timestamp>_<uuid>.jsonl`），先按名字筛。
  const byName = names.find((name) => name.replace(/-/g, "").toLowerCase().includes(wanted));
  if (byName) {
    const info = readOne(path.join(dir, byName));
    if (info?.session_id === wanted) return info;
  }
  for (const name of names) {
    const info = readOne(path.join(dir, name));
    if (info?.session_id === wanted) return info;
  }
  return null;
}
