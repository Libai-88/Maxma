import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deckEvidenceStatus } from "../src/services/deck-evidence";
import { closeAgentStoreDbs, saveDeckSnapshot } from "../../bun-sidecar/src/store/agent-store";
import { confirmEvidenceClaim, saveDeckSourceReview, saveEvidenceClaims, updateEvidenceSource } from "../../bun-sidecar/src/evidence/store";
import { capturePassage } from "../../bun-sidecar/src/evidence/source";
import { resolveDeckEvidence } from "../../bun-sidecar/src/evidence/deck";
import { compileDeckBrief } from "../../web/src/lib/deckComposition";
import { applyDeckOperations } from "../../web/src/lib/deckOperations";

const folder = mkdtempSync(join(tmpdir(), "maxma-ppt-evidence-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

test("a single changed XLSX cell affects only the chart and a separate recommendation page", () => {
  const previousDb = process.env.MAXMA_AGENT_STORE_DB;
  process.env.MAXMA_AGENT_STORE_DB = join(folder, "test.db");
  try {
    function source(amount: number, label: string) {
      return capturePassage({ kind: "xlsx", workbook: [{ name: "华东", rows: [
        { number: 1, cells: [{ reference: "A1", value: "项目" }, { reference: "F1", value: "确认订单（单）" }] },
        { number: 125, cells: [{ reference: "A125", value: label }, { reference: "F125", value: String(amount) }] },
      ] }] }, { kind: "xlsx", sheet: "华东", range: "F125", headerRow: 1, keyColumn: "A" });
    }
    const session = "session-test";
    const make = (name: string, initial: ReturnType<typeof source>, path: string) => {
      const claimId = name.repeat(24);
      const referenceId = name.repeat(23) + "a";
      saveEvidenceClaims(session, [{ id: claimId, text: name, confirmed: false, references: [
        { id: referenceId, rootId: "root", path, baseline: initial, current: initial, baselineVersion: "one", version: "one", reason: null },
      ] }]);
      return { claimId, referenceId };
    };
    const pilot = make("1", source(86, "试点"), "sales.xlsx");
    const control = make("2", source(96, "对照"), "sales.xlsx");
    const other = make("3", capturePassage({ kind: "text", lines: ["保留门槛"] }, { kind: "text", start: 1, end: 1 }), "notes.md");
    const { deck } = compileDeckBrief({ title: "试点", audience: "评审", objective: "决策", pages: [
      { title: "政策门槛", evidence: [{ source: other }] },
      { title: "试点订单仍低于对照组", kind: "comparison", metric: "确认订单", points: [
        { label: "试点", unit: "单", value: 86, source: pilot }, { label: "对照", unit: "单", value: 96, source: control },
      ] },
      { title: "会议纪要", evidence: [{ source: other }] },
      { title: "建议暂缓扩大", evidence: [{ source: pilot }] },
    ] }, () => null, resolveDeckEvidence(session));
    expect(deck.slides.every(({ notes }) => !notes)).toBe(true);
    expect(saveDeckSnapshot(session, deck).saved).toBe(true);
    const index = (status: ReturnType<typeof deckEvidenceStatus>) => status.slides.filter(({ pending }) => pending).map(({ slideId }) =>
      deck.slides.findIndex(({ id }) => id === slideId) + 1);
    expect(index(deckEvidenceStatus(session, deck))).toEqual([]);
    updateEvidenceSource(session, "root", "sales.xlsx", "two", (reference) => ({
      reason: reference.id === pilot.referenceId ? "changed" : null, current: reference.id === pilot.referenceId ? source(94, "试点") : reference.current,
    }));
    const changed = deckEvidenceStatus(session, deck);
    expect(index(changed)).toEqual([2, 4]);
    expect(changed.notices.map(({ slideIds }) => slideIds)).toEqual([[deck.slides[1]!.id, deck.slides[3]!.id]]);
    expect(changed.slides[1]?.canConfirm).toBe(false);
    expect(changed.slides[1]?.items[0]).toMatchObject({ chartValue: 86, candidate: 94, chartMismatch: true });
    expect(confirmEvidenceClaim(session, pilot.claimId, ["two"])).toBe(true);
    expect(resolveDeckEvidence(session)(pilot).binding.excerpt).toContain("86");
    expect(index(deckEvidenceStatus(session, deck))).toEqual([2, 4]);
    const chart = deck.slides[1]!.elements.find((element) => element.type === "chart");
    if (!chart || chart.type !== "chart") throw new Error("Missing chart");
    chart.series[0]!.values[0] = 94;
    const updated = deckEvidenceStatus(session, deck);
    expect(updated.slides[1]?.canConfirm).toBe(true);
    saveDeckSourceReview(session, deck.id, deck.slides[1]!.id, updated.slides[1]!.review);
    expect(index(deckEvidenceStatus(session, deck))).toEqual([4]);
    deck.slides[3]!.elements = [];
    expect(index(deckEvidenceStatus(session, deck))).toEqual([]);

    const processDeck = compileDeckBrief({ title: "试点", audience: "评审", objective: "决策", pages: [
      { kind: "process", title: "下一步", bullets: ["复核", "评审"], evidence: [{ source: other }] },
      { title: "试点范围" },
    ] }, () => null, resolveDeckEvidence(session)).deck;
    const originalTitle = processDeck.slides[0]!.elements.find((element) => element.evidence?.length);
    const relayout = applyDeckOperations(processDeck, [{ op: "update_slide", slideId: processDeck.slides[0]!.id, patch: { bullets: ["取数", "复核"] } }]);
    expect(relayout.deck.slides[0]!.elements.find((element) => element.evidence?.length))
      .toMatchObject({ id: originalTitle?.id, evidence: originalTitle?.evidence });
  } finally {
    closeAgentStoreDbs();
    if (previousDb === undefined) delete process.env.MAXMA_AGENT_STORE_DB;
    else process.env.MAXMA_AGENT_STORE_DB = previousDb;
  }
});
