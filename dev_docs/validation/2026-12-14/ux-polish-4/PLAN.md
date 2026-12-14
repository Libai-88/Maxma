# R15 方案：断线收敛、降级留痕、错误回执

日期：2026-12-14 · 分支 `feat/pi-tool-discovery` · 前置：R14 报告（ux-polish-3）

## 现象与判断

R14 真机复验时三条现象同时出现：`Stop` 点了不收敛、页面出现「连接已断开…」占位、后端确实降级到 `mimo-v2.6-flash-free` 而前端既无降级卡也无 429 回执。

判断：WS 在开轮窗口被关闭（`server.ts:98-120` 的 slow-consumer 会以 1013 关闭），断线之后 `model_fallback` / `error` / `done` 全部无人接收；`onclose` 虽有 `finalizeInterruptedTurn`，但停止按钮与错误提示仍依赖瞬时事件，于是表现为「一直转圈」。

## W1 断线与停止必须收敛（P0）

- `cancel()` 成功后挂 8s 看门狗：超时未收到 `done{cancelled}` → 本地收尾（保留已流出的半句、标记未完成、可重试）并提示「已请求停止，后端未确认」。
- `done` / `error` 到达时清掉看门狗。
- 服务端 1013 关闭补 `error-collector` 记录（现在只有 `console.warn`，事后查不到）。

验收：点 Stop 后 8s 内一定收敛；杀掉 WS 后 3s 内出现「连接中断」。

## W2 降级提示随轮次留在本地（P0）

- 收到 `model_fallback` 时把结构化记录写进通道级 `recentFallback`（含 from / to / reason / 时间）并落盘，刷新后仍能看到「上次自动切换」提示。
- 不做 pi 自定义条目落盘：`appendCustomEntry` 在 sidecar，跨进程要新开 RPC，成本高于收益；刷新后的后端口径里模型名本身已在该轮底部显示。

验收：触发降级后刷新页面，提示仍在。

## W3 错误必须有可读回执（P1）

- `error` 事件除了写 `ch.error`，同时把一条 `turn_error` 系统事件写进该轮，随轮次持久化，重连或刷新后仍能看到原因。
- 429 `FreeUsageLimitError` 转成人话（免费额度用尽 + 指路），不再把上游 JSON 直接甩给用户。
- 错误条保留重试 / 换渠道 / 关闭，补「复制原因」。

验收：免费池触发 429，气泡内出现可读错误与入口。

## W4 事件丢在哪一跳要查得到（P1）

- `broadcastEvent` 在目标 session 无连接时记 WARN（事件类型 + session 前后 8 位），并计入 error-collector。

验收：再丢事件时，一条日志能判断是没发、没连、还是没渲染。

## W5 `/cowork` 骨架高度定性（P2）

测量 `density-page` 宿主真实高度，给出「骨架不可见」是否成立的结论，写进报告。

## 不做

模型路由与降级策略本身、WS 协议版本、新依赖、MCP 第三方 OAuth。

## 执行中的修订（真机证据推翻了原方案的三处）

真机跑通"降级 → 免费池 429 → 五模型兜底链全失败"这条链之后，原方案有三处不成立，已按证据改：

1. **W2 不能只在 `done` 补发。** 降级之后仍然失败时，`error` 才是这一轮的最后一条事件，`done` 永远不来。改为 `done` 与 `error` 都带 `model_fallback`（后端两处都 `...(state.modelFallback ? …)`），前端抽成 `appendFallbackNotice()` 两条终态共用。
2. **失败轮没有落盘。** `error` 分支只 `push` 到 `ch.turns` 没 `flushPersistTurns`，刷新后这一轮只剩历史占位文案，降级卡与错误原因全丢。补 `ERR-PERSIST-001`。
3. **历史校准会覆盖本地留痕。** pi transcript 只有 user/assistant 文本，校准 `splice` 重建时把 `model_fallback` / `turn_error` 一起冲掉——"刷新后降级卡消失"是这个原因，不是渲染问题。补 `RECONCILE-KEEP-001`：校准按 `userMessage` 顺序配对，只搬这两类系统事件。

另外原方案没预料到的两点，一并做了：

- **STREAM-RECONCILE-001**：实测出现过一次"后端已记 AGENT_ERROR、终态帧也回放了，前端一条没收到"，界面永久转圈（附件禁用、输入被当 steering、错误无从显示）。流式期间每 5s 用 `/api/sessions/{id}/state` 对账，服务端说结束而本地还在转就收尾并说明。
- **GHOST-STREAM-001**：`send()` 的流式守卫在"`isStreaming=true` 但 `currentTurn` 为空"时会把用户输入全吞掉（UI 又只把它当 steering），没有轮次可保护时就地复位再发。

顺带修了 `permission-mode-contract` 的契约漂移：R13 把 `bridge-pi.ts` 拆成纯再导出桶后，校验逻辑落在 `bridge/create-session.ts`、`bridge/session-rpc.ts`、`bridge/settings-permission.ts`，测试还在盯旧文件名 → 档位单源契约红。改为盯实际校验点。