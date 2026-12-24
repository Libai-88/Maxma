/**
 * 把一次 `deck_apply` 的操作切成若干小批。
 *
 * 技能原先要求「逐页一次 deck_apply」是为了让用户在面板里看见进度；代价是每页
 * 一次模型往返。切成小批后，一次工具调用可以带 3–5 页，面板仍然逐页亮起来——
 * 用户看得见的进度与模型要付的往返次数是两件事，不该绑在同一个约束上。
 *
 * 会开新页的操作单独成批，保证每一页都是独立可见的一步。
 */

const SLIDE_OPENING_OPS = new Set(['add_slide', 'add_template_page', 'duplicate_slide'])

export function chunkDeckOperations(operations: readonly unknown[], maxOpsPerChunk = 2): unknown[][] {
  const chunks: unknown[][] = []
  for (const operation of operations) {
    const op = String((operation as { op?: unknown } | null)?.op ?? '')
    const last = chunks[chunks.length - 1]
    if (!last || last.length >= maxOpsPerChunk || SLIDE_OPENING_OPS.has(op)) {
      chunks.push([operation])
    } else {
      last.push(operation)
    }
  }
  return chunks
}
