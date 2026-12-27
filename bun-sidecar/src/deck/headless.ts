/**
 * 无面板时的演示执行：当前会话的演示面板不在线（没开窗口、没打开工作台、
 * 或面板崩了），工具层不再干等 20 秒超时失败，改由这里用**与浏览器同一份纯规则**
 * （./rules.ts）执行，结果写进会话快照并广播 `deck_project_patch`，
 * 之后挂载的面板或另一个窗口会跟上。
 *
 * 边界：需要浏览器画布的事做不了——`render`（视觉复查）与 `add_icon`（字形转图）
 * 都显式报错，让调用方知道要等面板在线，而不是悄悄给出半份结果。
 */
import crypto from "node:crypto";

import {
  applyDeckOperations,
  applyRunbookOperation,
  auditDeck,
  buildBlockers,
  buildDeckFromCreate,
  exportBlockers,
  exportRubricBlockers,
  normalizeDeckDoc,
  runbookSummary,
  summarizeDeck,
  RUNBOOK_OPERATIONS,
} from "./rules";
import type { DeckDoc, DeckSummary, RunbookState } from "./rules";
import { loadSessionDeck, saveDeckSnapshot } from "../store/agent-store";
import { docStoreEnabled, loadDeckDocument, saveDocument } from "../store/doc-store";
import { deckDeliveryCheck } from "../../../web/src/lib/deckComposition";
import type { DeckCommandAction, DeckCommandReply } from "../tools/deck-broker";

export interface DeckHeadlessContext {
  sessionId: string;
  sendEvent: (sessionId: string, event: { type: string; payload: Record<string, unknown> }) => void;
}

/** 面板侧 bridge 的 CONTENT_OPS：这些操作会改变页面内容，受工作流闸门约束。 */
const CONTENT_OPS = new Set([
  "add_slide",
  "add_template_page",
  "add_image",
  "add_icon",
  "add_table",
  "add_element",
]);

function isRunbookOp(operation: unknown): boolean {
  return Boolean(
    operation
    && typeof operation === "object"
    && !Array.isArray(operation)
    && RUNBOOK_OPERATIONS.has(String((operation as { op?: unknown }).op ?? "")),
  );
}

function opName(operation: unknown): string {
  return operation && typeof operation === "object" && !Array.isArray(operation)
    ? String((operation as { op?: unknown }).op ?? "")
    : "";
}

function publicSummary(deck: DeckDoc, summary: DeckSummary): DeckSummary {
  return { ...summary, deckId: deck.id, revision: deck.revision };
}

function runbookOf(deck: DeckDoc): unknown {
  return runbookSummary(deck.runbook, deck.revision);
}

function currentDeck(sessionId: string): DeckDoc | null {
  const stored = docStoreEnabled() ? loadDeckDocument(sessionId) : loadSessionDeck(sessionId);
  if (!stored) return null;
  return { ...normalizeDeckDoc("payload" in stored ? stored.payload : stored.deck), revision: stored.revision };
}

function loadDeck(sessionId: string): DeckDoc {
  const deck = currentDeck(sessionId);
  if (deck) return deck;
  throw new Error("当前会话还没有演示文稿快照：面板不在线，请先用 deck_create 新建（或让面板打开一次以同步已有文稿）");
}

function persist(context: DeckHeadlessContext, deck: DeckDoc, previous: DeckDoc | null): void {
  const store = docStoreEnabled() ? saveDocument({
    sessionId: context.sessionId, kind: "deck", payload: deck, revision: deck.revision, baseRevision: previous?.revision ?? null,
  }) : saveDeckSnapshot(context.sessionId, deck);
  if (!store.saved) throw new Error(`演示文稿保存失败（${store.reason ?? "unknown"}）：请先 deck_read 后重试`);
  if (docStoreEnabled()) saveDeckSnapshot(context.sessionId, deck);
  context.sendEvent(context.sessionId, {
    type: "deck_project_patch",
    payload: {
      request_id: crypto.randomUUID().replace(/-/g, ""),
      deck,
      ...(previous ? { base_updated_at: previous.updatedAt } : {}),
    },
  });
}

function createAction(context: DeckHeadlessContext, args: Record<string, unknown>): Record<string, unknown> {
  const previous = currentDeck(context.sessionId);
  const deck = buildDeckFromCreate(args);
  if (previous) deck.revision = previous.revision + 1;
  persist(context, deck, previous);
  const summary = summarizeDeck(deck, deck.slides[0]?.id ?? null);
  return {
    deckId: deck.id,
    title: deck.title,
    revision: deck.revision,
    summary: publicSummary(deck, summary),
    designReview: auditDeck(deck),
    runbook: runbookOf(deck),
    deck,
  };
}

function readAction(context: DeckHeadlessContext): Record<string, unknown> {
  const deck = loadDeck(context.sessionId);
  const summary = summarizeDeck(deck, deck.slides[0]?.id ?? null);
  return { ...summary, designReview: auditDeck(deck), runbook: runbookOf(deck) };
}

