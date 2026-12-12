## v2.8.12 — 质量收口

这一版不加大功能，把四条容易“测试绿、真机却不对”的路径做成可重复验收，并修到通过：

- **断线重连**：流式回复中被踢断，界面给出“连接已断开”，在途轮次落为未完成；网络恢复后自动重连，第二轮完整回复。同一会话两个窗口时只踢最老连接，不误伤另一个窗口。
- **四档权限**：`只读 / 逐次确认 / 执行前确认 / 自动执行` 在真实界面逐档验证选择器、后端状态、第二窗口广播、刷新保持，以及写入与执行探针的真实行为。
- **主题首帧**：10 套主题家族 × 浅/深共 20 个主题 ID，首帧的 `data-theme`、明暗引导色与最终态一致；附 20 张截图与 contact sheet。
- **工具可用性**：`/api/capabilities` 新增附加字段 `tool_availability`，不改变既有 `tools` 列表。无 bash 时能力页明确显示 `Bash · 降级→powershell`；连 powershell 也没有时显示“不可用”，不再把全局工具清单当成本机可用。

### 验证

- 后端 638 pass / 0 fail，sidecar 417 pass / 0 fail，web 309 pass / 0 fail，三端 `tsc` 0 错。
- Web 便携包与 Electron 桌面包均完成构建、冒烟与真实用户路径验证；桌面包确认 Electron 壳拉起后端且渲染层连上 WS。
- 证据：`dev_docs/validation/2026-12-13/v2.8.12/REPORT.md`。

### 产物

- `MaxmaHere-v2.8.12-Portable.zip`
- `MaxmaHere-2.8.12-portable-x64.zip`
- 两个 `.sha256`
