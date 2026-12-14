# R16 UI/UX 巡检：输入区挤爆、跳到最新无提示、假用量

日期：2026-12-14　分支：`feat/pi-tool-discovery`
真机：内置浏览器 829×870（视口固定，窄宽度用容器强制宽度模拟）

## L1 输入区底排窄宽度会溢出，提示文字先被压成一条缝

**观测**：`[data-slot=composer-footer]` 原为 `flex` + `flex-wrap: nowrap`，无溢出策略。
真机 565px 宽下五个子项合计约 404px，`overflowBy 0`。强制收窄后：

| 容器宽 | 改前溢出轨 | 「输入 / 唤起命令」实际宽 |
|---|---|---|
| 420 | 0 | 84 |
| 360 | 0 | 40（文本折行） |
| 300 | **+23px** | **12（压成缝）** |

即 320px 附近整排会越过父容器右边界，而最先被牺牲的是只作提示的右侧文字。

**改**：
- `ComposerFooter` → `flex flex-wrap items-center gap-x-1 gap-y-1`，`ComposerFooterEnd` 加 `shrink-0`：放不下就整块换行，不再压扁。
- `输入 / 唤起命令` 改为 `hidden sm:inline`：窄屏直接让位。

**复测**（同一强制收窄法，构建后）：

| 容器宽 | footer 高 | 溢出 | 行数 |
|---|---|---|---|
| 560 | 24 | 0 | 1 |
| 420 | 24 | 0 | 1 |
| 360 | 45 | 0 | 2 |
| 300 | 52 | 0 | 2 |

## L2 「跳到最新」只有箭头，用户不知道下面有没有新内容

**观测**：按钮存在（32×32，`aria-label="跳到最新"`，距视口底 113px，正好在输入区上方），但流式期间用户上滚看历史时，它和"只是位置变了"长得一样。

**改**：离开底部那一刻记 `leftAtRef = merged.length`；`merged.length > leftAtRef || isStreaming` 时按钮右上角点一颗 `--brand` 圆点，`aria-label` 变「跳到最新（有新内容）」，同时加入场动画（`animate-in fade-in slide-in-from-bottom-1 duration-150`）。

**真机验收**（`spark-direct/spark-x2.6` 真实发问 → 流式中途上滚）：
- `aria-label = 跳到最新（有新内容）`、`data-unseen="true"`、圆点存在，色值 `rgb(144,157,93)`（当前主题 brand）
- 点回底部：`btnGone: true`、`gapToBottom: 0`，跟随恢复

## L3 未上报 usage 的渠道被写成「↑0 ↓0」

**观测**：`spark-direct` 只回耗时，不回 token。旧渲染把 `0` 当有效值 → 每轮脚注都是 `↑0 ↓0 11ms`，读起来像"模型没读我的字"。

**改**：`TurnUsageLine` 里 `tokensReported = (in ?? 0) > 0 || (out ?? 0) > 0`，为假时整项略去，`title` 补「该渠道未上报 token 用量」。历史里已落盘的 0/0 轮次同样不再显示假 0。

**验收**：刷新后全页 `↑0 ↓0` 计数 = 0；新一轮显示 `spark-x2.6 | ↑40 ↓148 | 缓存读 21.2K | 9.6s`。

## 回归

- `web`：typecheck 通过，`383 pass / 0 fail / 51 files`，build 19.15s
- 截图仍不可信（主区白、探针可见），全部结论以 DOM 读数为准

## 未做

- 侧栏宽度过渡已存在（`width 0.2s`），无需改
- `content-visibility` 相关问题已在 R15 收敛，本轮未再触碰