/**
 * routes/sessions/index.ts — 会话路由的组装入口（R13 体量拆分）。
 *
 * 调用顺序必须与拆分前的 `sessions.ts` 逐条一致：注册顺序决定 middleware
 * （`:sessionId` 自动接回）与静态路由（`/history`、`/batch-delete`）谁先匹配，
 * 重排会把 404/500 的语义悄悄换掉。
 */

import { Hono } from "hono";

import { createSessionsRouteContext } from "./context";
import type { SessionsDeps } from "./shared";
import { registerSessionCreate } from "./register-session-create";
import { registerSessionRead } from "./register-session-read";
import { registerModelControls } from "./register-model-controls";
import { registerMessages } from "./register-messages";
import { registerContext } from "./register-context";
import { registerTree } from "./register-tree";
import { registerCloneImport } from "./register-clone-import";
import { registerEntriesName } from "./register-entries-name";
import { registerRuntimeControls } from "./register-runtime-controls";
import { registerNextPrompts } from "./register-next-prompts";
import { registerDeckReflow } from "./register-deck-reflow";
import { registerOfficeSelection } from './register-office-selection';
import { registerIntrospection } from "./register-introspection";

export type { SessionHub, SessionsDeps } from "./shared";

/**
 * 顺序对应拆分前原文：
 *   create/history（245-307）→ 自动接回中间件（309-327）→ resume/list/detail（329-392）
 *   → 模型与权限（394-453）→ 消息（455-541）→ 上下文（543-655）→ 会话树（657-746）
 *   → 克隆/导入（748-814）→ 条目/队列/重命名（816-866）
 *   → 运行期控制（868-1050）→ 自省与导出（1052-1194）
 */
export function createSessionsRoutes(deps: SessionsDeps): Hono {
  const app = new Hono();
  const ctx = createSessionsRouteContext(app, deps);

  registerSessionCreate(ctx);
  registerSessionRead(ctx);
  registerModelControls(ctx);
  registerMessages(ctx);
  registerContext(ctx);
  registerTree(ctx);
  registerCloneImport(ctx);
  registerEntriesName(ctx);
  registerRuntimeControls(ctx);
  registerNextPrompts(ctx);
  registerDeckReflow(ctx);
  registerOfficeSelection(ctx);
  registerIntrospection(ctx);

  return app;
}
