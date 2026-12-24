import { graphEnabled } from "../runtime/graph-mode";
import { deleteObject, putObject } from "../store/object-store";
import { shortHash } from "./memory-doc";
import { toolReceipt } from "./tool-receipt";

export interface MemoryReceiptContext { sessionId: string }

function referenceId(sessionId: string, scope: string, source: string, id: string) {
  return `memory:${sessionId}:${shortHash(`${scope}:${source}:${id}`)}`;
}

export function memoryReceipt(context: MemoryReceiptContext | undefined, input: {
  id: string; description: string; category: string; scope?: string; source?: string;
}, replacedIds: string[] = []) {
  if (!context?.sessionId || !graphEnabled()) return {};
  const scope = input.scope ?? "persona";
  const source = input.source ?? "";
  const id = referenceId(context.sessionId, scope, source, input.id);
  try {
    putObject({ id, kind: "memory", sessionId: context.sessionId,
      title: input.description.slice(0, 160), summary: input.description.slice(0, 1_200), revision: 0,
      metadata: { memoryId: input.id, memoryScope: scope, source, category: input.category, reference: true } });
    for (const oldId of replacedIds) {
      if (oldId !== input.id) deleteObject(referenceId(context.sessionId, scope, source, oldId), context.sessionId);
    }
    return toolReceipt([id]);
  } catch (error) {
    console.warn(`[object-graph] memory reference write failed (${id}): ${String(error)}`);
    return {};
  }
}
