# R12 验收报告 — UI/UX 观感与交互体验

日期：2026-12-14
基线：`b2aff2e2`
实例：`http://127.0.0.1:8001`（v2.8.12 / engine 1.10.0），视口 829×870
方法：内置浏览器 `tab.evaluate` 读 DOM 尺寸与计算样式；截图管线在该实例上主区常空白（已知假象），所以以 DOM 数值为准。

## 一、结论

十项全部落地。三个数字最能说明效果：

| 指标 | 改前 | 改后 | 说明 |
| --- | --- | --- | --- |
| 页头高度 | 64 px（+47 标签条 = 111） | **44 px**（合计 91） | 省 20 px 给对话区 |
| 对话页字号档位 | 8 档（11/12/13/14/15/15.2/16/18） | **5 档**（11/12/13/14/15） | 16px 孤儿全消 |
| 会话标签条溢出 | 59 px（第三格被裁） | **0** | 滚动区与固定区分开 |

## 二、逐项结果与证据

### R12-1 对话页头窄化
`main header` 实测 `height: 44`（原 64）；`nd-eyebrow "session"` 已无（`eyebrow: false`）；标题 `text-ui`（14px）+ `title` 兜底。对话区 `[role=log]` 高度 662 → **689 px**。

### R12-2 标签条不溢出
`[role=tablist]` 实测 `clientWidth 441 / scrollWidth 441 / overflow 0`（改前 597/656.7/59.7）。「导入 / 新会话」移出滚动区，标签宽度按数量 112/144/176 px 三档收。

### R12-3 浮层动效对齐令牌
dialog / alert-dialog / dropdown / popover / tag：`duration-100/150` → `duration-fast`（120ms）+ `ease-out-quint`；dialog 缩放 95% → 97%（更"贴"）。构建产物确认 `.duration-fast` / `.ease-out-quint` / `.ease-standard` 均已生成。

### R12-4 工作台开关过渡
宽窗：`transition-[width] duration-base ease-out-quint`，关闭时宽度收到 0（不再 `hidden` 瞬移），拖拽时 `transition: none`；`inert={!isOpen}` 让收起后键盘 Tab 不再钻进面板。
窄窗/最大化（`fullBleed`，实测 829 视口下命中此分支）：本来没有宽度可过渡，补 `animate-fade-in`（240ms）——这条是执行中补的，方案里没写。
实测该分支类名含 `absolute inset-0 z-20` 与 `overflow-hidden`，与设计一致。

### R12-5 流式跟随缓动
`scrollToBottom` 改 rAF 渐近（每帧取当前 `scrollHeight`，`+= gap*0.34`，gap≤1 收口，gap>1200 直接到位，最多 12 帧，`prefers-reduced-motion` 直跳）。新增 `glidingRef`：滑行期间 `onScroll` 直接 return，滚轮/触屏一触发就让位给手势。`jumpToLatest` 走即时版（不清 gliding）。

### R12-6 路由切换补壳
`router.tsx` 的 `RouteFrame` 从 `animate-in fade-in duration-200` 换成自建 `.route-enter`（120ms、只动透明度、reduced-motion 关闭）。实测每页 `routeEnter: true`。

### R12-7 加载态不空窗
`FeatureGate` 与 `AppRoutes` 的 `Suspense` 换成 `RouteSkeleton`（眉标 + 标题 + 说明 + 4 行内容块）；命令面板与会话抽屉的 `fallback={null}` 换成 `OverlaySkeleton`（遮罩 + 面板外壳）。骨架沿用 `Skeleton`（`animate-pulse`）。

### R12-8 字号归一（含真根因）
- 真根因：`cn()` 的 tailwind-merge 把自定义字号当**文字颜色**吃掉。修 `lib/utils.ts`：`extendTailwindMerge({ extend: { classGroups: { 'font-size': [10 个档位] } } })`。验证：`cn('flex text-caption text-muted-foreground')` → `"flex text-caption text-muted-foreground"`（三段都在）。
- `markdown.css` 的 `0.95rem`（15.2px）→ `var(--text-body)`。
- `solid-glass.css` 删除与 `index.css` 冲突的整段字号 `@theme`，字号单点定义。
- 任意 px 字号（`text-[10px]`×6、`text-[11px]`）→ `text-micro`。
- 实测对话页直方图：`12:12, 14:5, 15:2, 13:4, 11:2`；模型页 `11:79, 12:17, 14:10, 15:9, 13:5` + 标题 32/20；扩展页 6 档；外观页 6 档。
- 顺带修 `.nd-badge`（从未定义）：模型页 18 处 16px 裸文本归零，徽章现在 11px mono。

