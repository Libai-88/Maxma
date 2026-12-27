import { Hono } from "hono";
import { isPluginActiveById, pluginIdForDocumentKind } from "../../../bun-sidecar/src/plugins/plugin-registry";
import { docStoreEnabled, loadDeckDocument } from "../../../bun-sidecar/src/store/doc-store";
import { normalizeDeckDoc } from "../../../bun-sidecar/src/deck/rules";
import { deckDeliveryCheck } from "../../../web/src/lib/deckComposition";
import { exportDeckToPptx } from "../../../bun-sidecar/src/tools/deck-pptx";
import { dataDir } from "../app-paths";
import { requestIsLoopback } from "../middleware/loopback";
import { locatePersistedSession, resolveExplicitWorkspaceRoot } from "../services/agent-workspace";
import { CoworkConflictError, CoworkNotFoundError, CoworkValidationError, coworkErrorResponse } from "../services/cowork-errors";
import type { CoworkRoutesDeps } from "./cowork";

function reviewSource(sessionId: unknown, deckId: unknown) {
  if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(sessionId) || sessionId === 'global' ||
      typeof deckId !== 'string' || !deckId.trim() || deckId.length > 200) {
    throw new CoworkValidationError("请选择会话中的演示文稿");
  }
  return { sessionId, deckId };
}

export function createCoworkDeckReviewRoutes(deps: CoworkRoutesDeps): Hono {
  const app = new Hono();
  const submissions = '/api/cowork/deck-submissions';
  const returnPath = '/api/cowork/tasks/:id/deck-return';

  for (const route of [submissions, returnPath]) app.use(route, async (c, next) => {
    if (!deps.enabled()) return c.json({ detail: 'Cowork 任务层未启用' }, 503);
    if (!requestIsLoopback(c)) return c.json({ detail: '演示验收仅允许本机访问' }, 403);
    c.header('Cache-Control', 'no-store');
    await next();
  });

  app.get(submissions, (c) => {
    try {
      const source = reviewSource(c.req.query('session_id'), c.req.query('deck_id'));
      return c.json({ review: deps.store().deckReviews.forSource(source) });
    } catch (error) {
      return coworkErrorResponse(c, error, 500);
    }
  });

  app.post(submissions, async (c) => {
    try {
      const body = await c.req.json().catch(() => null);
      const source = reviewSource(body?.session_id, body?.deck_id);
      const revision: unknown = body?.deck_revision;
      if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
        throw new CoworkValidationError('演示修订号无效');
      }
      const request = { ...source, revision };
      const store = deps.store().deckReviews;
      const { existing } = store.checkSubmission(request);
      if (existing) return c.json({ review: existing });
      if (!docStoreEnabled()) return c.json({ detail: '演示文档存储未启用' }, 503);
      if (!isPluginActiveById(pluginIdForDocumentKind('deck'))) {
        return c.json({ detail: '演示插件未启用' }, 403);
      }
      const live = deps.deckSourceSession?.(source.sessionId);
      const persisted = live ? null : locatePersistedSession(source.sessionId);
      if (!live && !persisted) throw new CoworkNotFoundError('原会话不存在或已删除');
      const doc = loadDeckDocument(source.sessionId);
      if (!doc || doc.payload.id !== source.deckId || doc.revision !== revision) {
        throw new CoworkConflictError('已保存的演示或修订号已变化，请同步后再提交');
      }
      if (!Array.isArray(doc.payload.slides) || doc.payload.slides.length === 0) {
        throw new CoworkValidationError('演示文稿至少需要一张幻灯片');
      }
      const deck = normalizeDeckDoc(doc.payload);
      const [blocker] = deckDeliveryCheck(deck).blockers;
      if (blocker) throw new CoworkValidationError(`演示预检未通过，第 ${blocker.slideIndex + 1} 页${blocker.message}`);
      const cwd = resolveExplicitWorkspaceRoot(live?.cwd ?? persisted?.root ?? dataDir());
      if (!cwd.ok) throw new CoworkConflictError(cwd.detail);
      const bytes = await exportDeckToPptx(deck, source.sessionId);
      if (!deps.deckSourceSession?.(source.sessionId) && !locatePersistedSession(source.sessionId)) {
        throw new CoworkNotFoundError('原会话不存在或已删除');
      }
      const current = loadDeckDocument(source.sessionId);
      if (current?.payload.id !== source.deckId || current.revision !== revision) {
        throw new CoworkConflictError('演示在导出时有新的修订，请同步后再提交');
      }
      return c.json({ review: store.submit(request, deck.title, cwd.cwd, bytes) }, 201);
    } catch (error) {
      return coworkErrorResponse(c, error, 500);
    }
  });

  app.post(returnPath, async (c) => {
    try {
      const body = await c.req.json().catch(() => null);
      if (typeof body?.artifact_id !== 'string' || typeof body.reason !== 'string') {
        throw new CoworkValidationError('请选择送审版本并填写修改意见');
      }
      const review = deps.store().deckReviews.returnForChanges(c.req.param('id'), body.artifact_id, body.reason.trim());
      return c.json({ review });
    } catch (error) {
      return coworkErrorResponse(c, error, 500);
    }
  });

  return app;
}
