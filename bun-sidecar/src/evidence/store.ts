import { existsSync } from "node:fs";
import { agentStoreDbPath, openAgentStoreDb } from "../store/agent-store";
import type { Passage, Recheck } from "./source";
import type { Database } from "bun:sqlite";

export interface EvidenceReference {
  id: string;
  rootId: string;
  path: string;
  baseline: Passage;
  original?: Passage;
  baselineVersion: string;
  current: Passage | null;
  version: string;
  reason: Recheck["reason"];
  noticeVersion?: string;
  contentVersion?: string;
}

export interface EvidenceClaim {
  id: string;
  text: string;
  confirmed: boolean;
  references: EvidenceReference[];
}

export interface EvidenceNotice {
  key: string;
  rootId: string;
  version: string;
  path: string;
  claimIds: string[];
  dismissed: boolean;
}

interface ClaimRow { id: string; text: string; confirmed: number; refs: string }

const initialized = new WeakSet<Database>();

function store() {
  const db = openAgentStoreDb();
  if (initialized.has(db)) return db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS evidence_claims (
      session_id TEXT NOT NULL, id TEXT NOT NULL, text TEXT NOT NULL, confirmed INTEGER NOT NULL,
      refs TEXT NOT NULL, PRIMARY KEY (session_id, id)
    );
    CREATE TABLE IF NOT EXISTS evidence_notices (
      session_id TEXT NOT NULL, key TEXT NOT NULL, path TEXT NOT NULL,
      claims TEXT NOT NULL, dismissed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (session_id, key)
    );
    CREATE TABLE IF NOT EXISTS deck_evidence_reviews (
      session_id TEXT NOT NULL, deck_id TEXT NOT NULL, slide_id TEXT NOT NULL,
      sources TEXT NOT NULL, PRIMARY KEY (session_id, deck_id, slide_id)
    );
  `);
  initialized.add(db);
  return db;
}

function decode(row: ClaimRow): EvidenceClaim {
  return { id: row.id, text: row.text, confirmed: !!row.confirmed, references: JSON.parse(row.refs) };
}

export function listEvidenceClaims(sessionId: string): EvidenceClaim[] {
  return store().query<ClaimRow, [string]>(
    "SELECT id, text, confirmed, refs FROM evidence_claims WHERE session_id=? ORDER BY rowid",
  ).all(sessionId).map(decode);
}

export function listEvidenceSessions(): string[] {
  if (!existsSync(agentStoreDbPath())) return [];
  return store().query<{ session_id: string }, []>("SELECT DISTINCT session_id FROM evidence_claims")
    .all().map(({ session_id }) => session_id);
}

export function deleteEvidenceClaim(sessionId: string, id: string): void {
  store().run("DELETE FROM evidence_claims WHERE session_id=? AND id=?", [sessionId, id]);
}

export function saveEvidenceClaims(sessionId: string, claims: EvidenceClaim[]) {
  const db = store();
  const insert = db.query("INSERT OR IGNORE INTO evidence_claims VALUES (?, ?, ?, 0, ?)");
  db.transaction(() => {
    const count = db.query<{ count: number }, [string]>("SELECT count(*) AS count FROM evidence_claims WHERE session_id=?").get(sessionId)?.count ?? 0;
    const exists = db.query("SELECT 1 FROM evidence_claims WHERE session_id=? AND id=?");
    const additions = new Set(claims.filter((claim) => !exists.get(sessionId, claim.id)).map((claim) => claim.id));
    if (count + additions.size > 200) throw new Error("本会话最多保存 200 条核验结论");
    for (const claim of claims) insert.run(sessionId, claim.id, claim.text, JSON.stringify(claim.references));
  }).immediate();
}

export function updateEvidenceSource(
  sessionId: string, rootId: string, path: string, version: string,
  compare: (reference: EvidenceReference) => Recheck,
) {
  const db = store();
  db.transaction(() => {
    const affected: string[] = [];
    for (const claim of listEvidenceClaims(sessionId)) {
      let modified = false;
      let requiresReview = false;
      for (const ref of claim.references) {
        if (ref.rootId !== rootId || ref.path !== path || ref.version === version) continue;
        const next = compare(ref);
        modified = true;
        if (next.current?.signature !== ref.current?.signature || (!next.current && next.reason !== ref.reason)) {
          ref.contentVersion = version;
        }
        if (next.reason && (next.reason !== ref.reason || next.current?.signature !== ref.current?.signature)) {
          requiresReview = true;
          ref.noticeVersion = version;
        }
        if (!next.reason) delete ref.noticeVersion;
        Object.assign(ref, next, { version });
      }
      if (!modified) continue;
      if (requiresReview) affected.push(claim.id);
      db.run("UPDATE evidence_claims SET refs=? WHERE session_id=? AND id=?", [JSON.stringify(claim.references), sessionId, claim.id]);
    }
    if (affected.length) {
      const key = JSON.stringify([rootId, path, version]);
      const existing = db.query<{ claims: string }, [string, string]>(
        "SELECT claims FROM evidence_notices WHERE session_id=? AND key=?",
      ).get(sessionId, key);
      const ids = new Set<string>(existing ? JSON.parse(existing.claims) : []);
      for (const id of affected) ids.add(id);
      db.run(`INSERT INTO evidence_notices (session_id, key, path, claims) VALUES (?, ?, ?, ?)
        ON CONFLICT(session_id, key) DO UPDATE SET claims=excluded.claims`, [sessionId, key, path, JSON.stringify([...ids])]);
    }
  }).immediate();
}

export function listEvidenceNotices(sessionId: string): EvidenceNotice[] {
  return store().query<{ key: string; path: string; claims: string; dismissed: number }, [string]>(
    "SELECT key, path, claims, dismissed FROM evidence_notices WHERE session_id=? AND dismissed=0 ORDER BY rowid DESC",
  ).all(sessionId).map((row) => {
    const [rootId, , version] = JSON.parse(row.key) as [string, string, string];
    return { key: row.key, path: row.path, rootId, version, claimIds: JSON.parse(row.claims), dismissed: !!row.dismissed };
  });
}

export function dismissEvidenceNotice(sessionId: string, key: string) {
  store().run("UPDATE evidence_notices SET dismissed=1 WHERE session_id=? AND key=?", [sessionId, key]);
}

export function confirmEvidenceClaim(sessionId: string, id: string, versions: string[]) {
  const db = store();
  return db.transaction(() => {
    const claim = listEvidenceClaims(sessionId).find((item) => item.id === id);
    if (!claim || !claim.references.length || claim.references.length !== versions.length
        || claim.references.some((ref, index) => !ref.current || ref.version !== versions[index])) return false;
    for (const ref of claim.references) {
      if (!ref.original && ref.baseline.signature !== ref.current!.signature) ref.original = ref.baseline;
      ref.baseline = ref.current!;
      ref.baselineVersion = ref.version;
      ref.reason = null;
      delete ref.noticeVersion;
    }
    db.run("UPDATE evidence_claims SET confirmed=1, refs=? WHERE session_id=? AND id=?", [JSON.stringify(claim.references), sessionId, id]);
    return true;
  }).immediate();
}

export function deleteSessionEvidence(sessionId: string): number {
  if (!existsSync(agentStoreDbPath())) return 0;
  const db = store();
  return db.transaction(() => {
    db.run("DELETE FROM evidence_notices WHERE session_id=?", [sessionId]);
    db.run("DELETE FROM deck_evidence_reviews WHERE session_id=?", [sessionId]);
    return db.run("DELETE FROM evidence_claims WHERE session_id=?", [sessionId]).changes;
  }).immediate();
}

export type DeckSourceReview = Record<string, { signature: string; excerpt: string }>;

export function readDeckSourceReviews(sessionId: string, deckId: string): Map<string, DeckSourceReview> {
  const rows = store().query<{ slide_id: string; sources: string }, [string, string]>(
    "SELECT slide_id, sources FROM deck_evidence_reviews WHERE session_id=? AND deck_id=?",
  ).all(sessionId, deckId);
  return new Map(rows.map(({ slide_id, sources }) => [slide_id, JSON.parse(sources)]));
}

export function saveDeckSourceReview(sessionId: string, deckId: string, slideId: string, review: DeckSourceReview) {
  store().run(`INSERT INTO deck_evidence_reviews (session_id, deck_id, slide_id, sources) VALUES (?, ?, ?, ?)
    ON CONFLICT(session_id, deck_id, slide_id) DO UPDATE SET sources=excluded.sources`, [sessionId, deckId, slideId, JSON.stringify(review)]);
}
