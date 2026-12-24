/**
 * 演示文稿的纯规则：浏览器与后端共用同一份实现。
 *
 * 这些模块只依赖纯 TS（`deckTextMetrics` 的 canvas 测量不引用 DOM 类型库，在 Bun 里
 * 自动走估算分支），所以后端可以直接 import 前端的库——不抄第二份规则，也就不会出现
 * 「面板里排得开、后端算出来排不开」这种两边不一致。
 *
 * 共享边界只在这个文件收口：别处要加共享能力，先在这里登记。
 */

export { normalizeDeckDoc } from "../../../web/src/lib/deckLayouts";
export { applyDeckOperations, summarizeDeck } from "../../../web/src/lib/deckOperations";
export { auditDeck } from "../../../web/src/lib/deckAudit";
export { exportRubricBlockers } from "../../../web/src/lib/deckRubric";
export { preflightDeck } from "../../../web/src/lib/deckPreflight";
export { buildDeckFromCreate } from "../../../web/src/lib/deckCreate";
export {
  applyRunbookOperation,
  buildBlockers,
  exportBlockers,
  runbookSummary,
  RUNBOOK_OPERATIONS,
} from "../../../web/src/lib/runbook";
export type { RunbookState } from "../../../web/src/lib/runbook";
export type { DeckDoc, DeckSummary } from "../../../web/src/types/deck";
