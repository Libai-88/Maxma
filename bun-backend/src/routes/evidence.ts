import { Hono } from "hono";
import { requestIsLoopback } from "../middleware/loopback";
import { locatePersistedSession } from "../services/agent-workspace";
import { getWorkspaceRoot } from "../services/workspace-store";
import { evidenceFile, reconcileEvidence } from "../services/evidence";
import { confirmEvidenceClaim, dismissEvidenceNotice, listEvidenceClaims, listEvidenceNotices, saveEvidenceClaims } from "../../../bun-sidecar/src/evidence/store";
import { capturePassage, cellWindow, evidenceCellValue, parseLocator, parseSource, readSnapshot } from "../../../bun-sidecar/src/evidence/source";
import { evidenceDigest } from '../../../bun-sidecar/src/evidence/deck';
import { columnName } from "../../../bun-sidecar/src/tools/ooxml";
import { openAgentStoreDb } from "../../../bun-sidecar/src/store/agent-store";
import { saveDeckSourceReview } from "../../../bun-sidecar/src/evidence/store";
import { resolveDeckEvidence } from "../../../bun-sidecar/src/evidence/deck";
import { deckEvidenceStatus, sessionEvidenceDeck } from "../services/deck-evidence";

export function createEvidenceRoutes(hasLiveSession: (id: string) => boolean) {
  const app = new Hono<{ Variables: { evidenceSession: string } }>();
  app.use("/api/evidence", guard);
  app.use("/api/evidence/*", guard);

  async function guard(c: import("hono").Context<{ Variables: { evidenceSession: string } }>, next: () => Promise<void>) {
    const session = c.req.query("session_id") ?? "";
    if (!requestIsLoopback(c)) return c.json({ message: "证据接口仅允许本机访问" }, 403);
    if (!session || (!hasLiveSession(session) && !locatePersistedSession(session))) return c.json({ message: "会话不存在" }, 404);
    c.set("evidenceSession", session);
    await next();
  }

  app.get("/api/evidence", async (c) => {
    const session = c.get("evidenceSession");
    await reconcileEvidence(session, c.req.query("reconcile") === "1");
    const notices = listEvidenceNotices(session);
    const deck = c.req.query("include_deck") === "1" && notices.length ? sessionEvidenceDeck(session) : null;
    const deckReview = deck && { deckId: deck.id, noticeKeys: deckEvidenceStatus(session, deck).notices.map(({ key }) => key) };
    return c.json({ claims: listEvidenceClaims(session), notices, deckReview });
  });

  app.post('/api/evidence/capture-pdf', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (typeof body?.rootId !== 'string' || typeof body.path !== 'string' || typeof body.quote !== 'string'
      || !body.quote.trim() || body.quote.length > 4000 || !body.path.toLowerCase().endsWith('.pdf')) {
      return c.json({ detail: '请选择一段 PDF 原文。' }, 400);
    }
    try {
      const file = evidenceFile(getWorkspaceRoot(body.rootId), body.path);
      const snapshot = await readSnapshot(file);
      if (snapshot.version !== body.version) return c.json({ detail: 'PDF 已变更，请重新打开后选择原文。' }, 409);
      const locator = parseLocator({ kind: 'pdf', page: body.page });
      const passage = capturePassage(await parseSource(file, snapshot.bytes), locator, body.quote);
      const id = evidenceDigest(JSON.stringify([body.rootId, body.path, body.page, passage.signature])).slice(0, 24);
      saveEvidenceClaims(c.get('evidenceSession'), [{ id, text: passage.excerpt, confirmed: false, references: [{
        id, rootId: body.rootId, path: body.path, baseline: passage, current: passage,
        baselineVersion: snapshot.version, version: snapshot.version, reason: null,
      }] }]);
      return c.json({ id });
    } catch (error) {
      return c.json({ detail: (error as Error).message }, 422);
    }
  });

  app.post("/api/evidence/confirm", async (c) => {
    const session = c.get("evidenceSession");
    const body = await c.req.json<{ id: string; versions: string[] }>().catch(() => null);
    if (!body || typeof body.id !== "string" || !Array.isArray(body.versions)) return c.json({ message: "核对请求无效" }, 400);
    const stable = await reconcileEvidence(session, true, body.id);
    if (!stable || !confirmEvidenceClaim(session, body.id, body.versions)) return c.json({ detail: "来源已变化或无法定位，请重新查看证据" }, 409);
    return c.json({ ok: true });
  });

  app.post("/api/evidence/dismiss", async (c) => {
    const body = await c.req.json<{ key: string }>().catch(() => null);
    if (typeof body?.key !== "string") return c.json({ message: "提醒请求无效" }, 400);
    dismissEvidenceNotice(c.get("evidenceSession"), body.key);
    return c.json({ ok: true });
  });

  app.get("/api/evidence/deck/:deck", (c) => {
    const session = c.get("evidenceSession");
    const deck = sessionEvidenceDeck(session, c.req.param("deck"));
    if (!deck) return c.json({ detail: "演示快照尚未同步" }, 404);
    const { revision, slides, notices } = deckEvidenceStatus(session, deck);
    return c.json({ revision, slides: slides.map(({ review: _review, ...slide }) => slide), notices });
  });

  app.post("/api/evidence/deck-binding", async (c) => {
    const session = c.get("evidenceSession");
    const pointer = await c.req.json<{ claimId: string; referenceId: string }>().catch(() => null);
    if (typeof pointer?.claimId !== "string" || typeof pointer.referenceId !== "string") return c.json({ detail: "出处无效" }, 400);
    if (!await reconcileEvidence(session, true, pointer.claimId)) return c.json({ detail: "来源正在更新，请重试" }, 409);
    try {
      return c.json({ binding: resolveDeckEvidence(session)(pointer).binding });
    } catch (error) {
      return c.json({ detail: error instanceof Error ? error.message : "出处无法定位" }, 409);
    }
  });

  app.post("/api/evidence/deck/:deck/:action", async (c) => {
    const session = c.get("evidenceSession");
    const deckId = c.req.param("deck");
    const action = c.req.param("action");
    if (action !== "confirm" && action !== "check-value") return c.notFound();
    const body = await c.req.json<{ slideId: string; revision: number; token: string; itemKey?: string }>().catch(() => null);
    if (!body || typeof body.slideId !== "string" || typeof body.token !== "string" || typeof body.revision !== "number"
      || (action === "check-value" && typeof body.itemKey !== "string")) {
      return c.json({ detail: "核对请求无效" }, 400);
    }
    const deck = sessionEvidenceDeck(session, deckId);
    const slide = deck?.slides.find(({ id }) => id === body.slideId);
    if (!slide || deck?.revision !== body.revision) return c.json({ detail: "演示已更新，请重新检查本页" }, 409);
    const targets = new Set(slide.elements.flatMap(({ evidence }) => evidence?.map(({ claimId }) => claimId) ?? []));
    const stable = await reconcileEvidence(session, true, targets);
    const saved = stable && openAgentStoreDb().transaction(() => {
      const latest = sessionEvidenceDeck(session, deckId);
      if (!latest || latest.revision !== body.revision) return false;
      const verified = deckEvidenceStatus(session, latest).slides.find(({ slideId }) => slideId === body.slideId);
      if (!verified || verified.token !== body.token) return false;
      if (action === "check-value") return verified.items.some((item) =>
        item.key === body.itemKey && item.chartMismatch && item.candidate !== null);
      if (!verified.canConfirm) return false;
      saveDeckSourceReview(session, deckId, body.slideId, verified.review);
      return true;
    }).immediate();
    if (!saved) return c.json({ detail: "页面或资料已更新，请重新查看差异" }, 409);
    return c.json({ ok: true });
  });

  app.get("/api/evidence/source/:claim/:reference", async (c) => {
    const session = c.get("evidenceSession");
    const claim = listEvidenceClaims(session).find(({ id }) => id === c.req.param("claim"));
    const ref = claim?.references.find(({ id }) => id === c.req.param("reference"));
    if (!ref?.current || ref.version !== c.req.query("version")) return c.json({ detail: "来源已变化或无法定位，请重新打开引用" }, 409);
    try {
      const file = evidenceFile(getWorkspaceRoot(ref.rootId), ref.path);
      const snapshot = await readSnapshot(file);
      if (snapshot.version !== ref.version) return c.json({ detail: "来源刚刚更新，请重新打开引用" }, 409);
      const loc = ref.current.locator;
      if (loc.kind === "pdf") {
        return new Response(new Uint8Array(snapshot.bytes), { headers: { "Content-Type": "application/pdf", "Cache-Control": "no-store" } });
      }
      const source = await parseSource(file, snapshot.bytes);
      if ((loc.kind === "text" || loc.kind === 'docx') && source.kind === loc.kind) {
        const first = Math.max(1, loc.start - 4);
        return c.json({ first, lines: source.lines.slice(first - 1, loc.end + 4) });
      }
      if (loc.kind === "xlsx" && source.kind === "xlsx") {
        const sheet = source.workbook.find(({ name }) => name === loc.sheet)!;
        const bounds = cellWindow(loc.range);
        const left = Math.max(0, bounds.left - 2);
        const right = Math.min(16383, bounds.right + 2);
        const columns = Array.from({ length: right - left + 1 }, (_, index) => columnName(left + index));
        if (!columns.includes(loc.keyColumn)) {
          columns.push(loc.keyColumn);
          columns.sort((a, b) => a.length - b.length || a.localeCompare(b));
        }
        const rows = new Map(sheet.rows.map((row) => [row.number, new Map(row.cells.map((cell) => [cell.reference, cell]))]));
        const data = (row: number) => columns.map((column) => {
          const cell = rows.get(row)?.get(column + row);
          return cell ? evidenceCellValue(cell.value, cell.style) : "";
        });
        const first = Math.max(1, bounds.top - 3);
        const rowNumbers = Array.from({ length: bounds.bottom - first + 4 }, (_, index) => first + index).filter((row) => row <= 1048576);
        if (!rowNumbers.includes(loc.headerRow)) rowNumbers.unshift(loc.headerRow);
        return c.json({ columns, rows: rowNumbers.map((row) => ({ row, cells: data(row) })), bounds: {
          ...bounds, left: columns.indexOf(columnName(bounds.left)), right: columns.indexOf(columnName(bounds.right)),
        } });
      }
      return c.json({ detail: "来源格式不可读" }, 422);
    } catch {
      return c.json({ detail: "来源文件无法读取" }, 409);
    }
  });

  return app;
}
