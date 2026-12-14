# R14 UI/UX 打磨验收报告（V1–V5）

日期：2026-12-14 · 分支 `feat/pi-tool-discovery` · 目标：过渡动画丝滑、界面清爽不杂乱

## 结论速览

| 编号 | 事项 | 状态 | 提交 | 真机证据 |
| --- | --- | --- | --- | --- |
| V1 | 模型选择器加搜索 + 渠道折叠 | 完成 | `455819de` | 首屏 236 条 → 5 行，`scrollHeight 7345 → 178`；搜索 `spark` 命中 2 条 |
| V2 | 渠道名以 label 为准 | 完成 | `0dee8343` | 「Maxma 免费模型 231」拆成「Magpie 网关 220」+「Maxma 免费模型 4」，与 `/api/providers` 一致 |
| V3 | 同名模型可辨 + 换渠道提示 | 完成 | `0d2ff1a7` | pill `spark-x2.6 · 直连`（127px）；搜索 `spark` 两行分别 `loomy/spark-x2.6 网关` / `spark-x2.6 直连`；换渠道弹 toast |
| 附 | 浮层收起后不留鬼影 | 完成 | `bec9ba00` | 收起后不再绘制（截图确认），`pointer-events:none` |
| V4 | 降级/失败提示可操作 | 代码完成，真机未闭环 | `2ac04bca` | 卡片与入口已就位；`model_fallback` 实物事件在 UI 侧未见（见「未闭环」） |
| V5 | 折叠触发器 24px | 完成 | `82757841` | 思考行 `min-height 24px`、实测高 24px |

回归口径：`bun run typecheck` 通过；`bun test` **374 pass / 49 文件 / 1653 expect**；`bun run build` 18–19s；体量棘轮 0 offender。

## V4 到底改了什么

1. `model_fallback` 事件新增结构化 `data`（`from` / `to` / `reason`），纯文本 `content` 保留，供拷贝与旧会话回放。
2. 新增 `web/src/lib/modelFallback.ts`：把 `unknown` 载荷校验成三段渠道信息，缺字段返回 `null`。
3. 新增 `web/src/components/chat/ModelFallbackNotice.tsx`：结论（已切到哪）、原渠道（为什么切）、可折叠原因，外加**改用这条渠道**。
4. 新增 `web/src/lib/modelSelection.ts`：当前模型改成单一写入点（localStorage + 订阅），输入框 pill 与降级卡共用；`ChatView.onModelChange` 改为写这里。
5. 错误条补「换渠道」入口（跳 `/providers`）。
6. 旧会话里没有 `data` 的 `model_fallback` 仍按原文显示，避免历史消息凭空消失。

## 未闭环：降级提示看不见（真实缺陷，非本方案遗漏）

真机复现步骤与现象：

1. 选「Magpie 网关」模型（`127.0.0.1:3425`，实测端口未监听）。
2. 发一条消息。后端确实回退到 `mimo-v2.6-flash-free`（刷新后该轮尾部模型名就是它）。
3. 但轮次里既没有降级卡，也没有旧的纯文本降级提示；同时该轮以「未生成文字回复」结束，控制台只有 429 `FreeUsageLimitError`。

已排除：前端构建是最新的（`dist` 时间戳与 `main-*.js` 一致、资源 200）；`model_fallback` 已在 `SERVER_EVENT_HANDLER_TYPES` 登记；客户端在发送前置好 `currentTurn`（`chatCommands.ts:126` 先赋值、164 才 `sendClientMessage`）。

未排除（下一轮优先）：`hub.broadcast` 的目标会话与客户端 channel 键是否一致；事件是否在 WS 重连窗口内被丢掉；`handleTurnEvent` 里 `case 'model_fallback'` 是否因载荷异常抛错被吞。

旁证：同一时段该标签页出现「连接已断开…」占位、`Stop` 按钮不收敛、停止后仍显示流式——WS 链路本身当时不可靠。新开标签后 429 能正常结束流式，但降级卡依旧不出现，说明不只是断线问题。

## 这轮顺手发现、值得下一轮处理

1. **429 之后没有可读回执**：免费池额度耗尽时，用户只看到「未生成文字回复」或干脆没有提示；`ch.error` 是否被写入、错误条为何没渲染，需要一条用例锁住。
2. **停止不生效**：`Stop` 点击后按钮仍在、`isStreaming` 不收敛，用户无法中断一轮卡住的请求。
3. **`/cowork` 首屏骨架宿主高度 0**（R14 起点观察项，仍未定性）。

## 复现方式

```powershell
$env:MAXMA_BUN_PORT=8001; cd D:\Maxma\MaxmaHere\bun-backend; bun run src/server.ts
cd D:\Maxma\MaxmaHere\web; bun run build
# 浏览器打开 http://127.0.0.1:8001/
# 模型 → 搜索 spark → 选「loomy/spark-x2.6 网关」→ 发消息
```