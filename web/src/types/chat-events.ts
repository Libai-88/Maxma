/**
 * types/chat-events.ts — 对外门面（R13 体量拆分）。
 *
 * 定义已按域搬到 `types/chatEvents/*`（stream / usage / session / interaction / ui），
 * 联合体 `ServerEvent` 与穷尽性对账所需的全量事件仍在 `types/chatEvents/index.ts`。
 * 这个文件只保证原有 import 路径不变，改名噪音为零。
 *
 * 目录叫 chatEvents 而不是 chat：`types/chat.ts` 已被「Provider 模型信息」占用，
 * 同名目录会被它遮蔽（实测 tsc 全量报 TS2305）。
 */

export * from './chatEvents'
