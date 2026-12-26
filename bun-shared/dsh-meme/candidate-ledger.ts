/**
 * 跨进程「工具候选账本」：send_meme 在 bun-sidecar 进程执行，而前端标记解析在
 * bun-backend 进程执行。模型抄回候选的 `[表情: 描述]` 若与其他图库撞描述，
 * 后端可通过本文件优先在该次候选集合内挑图，消除跨库同描述错配。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface ToolCandidateRef {
  caption: string;
  packId: string;
  path: string;
}

interface LedgerFile {
  at: number;
  items: ToolCandidateRef[];
}

const MAX_ITEMS = 48;
const MAX_AGE_MS = 10 * 60 * 1000;

export function recordToolCandidates(stateDir: string, items: ToolCandidateRef[]): void {
  if (!stateDir || items.length === 0) return;
  const file = path.join(stateDir, 'candidate-ledger.json');
  try {
    let prevItems: ToolCandidateRef[] = [];
    try {
      const prev = JSON.parse(fs.readFileSync(file, 'utf8')) as LedgerFile;
      if (Array.isArray(prev?.items)) prevItems = prev.items;
    } catch {
      /* 首次写入或旧账本损坏时从空列表起步，仍需继续写入新候选 */
    }
    const merged: ToolCandidateRef[] = [...items];
    for (const it of prevItems) {
      if (merged.length >= MAX_ITEMS) break;
      if (!merged.some((m) => m.caption === it.caption && m.packId === it.packId && m.path === it.path)) {
        merged.push(it);
      }
    }
    const payload: LedgerFile = { at: Date.now(), items: merged.slice(0, MAX_ITEMS) };
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    /* 候选账本只是消歧加速器，写盘失败不阻断发图 */
  }
}

export function lookupRecentCandidates(stateDir: string, caption: string): Array<{ packId: string; path: string }> {
  const key = String(caption || '').trim();
  if (!key || !stateDir) return [];
  try {
    const file = path.join(stateDir, 'candidate-ledger.json');
    const data = JSON.parse(fs.readFileSync(file, 'utf8')) as LedgerFile;
    if (!data || Date.now() - Number(data.at || 0) > MAX_AGE_MS || !Array.isArray(data.items)) return [];
    const out: Array<{ packId: string; path: string }> = [];
    for (const it of data.items) {
      if (String(it.caption || '').trim() === key && it.packId && it.path) out.push({ packId: it.packId, path: it.path });
      if (out.length >= 8) break;
    }
    return out;
  } catch {
    return [];
  }
}
