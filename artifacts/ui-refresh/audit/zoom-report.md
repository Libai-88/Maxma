# 200% 缩放与 reduced media

## 200% 缩放

在 Edge CDP 中把 CSS 视口设为 **720×450**、DPR=2，等价于 1440×900 窗口的 200% 缩放；截图物理像素 1440×900。路由 `/cowork`，深/浅两态各一次。

| 主题 | CSS 宽 | scrollWidth | bodyWidth | 横向溢出 | 主操作裁切 | “新建任务”右边界 |
| --- | ---: | ---: | ---: | --- | --- | --- |
| flexoki-dark | 720 | 720 | 720 | 否 | 0 个 | 444 < 720 |
| flexoki-light | 720 | 720 | 720 | 否 | 0 个 | 444 < 720 |

原始数据：`a11y-media.json` 的 `zoom` 段；截图：`zoom-200-dark.png`、`zoom-200-light.png`。页头、说明、任务元信息和主操作按行堆叠，没有相互覆盖；任务详情通过纵向滚动阅读，不需要横向滚动。

边界：只验证了 `/cowork` 首屏与主操作；没有把 25 条路由全部按 200% 重跑。该路由是密度最高、控件最密的任务工作区，作为最坏样本。

## reduced motion

`Emulation.setEmulatedMedia` 设置 `prefers-reduced-motion: reduce` 后，`/cowork` 全页 duration > 0.1s 的动画元素为 **0**，过渡元素为 **0**。`index.css` 在 reduce 下把 `animation` / `transition` / `scroll-behavior` 全部关闭；状态仍用文字 + 圆点表达，不依赖动画。

截图：`reduced-motion-dark.png`；结构化摘要：`reduced-motion.json`。

## reduced transparency

首轮实测失败：浮层仍是 `blur(18px) saturate(1.15)`，原因是 `night-desk.css` 的浮层 blur 规则带 `!important`，压过了 `solid-glass.css` 的 `backdrop-filter:none`。修复为在 `night-desk.css` 内追加同优先级的 reduced-transparency 规则：

- Dialog / Popover / Dropdown / Command / `.nd-float`：`backdrop-filter:none !important`。
- 浮层底色改为不透明 `--nd-paper-raised`。
- 遮罩层也去掉 blur，只保留 36% 黑遮罩。
- 12px 圆角、边框、阴影保留，层级不丢。

复测（真实打开「交付凭证」弹窗）：

| 检查 | 结果 |
| --- | --- |
| dialog `backdrop-filter` | `none` |
| overlay `backdrop-filter` | `none` |
| overlay 背景 | `oklab(0 none none / 0.36)` |
| 弹窗背景 | 不透明 paper（`oklab(0.2575…)`） |
| 文字/操作 | 可读，5 个控件仍在 |

截图：`reduced-transparency-dark.png`；结构化摘要：`reduced-transparency.json`。

## 复跑

```powershell
cd D:\Maxma\MaxmaHere
bun D:\Temp\maxma-a11y-media.mjs
```

脚本输出覆盖 `artifacts/ui-refresh/audit/a11y-media.json` 与四张 PNG。需要 Edge CDP 9222、8000 后端和有产物的「M4 免费路由首任务」完成态。
