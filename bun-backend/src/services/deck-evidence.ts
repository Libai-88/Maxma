import type { DeckDoc, DeckSlide } from "../../../web/src/types/deck";
import { normalizeDeckDoc } from "../../../web/src/lib/deckLayouts";
import { chartEvidenceKey } from "../../../web/src/lib/deckComposition";
import { verifiedThreshold } from "../../../web/src/lib/deckEvidenceLayouts";
import { deckPointMeasure, evidenceDigest } from "../../../bun-sidecar/src/evidence/deck";
import { listEvidenceClaims, readDeckSourceReviews, type DeckSourceReview } from "../../../bun-sidecar/src/evidence/store";
import { loadDeckSnapshot } from "../../../bun-sidecar/src/store/agent-store";
import { loadDeckDocument } from "../../../bun-sidecar/src/store/doc-store";

export function sessionEvidenceDeck(sessionId: string, id?: string): DeckDoc | null {
  const document = loadDeckDocument(sessionId);
  if (document) return !id || document.payload.id === id ? normalizeDeckDoc(document.payload) : null;
  if (!id) return null;
  const stored = loadDeckSnapshot(id);
  return stored?.sessionId === sessionId ? normalizeDeckDoc(stored.deck) : null;
}

export function deckEvidenceStatus(sessionId: string, deck: DeckDoc) {
  const claims = new Map(listEvidenceClaims(sessionId).map((claim) => [claim.id, claim]));
  const reviews = readDeckSourceReviews(sessionId, deck.id);
  const notices = new Map<string, { key: string; path: string; slideIds: string[] }>();
  function inspect(slide: DeckSlide) {
    const slideId = slide.id;
    const acknowledged = reviews.get(slideId) ?? {};
    const review: DeckSourceReview = {};
    const fingerprint: unknown[] = [];
    const items = slide.elements.flatMap((element) => {
      if (!element.evidence?.length || (element.type !== "text" && element.type !== "chart")) return [];
      const contents = element.type === "text" ? element.text : chartEvidenceKey(element);
      fingerprint.push([element.id, contents]);
      const items = element.evidence.map((binding) => {
        const { claimId, referenceId, point } = binding;
        const key = JSON.stringify([element.id, claimId, referenceId, point, binding.signature]);
        const previous = acknowledged[key] ?? binding;
        const ref = claims.get(claimId)?.references.find(({ id }) => id === referenceId) ?? null;
        const signature = ref?.current ? evidenceDigest(ref.current.signature) : null;
        if (signature && ref?.current) review[key] = { signature, excerpt: ref.current.excerpt };
        const reason = !ref?.current ? (ref?.reason ?? "unavailable") : signature !== previous.signature ? "changed" : null;
        const gap = element.role === "gap-target" ? slide.gap : undefined;
        const measure = (point || gap) && ref?.current ? deckPointMeasure(ref.current) : null;
        const pointIndex = element.type === "chart" && point ? element.labels.indexOf(point) : -1;
        const value = gap && ref?.current ? verifiedThreshold(ref.current.excerpt, measure, gap.metric, gap.unit)
          : element.type === "chart" && element.series.length === 1 && pointIndex >= 0 &&
            measure && measure.label === point && measure.header === element.series[0]?.name ? measure.value : null;
        const candidate = (gap || element.role === "gap-chart") && value !== null && value < 0 ? null : value;
        const chartValue = gap ? gap.target : element.type === "chart" && pointIndex >= 0 ? element.series[0]?.values[pointIndex] ?? null : null;
        const chartMismatch = (element.type === "chart" || !!gap) && (candidate === null || candidate !== chartValue);
        fingerprint.push([key, ref?.version, signature, reason]);
        const noticeKey = reason && ref ? JSON.stringify([ref.rootId, ref.path, ref.contentVersion ?? ref.noticeVersion ?? ref.version]) : null;
        if (noticeKey && ref) {
          const notice = notices.get(noticeKey) ?? { key: noticeKey, path: ref.path, slideIds: [] };
          if (!notice.slideIds.includes(slideId)) notice.slideIds.push(slideId);
          notices.set(noticeKey, notice);
        }
        return {
          key, elementId: element.id, elementLabel: element.type === "text" ? element.text : (element.series[0]?.name ?? ""),
          claimId, referenceId, point, reason, noticeKey, previousExcerpt: previous.excerpt, chartMismatch, chartValue, candidate, gapTarget: !!gap,
          ref: ref && { id: ref.id, path: ref.path, version: ref.version,
            current: ref.current && { locator: ref.current.locator, excerpt: ref.current.excerpt } },
        };
      });
      if (element.type === "chart") {
        const complete = element.chartType !== "pie" && element.series.length === 1 &&
          element.series[0]?.values.length === element.labels.length &&
          new Set(element.labels).size === element.labels.length &&
          items.length === element.labels.length && element.labels.every((label) => items.some(({ point }) => point === label));
        if (!complete) for (const item of items) { item.chartMismatch = true; item.candidate = null; }
      }
      return items;
    });
    const pending = items.some(({ reason, chartMismatch }) => !!reason || chartMismatch);
    const canConfirm = pending && items.every(({ ref, chartMismatch }) => !!ref?.current && !chartMismatch);
    return { slideId, items, pending, canConfirm, token: evidenceDigest(JSON.stringify(fingerprint)), review };
  }
  const slides = deck.slides.map(inspect).filter(({ items }) => items.length > 0);
  return { revision: deck.revision, slides, notices: [...notices.values()] };
}