### R12-9 状态点统一
新增 `components/ui/status-dot.tsx`（sm 6px / md 8px；primary/success/warning/error/muted/foreground；`pulse` 一个开关）。替换 8 处真实状态点：ChatView 它窗提示、Sidebar 生成中、CoworkActivityDialog、taskUi（`statusDotColor` → `statusDotTone`）、ActivityView 连接态、FilePreview 未保存、MetricsView 健康、task-notice（原 `emerald-500/80` → 语义 `success`）、SessionTabs（`dotClassName` → `dotTone`，单测同步）。对话页 `bareDots: 0`。
未替换：`context-ring`（进度条）、`switch` 滑块、`dot-loader`（三点加载）、数字角标、外观页色板图例——它们不是状态点。

### R12-10 主题交叉淡入
`setTheme`：`document.startViewTransition` 可用且未开 reduced-motion 时包住 `applyTheme`，`::view-transition-old/new(root)` 200ms `--ease-standard`；五层伪元素 `pointer-events: none`（否则淡入期间点击落到快照上，实测 `Blocked by element=<html>`）；`startViewTransition` 抛错则退回硬切。
实测：`flexoki-dark → kanagawa-light`，`colorScheme` 同步 `dark → light`，`startViewTransition: function`；旧标签页观测到切换期间 349 条动画记录。

## 三、回归命令

| 命令 | 结果 |
| --- | --- |
| `web: bun run typecheck`（tsc --noEmit） | 0 错 |
| `web: bun test` | **335 pass / 0 fail**（1593 expect，46 文件） |
| `web: bun run build` | 成功，19s |
| `bun-backend: tsc --noEmit` | 0 错 |
| `bun-sidecar: tsc --noEmit` | 0 错 |
| `node scripts/check-no-purple.mjs` | 通过（7 CSS / 0 紫色相） |
| `node scripts/check-accent-text.mjs` | 通过（157 文件无 text-primary） |
| `node scripts/check-file-size-budget.mjs` | ✗ 基线为空，4 个既有 >800 行文件（见下） |

`bun-shared` 没有装 typescript 二进制（`bun x tsc` → MODULE_NOT_FOUND），本轮未动该包。

## 四、未覆盖与风险（如实记录）

1. **真实点击验收受限。** 该浏览器标签在 829 视口下主区合成异常（截图空白、`elementFromPoint` 全域落到 `<html>`、新开标签 `viewport=0x0`），所以无法用真实指针把「拖拽手柄 / 连点主题 / 双击最大化」全走一遍；改为 DOM 级验证（类名、计算样式、状态切换、单测）。这属于验收环境限制，不是界面缺陷。
2. **主题淡入有 200ms 的"第二下可能丢"。** View Transition 期间页面在快照上，第二次点主题可能被吞；过渡结束后再点即生效。已用 `pointer-events: none` 缓解，但无法彻底消除。若不接受，可退回硬切（去掉 `startViewTransition` 分支即可）。
3. **模型页仍有一档 20px 分区标题**（`page-shell.css .page-section-title: 1.25rem`），与 18px `section` 档并列。它是标题体系（32/20/15/13），本轮不动标题层级，登记为后续可选项。
4. **文件体积债（既有，不在本轮范围）**：`bun-backend/src/routes/sessions.ts` 1194、`bun-sidecar/src/kernel/bridge-pi.ts` 902、`web/src/hooks/useChat.ts` 892、`web/src/types/chat-events.ts` 828。基线未记账，先记账再拆，别在本轮夹带。

## 五、改动清单（本轮）

- 新增 `web/src/components/ui/status-dot.tsx`
- `web/src/lib/utils.ts`（tailwind-merge 字号分组）
- `web/src/lib/theme.ts`（View Transition 交叉淡入）
- `web/src/lib/sessionTabSignal.ts` + `web/tests/sessionTabSignal.test.ts`（`dotClassName` → `dotTone`）
- `web/src/index.css`（`.route-enter`、view-transition 时长/曲线/pointer-events）
- `web/src/night-desk.css`（补 `.nd-badge`）
- `web/src/markdown.css`（15.2px → `--text-body`）
- `web/src/solid-glass.css`（删重复字号 @theme）
- `web/src/router.tsx`（RouteSkeleton、`route-enter`）
- `web/src/components/layout/AppShell.tsx`（OverlaySkeleton）
- `web/src/components/layout/Sidebar.tsx`、`components/chat/ChatView` 相关 `views/ChatView.tsx`、`views/ActivityView.tsx`、`views/MetricsView.tsx`、`components/cowork/*`、`components/workbench/FilePreview.tsx`、`components/chat/SessionTabs.tsx`、`components/ui/task-notice.tsx`（StatusDot）
- `web/src/components/chat/ChatHeader.tsx`、`components/chat/SessionTabs.tsx`、`components/chat/ChatWindow.tsx`、`components/workbench/WorkbenchHost.tsx`
- `web/src/components/ui/dialog.tsx`、`alert-dialog.tsx`、`dropdown-menu.tsx`、`popover.tsx`、`tag.tsx`
- `web/src/components/extensions/PackagesPanel.tsx`、`McpSection.tsx`、`views/ProvidersView.tsx`（字号）
- 文档：`dev_docs/validation/2026-12-14/ux-polish/PLAN.md`（补「执行记录与偏差」）、本报告
