# R13 — 四个巨型文件拆分（方案）

日期：2026-12-14
基线：`be207ece`（feat/pi-tool-discovery）
触发：`scripts/check-file-size-budget.mjs` 报 4 个 >800 行文件，且基线为空（`files: {}`），守卫处于"一跑就红"状态。

## 一、现状与目标

| 文件 | 行数 | 性质 | 风险 |
| --- | --- | --- | --- |
| `web/src/types/chat-events.ts` | 828 | 纯类型声明，仅 2 个文件 import | ★（零运行时） |
| `bun-backend/src/routes/sessions.ts` | 1194 | 42 条路由 + 4 个工具函数 | ★★（注册顺序敏感） |
| `bun-sidecar/src/kernel/bridge-pi.ts` | 902 | 已有 `kernel/bridge/*` 11 个模块，本文件是"门面 + 两个大函数" | ★★（闭包状态多，但有 contract 测试） |
| `web/src/hooks/useChat.ts` | 892 | 一个 React hook，内部 24 个闭包函数 | ★★★（闭包共享状态） |

目标：四个文件都降到 800 行以下（实际目标 ≤ 300 行/文件），**对外 API 与行为零变化**，拆分后 `--write` 把基线收紧到 `files: {}`（0 offender），让棘轮重新生效。

## 二、执行顺序（低风险 → 高风险，每步独立提交）

### 第 0 步：先把基线记上（防误报）

`node scripts/check-file-size-budget.mjs --write` → 写入当前 4 个 offender。
理由：拆分过程中文件会短暂变多/变少，先把"存量"记账，守卫才不会在中间态误判；拆完再 `--write` 收紧。

### D1 `chat-events.ts`（828 → 门面 ≤ 40 + 5 个模块）

目录 `web/src/types/chat/`：

| 新文件 | 内容（按现有区段搬） | 预估 |
| --- | --- | --- |
| `stream.ts` | Token / Thinking* / Tool* / Retry* / BashExecutionUpdate / Answer / Done | ~210 |
| `usage.ts` | PiUsage / LlmUsage / TurnUsage / RateLimitDetails / ContextUsage / ContextCompressed / Compaction* | ~180 |
| `session.ts` | ThinkingStart? / Notice / SessionDiagnostics / Pong / QueueUpdate / SessionReplaced / CustomMessage / Irc | ~170 |
| `interaction.ts` | AskUser / Plan* / PlanCard / Artifact / Goal / Checkpoint / ExtensionUiRequest | ~220 |
| `index.ts` | barrel，re-export 全部 + 现存的联合类型（ServerEvent 等） | ~60 |

`types/chat-events.ts` 保留为纯 re-export 门面（≤40 行），callers 不动（只有 2 处引用）。

**为什么保留门面**：这两个 import 点（`types/index.ts`、`api.ts` 一类）是公共类型入口，改路径会把一次"搬家"变成跨文件改名，收益为零、噪音很大。

### D2 `routes/sessions.ts`（1194 → 8 个注册器 + shared + index）

目录 `bun-backend/src/routes/sessions/`。**关键约束：Hono 的注册顺序必须与现在逐条一致**（`/api/sessions/history` 在 `/:sessionId` 之前、`batch-delete` 在 `/:sessionId` 之后），所以按**连续行区间**切，不按语义重排：

| 新文件 | 行区间 | 路由 | 预估 |
| --- | --- | --- | --- |
| `shared.ts` | 34-155 | `sessionCreatedAt` / `SessionHub` / `SessionsDeps` / `firstUserText` / `permissionModeView` / `callRpc` | ~150 |
| `register-lifecycle.ts` | 245-396 | create / history / resume / list / get | ~160 |
| `register-model-controls.ts` | 397-455 | permission-mode(GET/PUT) / cycle-model | ~70 |
| `register-messages.ts` | 456-543 | messages / message-image / last-assistant-text / undo | ~100 |
| `register-context.ts` | 544-663 | recap / compact / context-usage | ~130 |
| `register-tree.ts` | 664-775 | tree / tree label / navigate / fork | ~120 |
| `register-import-name.ts` | 776-872 | import / entries / queue-clear / name | ~110 |
| `register-runtime.ts` | 873-1056 | compact abort / thinking-levels / thinking cycle / shell / shell abort / retry abort / reload / context-edit | ~190 |
| `register-introspection.ts` | 1057-1194 | state / prompt-templates / commands / stats / export jsonl / export / delete messages / delete / batch-delete / clear-temp | ~150 |
| `index.ts` | — | `createSessionsRoutes` 依次调用上述 8 个注册器 | ~40 |

`routes/sessions.ts` 保留一行 re-export（`export { createSessionsRoutes } from './sessions/index'` + 类型），6 个 import 点不动。

