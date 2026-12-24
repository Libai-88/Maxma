---
name: maxma-runtime
description: 查询 Maxma 当前会话的能力、工具权限与可用性、材料和对象、运行任务，按统一自主工作协议推进任务并正确处理四类工具失败时必读。
---

# Maxma 运行时自主工作协议

## 1. 统一决策规则（演示、画布与研究任务通用）

按顺序推进，不跳步，也不要把规则全指望系统提示：

1. 读取任务目标和当前产物状态（用户目标、受众、交付面板；已有文档先读 revision 与 runbook）。
2. 查询当前会话材料和相关对象（先用 `material_list` / `material_research` 查材料，必要时用 `object_search` 查研究记录、文档和对象）。
3. 判断资料是否足够（区分已入库事实、用户提供材料和仍缺的图片/数据）。
4. 资料不足时执行研究（优先 `material_research` 自动入库并保留来源；不要只凭模型记忆写外部事实）。
5. 记录 `researchId` 和 `materialIds`（研究结果自动写入 runbook；后续制作直接引用返回的 `materialId`，不要改抄临时文件路径或 base64）。
6. 读取能力文档（`capability_get` 确认能力 `availability`、工具权限和 `docsRef`/`docsPath`，按需 `read` 对应技能全文）。
7. 制定最小工作计划（只做用户要求的范围；演示/画布大纲或方案用 `set_outline` + `approve_outline` 让用户确认）。
8. 执行对象修改（通过面板在线工具修改；编辑已有内容带上次读到的 `revision` / `baseRevision`）。
9. 读取 revision 和同步回执（核对工具返回 `ok`、`revision`、`runId`、`materialIds`；必要时用 `run_status` 查询 run 状态）。
10. 执行审阅（检查版式/内容覆盖或按任务要求导出检查）。
11. 只在成功回执后报告完成（`state: "failed"` 或 `ok: false` 时如实说明未完成项与原因，不把失败包装成已完成）。

模板只是排版工具，不是内容来源：做演示不要一上来先找内置模板机械填字。

## 2. 能力、材料与运行状态查询

四个查询工具都是 **deferred**，先用常驻的 `tool_search` 按工具名加载（例如查询 `capability` 或 `object_search run_status`），下一次模型调用即可直接使用：

- `capability_list({ scope?, query? })`：列出能力及 `availability`、`permissions`、`tools` 和 `requiresApproval`。
- `capability_get({ capabilityId })`：参数可传能力 id（如 `deck`、`browser`、`research`）或具体工具名（如 `browser_navigate`）。返回每个工具的 `registered` / `availability` / `requiresApproval` 和可直接 `read` 的 `docsPath`。
- `object_search({ query, types?, sessionId? })`：搜索**本会话**的材料、研究、文档与对象。`sessionId` 省略即用当前会话，跨会话查询会被拒绝。
- `run_status({ runId?, sessionId? })`：传 `runId` 查单次运行（也可传工具调用 id），不传则返回最近任务、`activeCount` 和当前 Deck/Canvas 的 `revision` 与工作流阶段。

`availability` 的含义：

- `available`：当前会话可用；但 `requiresApproval: true` 的写入操作仍可能弹出工具审批或业务确认卡。
- `requires_desktop`：依赖桌面端浏览器桥或桌面桥，当前环境不可用。看到它**不要调用** `browser_navigate` / `browser_act`；改用 `web_search`、`web_fetch` 或 `material_research` 完成只读网页研究，或告诉用户需在桌面端操作。
- `disabled`：当前会话未注册对应工具（例如会话上下文不支持），换替代能力。
- `requires_approval`：当前主要动作需先取得用户批准；先看 `reason` 与 `requiresApproval` 再决定下一步。

## 3. 工具失败分类

自定义工具失败会返回带 `ok: false`、`failureKind`、`code`、`retryable`、`needsUser`、`hint` 的 JSON。严格按 `failureKind` 行动：

| failureKind | 含义与常见 code | 正确做法 |
| --- | --- | --- |
| `retryable` | 超时、网络/5xx/429、`DOCUMENT_CONFLICT`、`OUTCOME_UNKNOWN` | 写操作先只读确认是否已生效；版本冲突先读最新 `revision` 再重做；`OUTCOME_UNKNOWN` 绝不盲目重复写 |
| `needs_confirmation` | `NEEDS_CONFIRMATION`、审批被拒/超时、只读权限、`PLAN_NOT_APPROVED` 大纲/方案未确认 | 不绕过用户确认；向用户说明待确认项或按意见修改后重新发起一次确认，不要连续重发同一调用 |
| `unavailable` | `REQUIRES_DESKTOP`、`CAPABILITY_UNAVAILABLE`、工具未注册 | 停止调用该能力；改用列出的替代工具（如 `web_search`/`web_fetch`），或说明环境限制 |
| `invalid_input` | `INVALID_INPUT`、`PATH_OUTSIDE_ROOT`、参数缺失、`SESSION_MISMATCH`、前置研究未完成 | 自己修正参数/路径/会话范围，先只读获取真实 id 或完成前置阶段，再修正重试；这不是需要用户批准的请求 |

对于 Pi 引擎直接返回的 `isError: true` 纯文本错误（未经自定义 JSON 包装）：参数 schema 校验失败按 `invalid_input` 修正参数；文案含“用户拒绝 / 审批超时 / 只读权限”按 `needs_confirmation` 停止重试；文案含“工具不存在 / 未注册 / desktop_required”按 `unavailable` 换能力；其余异常或超时按 `retryable` 先只读核对状态再决定是否重试一次。