function applyAction(context: DeckHeadlessContext, args: Record<string, unknown>): Record<string, unknown> {
  const previous = loadDeck(context.sessionId);
  let deck = previous;
  const baseUpdatedAt = previous.updatedAt;
  if (typeof args.baseRevision === "number" && args.baseRevision !== previous.revision) {
    throw new Error(`演示文稿版本冲突：当前 revision=${previous.revision}`);
  }
  const rawList = Array.isArray(args.operations) ? args.operations : [];
  const runbookOps = rawList.filter(isRunbookOp);
  const contentOps = rawList.filter((item) => !isRunbookOp(item));

  if (runbookOps.length > 0) {
    let next: RunbookState | undefined = deck.runbook;
    for (const operation of runbookOps) {
      next = applyRunbookOperation(next, operation as Record<string, unknown>);
    }
    if (next !== deck.runbook) deck = { ...deck, runbook: next!, updatedAt: Date.now() };
  }
  if (contentOps.some((item) => opName(item) === "add_icon")) {
    throw new Error("add_icon 要把图标画成 PNG（依赖浏览器画布），面板不在线时无法执行；请先打开演示面板后重试，或改用 add_image 配 imagePath");
  }
  if (!deck.composed && contentOps.some((item) => CONTENT_OPS.has(opName(item)))) {
    const blockers = buildBlockers(deck.runbook);
    if (blockers.length > 0) throw new Error(blockers.map((item) => item.message).join("；"));
  }

  const baseRevision = typeof args.baseRevision === "number" && Number.isFinite(args.baseRevision)
    ? args.baseRevision
    : undefined;
  const selectedSlideId = deck.slides[0]?.id ?? null;
  let changed = deck !== previous;
  let addedSlideIds: string[] = [];
  let addedElementIds: string[] = [];
  let touchedSlideIds: string[] = [];
  let messages: string[] = runbookOps.length > 0 ? ["工作流已更新"] : [];
  let selection = selectedSlideId;

  if (contentOps.length > 0) {
    const applied = applyDeckOperations(deck, contentOps, {
      ...(typeof baseRevision === "number" ? { baseRevision } : {}),
      ...(selectedSlideId ? { defaultSlideId: selectedSlideId } : {}),
    });
    deck = applied.deck;
    changed = changed || applied.changed;
    addedSlideIds = applied.addedSlideIds;
    addedElementIds = applied.addedElementIds;
    touchedSlideIds = applied.touchedSlideIds;
    messages = [...messages, ...applied.messages];
    selection = applied.selectedSlideId;
  }
  if (changed) {
    if (deck.revision === previous.revision) deck = { ...deck, revision: previous.revision + 1 };
    persist(context, deck, previous);
  }

  const summary = summarizeDeck(deck, selection);
  return {
    changed,
    addedSlideIds,
    addedElementIds,
    touchedSlideIds,
    selectedSlideId: selection,
    messages,
    revision: deck.revision,
    summary: publicSummary(deck, summary),
    designReview: auditDeck(deck),
    runbook: runbookOf(deck),
    baseUpdatedAt,
    deck,
  };
}

function importAction(context: DeckHeadlessContext, args: Record<string, unknown>): Record<string, unknown> {
  const previous = currentDeck(context.sessionId);
  const normalized = normalizeDeckDoc(args.deck);
  const deck: DeckDoc = { ...normalized, revision: Math.max(normalized.revision, previous?.revision ?? 0) + 1, updatedAt: Date.now() };
  persist(context, deck, previous);
  const summary = summarizeDeck(deck, deck.slides[0]?.id ?? null);
  return {
    deckId: deck.id,
    title: deck.title,
    revision: deck.revision,
    warnings: deck.importWarnings ?? [],
    summary: publicSummary(deck, summary),
    designReview: auditDeck(deck),
    runbook: runbookOf(deck),
    deck,
  };
}

function exportAction(context: DeckHeadlessContext): Record<string, unknown> {
  const deck = loadDeck(context.sessionId);
  const report = deckDeliveryCheck(deck);
  const designReview = auditDeck(deck);
  const rubricBlockers = exportRubricBlockers(designReview.issues);
  const runbookBlockers = deck.composed ? [] : exportBlockers(deck.runbook, deck.revision, rubricBlockers);
  return {
    deck,
    slides: deck.slides.length,
    preflight: {
      blockers: [
        ...report.blockers.slice(0, 6).map(({ code, slideIndex, message }) => ({ code, slideIndex, message })),
        ...runbookBlockers.map((item) => ({ code: item.code, slideIndex: -1, message: item.message })),
      ],
      blockerCount: report.blockers.length + runbookBlockers.length,
      warningCount: report.warnings.length,
    },
    designReview,
    runbook: runbookOf(deck),
  };
}

const PANEL_ONLY: Partial<Record<DeckCommandAction, string>> = {
  render: "页面渲染（视觉复查）需要浏览器画布：请打开演示面板后重试 deck_read visual=true",
  icons: "图标字形检索走面板通道：请打开演示面板后重试",
};

function dispatch(
  context: DeckHeadlessContext,
  action: DeckCommandAction,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const panelOnly = PANEL_ONLY[action];
  if (panelOnly) throw new Error(panelOnly);
  if (action === "create") return createAction(context, args);
  if (action === "read") return readAction(context);
  if (action === "apply") return applyAction(context, args);
  if (action === "import") return importAction(context, args);
  if (action === "compose-preview") return { base: compositionBase(currentDeck(context.sessionId)), rendered: [], images: [] };
  if (action === "compose-publish") {
    if (JSON.stringify(compositionBase(currentDeck(context.sessionId))) !== JSON.stringify(args.base)) {
      throw new Error("生成期间演示已修改，已保留原稿");
    }
    return importAction(context, args);
  }
  if (action === "export") return exportAction(context);
  throw new Error(`无面板通路不支持演示动作 ${action}`);
}

function compositionBase(deck: DeckDoc | null) {
  return deck ? [deck.id, deck.revision, deck.updatedAt] : null;
}

export async function runDeckHeadless(
  context: DeckHeadlessContext,
  action: DeckCommandAction,
  args: Record<string, unknown>,
): Promise<DeckCommandReply> {
  try {
    return { ok: true, result: dispatch(context, action, args) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
