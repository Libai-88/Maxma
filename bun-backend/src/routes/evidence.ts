import { Hono } from "hono";
import { requestIsLoopback } from "../middleware/loopback";
import { locatePersistedSession } from "../services/agent-workspace";
import { getWorkspaceRoot } from "../services/workspace-store";
import { evidenceFile, reconcileEvidence } from "../services/evidence";
import { confirmEvidenceClaim, dismissEvidenceNotice, listEvidenceClaims, listEvidenceNotices } from "../../../bun-sidecar/src/evidence/store";
import { cellWindow, evidenceCellValue, parseSource, readSnapshot } from "../../../bun-sidecar/src/evidence/source";
import { columnName } from "../../../bun-sidecar/src/tools/ooxml";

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
    return c.json({ claims: listEvidenceClaims(session), notices: listEvidenceNotices(session) });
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
      if (loc.kind === "text" && source.kind === "text") {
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
