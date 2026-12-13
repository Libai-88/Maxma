# R5 真实 UI 验收（2026-12-13）

环境：`http://127.0.0.1:8001`，v2.8.12，pi 1.10.0。内置浏览器（`bib`），非用户系统浏览器 profile。

## 1. 模型范围

- 打开 `/providers`，页面出现「模型范围」区块，初始计数 `已选 2 个`（来自真实 `enabledModels`）。
- 勾选第一条 `group/never-stuck`（Magpie）后，计数变为 `已选 3 个`；`GET /api/settings?paths=enabledModels` 读回包含该条。
- 再次取消勾选，计数恢复 `已选 2 个`，读回恢复为两条 opencode-zen 模型。

## 2. 模型循环按钮

- 打开一个真实的空白新会话（带输入框），输入框模型选择器旁出现 `切换到下一个模型` 按钮。
- 点击按钮后：
  - 页面 toast：`已切换到 nemotron-3.5-lightning-free`；
  - 模型选择器文本从 `group/never-stuck` 变为 `nemotron-3.5-lightning-free`。
- 后端回执 `is_scoped=true`，证明走的是 `enabledModels` 范围而不是全部模型。

## 3. 清理

- 删除验收会话（API 创建与 UI 新建的空白会话）。
- `enabledModels` 恢复为空数组。
- 关闭内置浏览器临时标签页，并恢复 `maxma_selected_provider` / `maxma_selected_model` 到验收前的 `magpie` / `group/never-stuck`。
