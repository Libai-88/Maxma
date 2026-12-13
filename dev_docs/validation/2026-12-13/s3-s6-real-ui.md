# S3–S6 真实模型与真实 UI 验收（2026-12-13）

环境：`http://127.0.0.1:8001`，后端 `v2.8.12`，引擎 pi `1.10.0`，27 个原生工具。真实模型使用临时 provider `spark-acceptance/spark-x2.6`；验收结束后已删除 provider，API key 未写入仓库。

## S4 `/compact` 自定义摘要指令

- 端点：`POST /api/sessions/:id/compact?keep_last=20`
- 请求体：`{"custom_instructions":"摘要必须保留代号 ALPHA-731、未决风险 R-9、部署窗口 12 月 20 日和接口冻结时间 12 月 18 日；忽略寒暄与填充内容。"}`
- 响应：HTTP 200，`tokens_before = 22804`，`tokens_after = 14521`，`split_turn = true`，`summarized_turns = 1`，`kept_turns = 1`。
- 压缩摘要实际包含：
  - 代号 `ALPHA-731`
  - 未决风险 `R-9`
  - 部署窗口 `12 月 20 日`
  - 接口冻结时间 `12 月 18 日`
- 结论：前端传入的自定义摘要要求被引擎真实消费，不只是路由层转发。

## S5 扩展 UI

临时扩展 `data/pi/extensions/s5-probe.ts` 注册 `/s5-probe`，在命令处理器中调用：

- `ctx.ui.setStatus("s5-probe", "S5_STATUS_OK")`
- `ctx.ui.setWidget("s5-above", [...], {placement:"aboveEditor"})`
- `ctx.ui.setWidget("s5-below", [...], {placement:"belowEditor"})`
- `ctx.ui.setTitle("S5_TITLE_OK")`
- `ctx.ui.setEditorText("S5_EDITOR_TEXT_OK")`
- `ctx.ui.notify("S5_NOTIFY_OK", "info")`

真实浏览器执行 `/s5-probe` 后，AX 中同时出现：

- 页面标题 `S5_TITLE_OK`
- 状态行 `S5_STATUS_OK`
- 输入框上方挂件 `S5_WIDGET_ABOVE_1` / `S5_WIDGET_ABOVE_2`
- 输入框下方挂件 `S5_WIDGET_BELOW_1` / `S5_WIDGET_BELOW_2`
- 输入框预填值 `S5_EDITOR_TEXT_OK`
- `S5_NOTIFY_OK` 通知

结论：`setStatus` / `setWidget` / `setTitle` / `set_editor_text` 四条 fire-and-forget 扩展 UI 链路在真实宿主中可用。

## S6 设置项真实消费

### hideThinkingBlock

在同一真实对话中：

- 设置 `hideThinkingBlock=true`：轮次只显示答案，AX 中没有 `思考` 折叠块。
- 设置 `hideThinkingBlock=false`：AX 中重新出现 `思考` 折叠块及模型推理文本（例如 `The user is asking me to just reply ACK3...`）。
- 结论：设置开关实时影响 `ChatWindow` 的渲染，不是仅保存到设置文件。

### branchSummary.skipPrompt

- 设置 `branchSummary.skipPrompt=true` 后打开“会话分支”对话框：
  - 原来的“切走未总结的分支时生成摘要”复选框消失。
  - 显示说明：`已在设置中跳过分支摘要询问，切走分支时默认不生成摘要。`
- 结论：`SessionTreeDialog` 已真实消费该设置，并按 pi 语义默认不摘要。

## 清理

- 临时扩展 `data/pi/extensions/s5-probe.ts` 已删除。
- `api/data/settings_overrides.json` 中的 `compaction.keepRecentTokens=100`、`hideThinkingBlock=false`、`branchSummary.skipPrompt=true` 已随测试文件删除，服务重启后恢复默认。
- 临时 provider `spark-acceptance` 已删除。
- 本轮验收创建的测试会话（含 S4 长会话、S5 扩展会话）已通过会话删除接口清理。
- 8001 已用无临时扩展、无设置覆盖的配置重启；健康检查仍为 `v2.8.12` / pi `1.10.0` / 27 个原生工具。
