import { watch, type FSWatcher } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { getWorkspaceRoot, type WorkspaceRoot } from "./workspace-store";
import { resolveWorkspacePath } from "../../../bun-shared/workspace-path";
import { findBlockerPath } from "../../../bun-sidecar/src/blocker";
import { comparePassage, parseSource, readSnapshot, sourceStamp, type SourceSnapshot } from "../../../bun-sidecar/src/evidence/source";
import { listEvidenceClaims, listEvidenceSessions, updateEvidenceSource } from "../../../bun-sidecar/src/evidence/store";

type WatchedNames = Map<string, Set<string>>;
const watchers = new Map<string, { watcher: FSWatcher; names: WatchedNames }>();
let pending: Promise<void> = Promise.resolve();

export function evidenceFile(root: WorkspaceRoot | null, relative: string) {
  if (!root) throw new Error("来源目录未授权");
  const file = resolveWorkspacePath(root, relative);
  if (findBlockerPath(file) !== null) throw new Error("来源路径受 MaxmaBlocker 保护");
  return file;
}

export function reconcileEvidence(sessionId?: string, force = false, claimId?: string | ReadonlySet<string>): Promise<boolean> {
  const targets = typeof claimId === "string" ? new Set([claimId]) : claimId;
  const job = pending.then(() => reconcile(sessionId, force, targets));
  pending = job.then(() => {}, () => {});
  return job;
}

const stamps = new Map<string, string>();
let debounce: ReturnType<typeof setTimeout> | undefined;

async function reconcile(sessionId: string | undefined, force: boolean, targets: ReadonlySet<string> | undefined) {
  const sources = new Map<string, { root: WorkspaceRoot | null; rootId: string; path: string; sessions: Map<string, Set<string>> }>();
  for (const id of sessionId ? [sessionId] : listEvidenceSessions()) {
    for (const claim of listEvidenceClaims(id)) {
      if (targets && !targets.has(claim.id)) continue;
      for (const ref of claim.references) {
        const key = JSON.stringify([ref.rootId, ref.path]);
        let source = sources.get(key);
        if (!source) {
          source = { root: getWorkspaceRoot(ref.rootId), rootId: ref.rootId, path: ref.path, sessions: new Map() };
          sources.set(key, source);
        }
        const versions = source.sessions.get(id) ?? new Set<string>();
        versions.add(ref.version);
        source.sessions.set(id, versions);
      }
    }
  }

  const directories = new Map<string, WatchedNames>();
  const confirmationStamps = new Map<string, string>();
  let stable = true;
  for (const [key, source] of sources) {
    let file: string;
    let snapshot: SourceSnapshot;
    let stamp: string;
    try {
      file = evidenceFile(source.root, source.path);
      const directory = dirname(file);
      const names = directories.get(directory) ?? new Map<string, Set<string>>();
      const name = basename(file).toLowerCase();
      const keys = names.get(name) ?? new Set<string>();
      keys.add(key);
      names.set(name, keys);
      directories.set(directory, names);
      const info = await stat(file, { bigint: true });
      stamp = sourceStamp(info);
      const seen = stamps.get(key);
      if (!force && seen?.startsWith(stamp + ":") && [...source.sessions.values()].every((versions) =>
        versions.size === 1 && versions.has(seen.slice(stamp.length + 1)))) continue;
      snapshot = await readSnapshot(file);
      if (targets) confirmationStamps.set(file, stamp);
    } catch (error) {
      stamps.delete(key);
      if (error instanceof Error && error.message === "文件正在写入") {
        stable = false;
        continue;
      }
      for (const id of source.sessions.keys()) {
        updateEvidenceSource(id, source.rootId, source.path, "unavailable", () => ({ current: null, reason: "unavailable" }));
      }
      continue;
    }

    const outdated = [...source.sessions].filter(([, versions]) => versions.size > 1 || !versions.has(snapshot.version));
    if (outdated.length) {
      let content: Awaited<ReturnType<typeof parseSource>> | undefined;
      try { content = await parseSource(file, snapshot.bytes); } catch { /* 源文件损坏或不可解析 */ }
      for (const [id] of outdated) {
        updateEvidenceSource(id, source.rootId, source.path, snapshot.version, (ref) => content
          ? comparePassage(content, ref.baseline)
          : { current: null, reason: "unavailable" });
      }
    }
    stamps.set(key, stamp + ":" + snapshot.version);
  }
  for (const [file, stamp] of confirmationStamps) {
    const current = await stat(file, { bigint: true }).catch(() => null);
    if (!current || sourceStamp(current) !== stamp) stable = false;
  }

  if (sessionId || !watching) return stable;
  for (const [directory, entry] of watchers) {
    const names = directories.get(directory);
    if (names) entry.names = names;
    else {
      entry.watcher.close();
      watchers.delete(directory);
    }
  }
  for (const [directory, names] of directories) {
    if (watchers.has(directory)) continue;
    try {
      const entry = { names, watcher: watch(directory, { persistent: false }, (_event, file) => {
        const changed = file ? entry.names.get(String(file).toLowerCase()) : [...entry.names.values()].flatMap((keys) => [...keys]);
        if (!changed) return;
        for (const key of changed) stamps.delete(key);
        clearTimeout(debounce);
        debounce = setTimeout(() => { void reconcileEvidence().catch(reportError); }, 350);
        debounce.unref();
      }) };
      entry.watcher.on("error", () => {
        entry.watcher.close();
        if (watchers.get(directory) === entry) watchers.delete(directory);
      });
      watchers.set(directory, entry);
    } catch { /* 定期补查会恢复丢失的目录监听 */ }
  }
  for (const key of stamps.keys()) if (!sources.has(key)) stamps.delete(key);
  return stable;
}

const reportError = (error: unknown) => console.warn("[evidence]", String(error));
let watching = false;
let scanTimer: ReturnType<typeof setInterval> | undefined;

export function startEvidenceWatch() {
  if (watching) return;
  watching = true;
  void reconcileEvidence().catch(reportError);
  let scanning = false;
  scanTimer = setInterval(() => {
    if (scanning) return;
    scanning = true;
    void reconcileEvidence().catch(reportError).finally(() => { scanning = false; });
  }, 6000).unref();
}

export async function stopEvidenceWatch() {
  watching = false;
  clearInterval(scanTimer);
  clearTimeout(debounce);
  for (const { watcher } of watchers.values()) watcher.close();
  watchers.clear();
  await pending;
  stamps.clear();
}
