/**
 * routes/sessions.ts — 会话 REST 门面（R13 体量拆分）。
 *
 * 42 条路由已按域搬到 `routes/sessions/*`（10 个 register 模块 + shared + context），
 * 这个文件只保证 `createSessionsRoutes` 的 import 路径不变。
 */

export { createSessionsRoutes } from './sessions/index'
export type { SessionHub, SessionsDeps } from './sessions/shared'
