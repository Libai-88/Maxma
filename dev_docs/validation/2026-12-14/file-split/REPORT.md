# 巨型文件拆分（R13）验收报告

日期：2026-12-14 ｜ 分支：`feat/pi-tool-discovery`

## 结论

四个 >800 行的巨型文件全部按「风险从低到高」拆开，对外 API 与行为零变化；
体积棘轮基线已收紧到 **0 offender**（`dev_docs/file-size-baseline.json` 的 `files` 为空）。

| 文件 | 拆分前 | 拆分后 | 去向 |
|---|---|---|---|
| `web/src/types/chat-events.ts` | 828 | 12 | `types/chatEvents/{index,interaction,session,stream,ui,usage}.ts` |
| `bun-backend/src/routes/sessions.ts` | 1194 | 9 | `routes/sessions/`：10 个 `register-*` + `shared` + `context` + `index` |
| `bun-sidecar/src/kernel/bridge-pi.ts` | 902 | 28 | `kernel/bridge/{subscribe,runtime-host,create-session,session-rpc}.ts` |
| `web/src/hooks/useChat.ts` | 892 | 257 | `hooks/chat/{chatCommands,chatHistory,chatLifecycle}.ts` |

## 分步提交

- D0 `26541198` 之前：基线 `dev_docs/file-size-baseline.json`（4 offender 实测值）
- D1 `26541198` refactor(web): 拆 chat-events 类型
- D2 refactor(backend): 会话 REST 路由按域拆分（42 条路由注册顺序逐条对齐）
- D3 refactor(sidecar): bridge-pi 实现按域搬进 kernel/bridge/
- D4 refactor(web): useChat 拆出 chatCommands / chatHistory / chatLifecycle

## 验收证据

每步门槛：本包 tsc 0 错 + 本包 `bun test` 全绿 + 棘轮不新增 offender。

- 前端：`tsc --noEmit` 0 错；`bun test` **335 pass / 0 fail**（1593 expect / 46 文件）；`bun run build` 成功（18.6s）
- 后端：`tsc --noEmit` 0 错；`bun test` **657 pass / 0 fail**（3716 expect / 98 文件）
- sidecar：`tsc --noEmit` 0 错；`bun test` **485 pass / 0 fail**（2250 expect / 65 文件，含 `contract-snapshot` / `bridge-pi-rpc` / `engine-boundary`）
- 体量棘轮：`node scripts/check-file-size-budget.mjs` → 3 个源码目录，**0 个文件 >800 行**

## 真实路由 / 真实模型

- 8001 重启后（`MAXMA_BUN_PORT=8001`）：
  - `GET /api/health` 200（v2.8.12，engine pi 1.10.0）
  - `GET /api/sessions?limit=3`、`GET /api/sessions/history?limit=3` 200（`/history` 仍先于 `/:sessionId` 匹配）
  - `GET /api/sessions/:id`、`/:id/permission-mode` 200（旧会话自动接回内存生效）
  - `GET /api/sessions/<不存在>` 404；“会话不存在”文案保留
  - `POST /api/sessions/batch-delete`（假 id）→ 200 `{"deleted":[],"count":0}`
  - `POST /api/sessions` 真实建会话成功（`32174f81…`，诊断正常返回）
- 真实模型（用户指定配置）：`spark-x2.6` @ `maas-api.cn-huabei-1.xf-yun.com/v2`，`stream:false`，"你好。" → HTTP 200，正常中文回复。

## 撞到的坑（留给后人）

1. `types/chat/` 目录名和已有的 `types/chat.ts` 冲突（bundler 解析优先 .ts），改名 `chatEvents`。
2. `export *` 不带名字进本文件作用域：联合体用裸名必须显式 `import type`。
3. 后端切片脚本生成的 import 相对根少一层（`../services` → `../../services`），且 `Hono` 类型只在 ctx 里用。
4. `rehydrateMw` 原在 sessions.ts 中段定义并就地 `app.use` 两次——搬到 `context.ts` 后由 `register-session-create` 通过 `ctx` 调用，注册顺序不变。
5. `bridge-pi.ts` 的 RPC 局部 import 清单夹在两个函数之间（687-706），按行号切段时必须单独算一段，否则 `rpcPrompt` 等全部丢失。
6. 源码守卫测试（`permission-mode-contract` / `engine-boundary`）读的是文件路径而非语义——拆分后要同步指向新文件（单源 import 在 `sessions/shared.ts`、PUT 视图在 `register-model-controls.ts`、前端事件类型在 `chatEvents/interaction.ts`、Compaction 词表在 `chatEvents/usage.ts`）。
7. `useChat` 的 `touch()` 是 turnStore 的 **rAF 节流版**，不能用 `getChatStore().bump()` 直替，否则每 token 都立刻重渲染。

## 不做的事（与 PLAN 一致）

- 不趁拆分改逻辑、改名、重排路由
- 不硬拆 `handlePiCreateSession`（490 行单一路径闭包装配）
- 新文件不进基线；一次性切片脚本与 `.bak` 用完即删
