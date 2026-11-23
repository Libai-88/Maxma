# 对比度实测与修复

浏览器：Microsoft Edge 150，CDP 9222；视口 1440×900；主题用应用自己的 `maxma.theme` 键切换。
颜色解析：把 CSS Color 4 计算值写入 1×1 canvas 取回 sRGB；背景沿祖先链做 alpha 合成；遇到 `background-image` 则跳过该样本。
阈值：正文/小字 4.5:1，大字（≥24px 或 ≥18.66px bold）3:1。

## 最终结果

默认两态、8 条路由、16 组：

| 主题 | `/` | `/cowork` | `/appearance` | `/providers` | `/help` | `/metrics` | `/settings` | `/privacy` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| flexoki-dark | 5.17 / 0 | 4.64 / 0 | 5.17 / 0 | 5.17 / 0 | 5.17 / 0 | 4.66 / 0 | 4.66 / 0 | 5.17 / 0 |
| flexoki-light | 5.69 / 0 | 4.68 / 0 | 4.56 / 0 | 5.69 / 0 | 5.69 / 0 | 4.68 / 0 | 4.68 / 0 | 5.69 / 0 |

格式：`最小正常字号对比度 / 失败数`。原始值见 `contrast.json`。

五套主题 × `/cowork`、`/help`、`/appearance`，共 30 组：

| 主题 | cowork | help | appearance |
| --- | --- | --- | --- |
| flexoki-dark | 4.64 | 5.17 | 5.17 |
| everforest-dark | 4.70 | 5.49 | 5.19 |
| primrose-dark | 4.94 | 5.99 | 5.19 |
| sakura-dark | 4.78 | 5.71 | 5.19 |
| kanagawa-dark | 4.99 | 5.82 | 5.19 |
| flexoki-light | 4.68 | 5.69 | 4.56 |
| everforest-light | 4.87 | 5.74 | 5.19 |
| primrose-light | 5.05 | 5.90 | 5.19 |
| sakura-light | 4.72 | 5.40 | 5.19 |
| kanagawa-light | 4.66 | 5.32 | 5.19 |

全部 0 失败。最低值 4.56（flexoki-light `/appearance`）。

最终复跑：2026-11-23，在最后一次 `bun run build` 之后的 `web/dist` 上重跑默认 16 组与五主题 30 组，结果与上表一致，均 0 失败。原始 JSON 为 `contrast.json` / `contrast-all-themes.json`。

## 从失败到通过

首轮 16 组有 40+ 个失败样本，分三类：

1. **11px 元数据太淡**：`--nd-quiet` 原为 58% 前景色，在深色纸面只有 2.1–4.15，在浅色纸面 2.31–2.81。
2. **语义色当小字用**：浅色 `text-success` 3.91、`text-destructive` 3.82、`text-primary` 4.43；这些颜色适合做 6px 圆点/2px 线，不适合 11px 文字。
3. **主题样本册的嵌套 token 未生效**：`CanonPreview` 的 `data-theme` 子树里，`text-muted-foreground` 等 utility 仍取根 token，导致阅读皮肤预览出现 1.17–3.79 的假失败/真问题。

修复：

- `--nd-quiet` 改为按主题定标的 `--nd-quiet-strength`：flexoki-dark 66%、everforest-dark 84%、primrose-dark 70%、sakura-dark 60%、kanagawa-dark 70%；light 分别 60/90/74/84/84%。`.nd-index` 从 `--nd-faint` 改为 `--nd-quiet`。
- 状态改为 **圆点语义色 + 前景词**：`StatusPill` 的圆点单独吃 `bg-success/primary/destructive/status-interrupted`，词用 `--foreground`，不再把 16px 的“已完成”染成绿色。
- 小字链接改 `.nd-link`：前景色 + 1px 下划线 + 品牌线色，不再用低对比 `text-primary` 当 11px 正文。
- 失败/验收提示改成前景文字 + 2px 语义左线；颜色只留在线与图标上。
- 外观页：
  - 预览改用 `var(--foreground)` / `var(--muted-foreground)` / `var(--background)` / `var(--card)` 原始 token，不再经根级 `--color-*`。
  - `.nd-preview` 在子树内重算 `--nd-paper` / `--nd-rule`。
  - “使用中 / 当前使用”改为前景词 + 勾，不再用 `text-brand`。
  - 色条改用 `bg-[var(--background)]` / `bg-[var(--primary)]`。
- everforest-light `--muted-foreground` 从 `#5F6C64` 调到 `#58645C`；原值在 raised paper 上 4.49，差 0.01。

## 复跑

```powershell
cd D:\Maxma\MaxmaHere
bun D:\Temp\maxma-contrast.mjs artifacts\ui-refresh\audit\contrast.json
bun D:\Temp\maxma-contrast.mjs artifacts\ui-refresh\audit\contrast-all-themes.json `
  'flexoki-dark,everforest-dark,primrose-dark,sakura-dark,kanagawa-dark,flexoki-light,everforest-light,primrose-light,sakura-light,kanagawa-light' `
  '/cowork,/help,/appearance'
```

脚本在 `D:\Temp\maxma-contrast.mjs`；不是仓库依赖，但输出 JSON 在 `artifacts/ui-refresh/audit/`。

## 边界

- 只测可见文本；隐藏 tab、折叠 `<details>` 内未展开内容不计。
- 背景有图片/渐变时跳过；当前核心页面无渐变背景。
- `backdrop-filter` 浮层内的文字若背景透明，对比度会被跳过——浮层对比度另由设计 token 保证，不作为本报告样本。
- 焦点环对比度用键盘脚本单独记录，不混入正文样本。
