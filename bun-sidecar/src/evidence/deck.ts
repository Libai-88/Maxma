import { createHash } from "node:crypto";
import type { DeckEvidenceBinding, DeckEvidencePointer } from "../../../web/src/types/deck";
import type { DeckEvidenceResolver, DeckSourceMeasure } from "../../../web/src/lib/deckComposition";
import { listEvidenceClaims, type EvidenceReference } from "./store";
import { cellWindow, evidenceCellValue, normalizeQuote, type Passage } from "./source";

export const evidenceDigest = (text: string) => createHash("sha256").update(text).digest("hex");

export function deckPointMeasure(passage: Passage | null): DeckSourceMeasure | null {
  if (passage?.locator.kind !== "xlsx") return null;
  const { left, right, top, bottom } = cellWindow(passage.locator.range);
  if (left !== right || top !== bottom) return null;
  const [headers, keys, values] = JSON.parse(passage.signature) as [string[][], string[][], string[][][]];
  const [raw, , format] = values?.[0]?.[0] ?? [];
  const label = normalizeQuote(keys?.[0]?.[0] ?? "");
  const header = normalizeQuote(headers?.[0]?.[0] ?? "").replace(/\(([^()]*)\)\s*$/, "（$1）");
  const formatted = raw ? evidenceCellValue(raw, format) : "";
  const number = /^(?:[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?)(?:%|（格式 .+）)?$/i.exec(formatted);
  if (!label || !header || !number || !raw) return null;
  const value = formatted.endsWith("%") ? Number(formatted.slice(0, -1)) : Number(raw);
  return Number.isFinite(value) ? { label, header, value } : null;
}

export function makeDeckBinding(pointer: DeckEvidencePointer, ref: EvidenceReference, current = false): DeckEvidenceBinding {
  if (!ref.current) throw new Error("所选出处已无法定位，请先检查资料");
  const adopted = current ? ref.current : ref.original ?? ref.baseline;
  return { claimId: pointer.claimId, referenceId: pointer.referenceId,
    signature: evidenceDigest(adopted.signature), excerpt: adopted.excerpt };
}

export function resolveDeckEvidence(sessionId: string): DeckEvidenceResolver {
  let claims: ReturnType<typeof listEvidenceClaims> | undefined;
  return (pointer) => {
    claims ??= listEvidenceClaims(sessionId);
    const claim = claims.find(({ id }) => id === pointer.claimId);
    const ref = claim?.references.find(({ id }) => id === pointer.referenceId);
    if (!claim || !ref) throw new Error("出处不属于当前会话。请使用 material_evidence 保存后返回的 claimId 和 referenceId");
    return { binding: makeDeckBinding(pointer, ref), currentBinding: makeDeckBinding(pointer, ref, true),
      measure: deckPointMeasure(ref.current), claimText: claim.text };
  };
}