### D3 `bridge-pi.ts`（902 → 门面 ≤ 80 + 4 个模块）

目录沿用已有的 `bun-sidecar/src/kernel/bridge/`：

| 新文件 | 内容 | 预估 |
| --- | --- | --- |
| `subscribe.ts` | `subscribePiSession`（含 TOOL-LOOP-GUARD 计数与事件映射） | ~140 |
| `runtime-host.ts` | `MaxmaRuntimeHost` 类 | ~45 |
| `create-session.ts` | `handlePiCreateSession`（490 行的顺序装配函数，整段搬，不再强拆） | ~540 |
| `session-rpc.ts` | `handlePiSessionRpc` | ~200 |

`bridge-pi.ts` 只剩 import/export 门面：保留 `export { MAX_TOOL_CALLS_PER_TURN }`、`export { handlePiPackagesRpc }`、`export type { PiBridgeDeps, PiBridgeIo, PiSessionRecord, RpcContext, PiPendingPlan }` 与原三个函数导出。18 个 import 点不动。

**为什么不继续拆 `handlePiCreateSession`**：它是"解析参数 → 建 record → 装模型/范围 → 建 session → 绑扩展 → 挂 runtimeHost"的单一路径，中间全靠闭包（`record`/`runtimeHost`/`io`）串起来；拆开就要把闭包变成可变参数对象，出错面比 540 行本身大。540 行已低于 800，先解决棘轮。

### D4 `useChat.ts`（892 → 4 个模块 + 薄壳）

目录 `web/src/hooks/chat/`（已有 6 个文件，命名避开）：

| 新文件 | 内容 | 预估 |
| --- | --- | --- |
| `chatHistory.ts` | `loadHistoryFromBackend` / `reloadTurnsFromBackend` / `loadEarlierHistory`，工厂函数接收 `{sessionId, getChannel, store...}` | ~250 |
| `chatCommands.ts` | `send` / `sendTaskBriefMessage` / `answerTaskBrief` / `executeTaskBrief` / `cancelTaskBrief` / `sendCollaborationMessage` / `sendTaskReview` / `clearQueuedMessages` / `cancel` / `sendUserResponse` / `sendExtensionUiResponse` / `sendArtifactAction` / `sendPlanResponse` / `sendPlanMode` / `sendCheckpointAction` / `sendGoalAction` / `removeTurns` / `dismissError` | ~420 |
| `chatLifecycle.ts` | `pendingDisconnects` 映射 + `cancelPendingDisconnect` / `scheduleDisconnect` / `flushPendingDisconnects` / `reconnect` | ~90 |
| `useChat.ts`（原文件） | hook 本体：store 订阅、组装上述工厂、`setPrivateMode` / `setAutoApprove`、返回 API | ~200 |

铁律：**只搬函数、不改一行业务逻辑**；工厂参数用"显式 deps 对象"，不引 React context，避免 hook 语义变化。

## 三、每步验收（不过不进下一步）

| 项 | 命令 |
| --- | --- |
| 类型 | 对应包 `tsc --noEmit`（web / bun-backend / bun-sidecar） |
| 单测 | `bun test`（web 46 文件 335 例；backend 98 文件；sidecar 66 文件） |
| 体量 | `node scripts/check-file-size-budget.mjs`（不新增 offender） |
| 契约 | sidecar `contract-snapshot.test.ts` / `bridge-pi-rpc.test.ts` / `engine-boundary.test.ts` 必须全绿（D3 的硬门槛） |
| 构建 | `web: bun run build` |

## 四、整体回归（拆完一次跑）

1. 三包 `tsc` 0 错；三包 `bun test` 全绿；`bun run build` 成功。
2. `node scripts/check-file-size-budget.mjs --write` → `files: {}`（0 offender），再跑一次校验确认绿。
3. 8001 真机：`GET /api/sessions`、`GET /api/sessions/history`、`GET /api/sessions/:id`（验证 D2 路由顺序没被拆坏）、发一条消息走完流式、点中止、连续两条走队列、压缩按钮（验证 D1/D3/D4）。
4. 真实模型：按既定 spark-x2.6 配置（`maas-api.cn-huabei-1.xf-yun.com/v2/chat/completions`，model `spark-x2.6`）跑一轮"你好"，确认 chat 链路在 D4 拆分后仍通。

## 五、明确不做

- 不趁拆分改逻辑、不改命名风格、不重排路由、不"顺手优化"。
- 不拆 `handlePiCreateSession`（理由见 D3）。
- 不把新文件加进体积基线（基线只准降）。
- 不动 4 个文件以外的任何源文件，除非编译器要求（import 路径调整）。
