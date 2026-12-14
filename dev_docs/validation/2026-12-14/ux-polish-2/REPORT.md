# R13 二轮 UI/UX 打磨 · 验收报告

- 日期：2026-12-14
- 分支：`feat/pi-tool-discovery`
- 方向：过渡动画丝滑、界面清爽不杂乱（延续 R12 口径，不重做信息架构、不改配色、不引动效库、不加阴影/玻璃/发光）
- 执行方式：U1→U7 逐条实施、每条单独提交、单独验收

## 提交链

| 步骤 | 内容 | 提交 |
| --- | --- | --- |
| U1 | 会话标签条降噪与可达性 | `3571f7e7` |
| U2 | 每会话滚动位置记忆 | `2b764cb3` |
| U3 | 折叠块高度过渡 | `c1fb6e28` |
| U4 | 骨架统一 | `46f99dc3` |
| U5 | 焦点可见性补漏 | `3bc9f3cc` |
| U6 | 侧栏可收起 | `c79aae9c` |
| U7 | 输入区信息层级 | `2a085387` |
| — | 模型 pill 文案抽成 `modelTriggerLabels`（棘轮收口） | `a5e12864` |

## 逐条验收（829×870 真实实例，DOM 取值）

### U1 会话标签条

- tablist 441×27；tab span `112 → 144`（由 `flex-1 + max-w-36` 按容器分配，不再按标签数写死 `max-w-28/36/44`）
- 文字区 `76px → 104px`；第二条标签"文件里写了什么？"`scrollWidth 96 == clientWidth 96`，**完整显示不再截断**
- 关闭按钮 `20×20 → 24×24`；非活动态 `opacity: 0`，hover / `focus-within` 才出现，且留在流里不挤动文字
- `listScroll sw == cw`，横条无溢出；tab 与关闭按钮补 `focusRingInset`（2px inset，因父级 `overflow-x-auto` 会裁掉外侧环）
- 标题改由 `tabLabel()` 生成：取首句、保留问号、超 14 字截断去尾标点加 `…`

### U2 每会话滚动记忆

- `SessionAliveCache.rememberScroll/restoreScroll` 此前全仓零调用，现在由 `ChatWindow` 在滚动时每帧登记、切会话时落位
- 落位采用"登记待落位 + 内容够长才落"：`restoreRef = {sid, top, deadline: now+1500}`，`scrollHeight - clientHeight + 8 < top` 时先等（防止冷会话异步历史未到齐被钳成 0），1.5s 超时放弃
- `followedSidRef` / `justRestoredRef` 两道闸让流式跟随 effect 让位一帧；`onWheel` / `onTouchStart` / `jumpToLatest` 清账
- 新增 `web/tests/sessionAliveScroll.test.ts`（8 例）
- **限制**：验收时内置浏览器视口被压成 0×0，隐藏标签里 `scroll` 事件与 rAF 完全不派发（`fired=0`，`dispatchEvent(new Event('scroll'))` 也不进 React handler），本条只做到"缓存层单测 + 静态接线确认"，端到端真实滚动记忆未在真机复核

### U3 折叠块过渡

- 新增 `components/ui/disclosure.tsx`：`grid-template-rows: 0fr → 1fr` + opacity，`duration-fast`（120ms）+ `ease-out-quint`
- 展开过一次就留在 DOM（收起时 `inert`），零高度不留空隙；`ANIMATE_LIMIT = 600`，超高内容直接出现不做逐帧动画
- 后台标签 rAF 被节流，补 50ms `setTimeout` 兜底（否则出现 `aria-expanded=true` 但仍收着）
- `reasoning.tsx`：原生 `<details>`（瞬开）→ 受控 `button[aria-expanded]` + `Disclosure`
- `tool-steps.tsx`：`{open && …}` 条件挂载（瞬开）→ `Disclosure`，并去掉容器 `gap-2`
- 实测：展开 `grid-rows-[1fr]`、内容高 6333px、`inert=false`；收起 `0px`、`inert=true`、外层回 42px（只剩按钮）

### U4 骨架统一

- `AppShell.OverlaySkeleton` 手写 9 条 `animate-pulse` → `<Skeleton>`，单一 `bg-muted`、`rounded-md`、`h-9` 对齐真实行高
- 连带修好 `components/ui/skeleton.tsx` 的 `import { cn } from "cn"`（错误来源 → `@/lib/utils`）

### U5 焦点补漏

实际只有三处真缺口：

- `ExtensionView` 顶部三个 tab → `focusRingInset`
- `BrowserPane` 页签关闭按钮（`h-5 w-5`）→ inset 环 + `focus-visible:opacity-100`
- `page-shell.css` 新增 `.detail-tab:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px }`

核查确认无需改：代码块复制按钮已有 `markdown.css` 的 `:focus-visible { outline: 2px solid var(--ring) }`；消息操作按钮走 `<Button>`（自带 `focus-visible:ring-2 ring-ring/30`）。

### U6 侧栏可收起

- `Sidebar` 新增 `collapsed`（`localStorage` 键 `maxma_sidebar_collapsed`，走 `safeGetItem/safeSetItem`）
- 宽度 `232 ↔ 64px`，`transition-[width] duration-base ease-out-quint`
- 收起时组标题换成一条 `border-t` 分隔线，`NavRow` 走 `justify-center px-0` 且不渲染标签，但始终挂 `aria-label` + `title`
- 底部新增"收起侧栏/展开侧栏"（`PanelLeftClose`/`PanelLeftOpen`）
- **特意不加 `overflow-hidden`**：焦点环画在行外侧，裁掉就没有键盘反馈
- 实测三态 `232 → 64 → 232`，`localStorage` 写入正确，导航 `aria-label` 完整，`overflow: visible`

### U7 输入区信息层级

- `ComposerPick` 新增 `title` / `quiet`；触发器补 `focus-visible:ring-2 ring-inset ring-ring/55`（原来只有 `outline-none` + 变色，**键盘无环**）
- 思考档位 `quiet={thinkingLevel === 'off'}` → `text-muted-foreground/60`；权限"逐次确认"保持全色，层级拉开
- 模型 pill 只显示模型本名：`loomy/spark-x2.6 → spark-x2.6`，宽度 `133 → 92px`，全名进 title
- 实测（重载新构建后复核）：`text = spark-x2.6`、`title = Maxma 免费模型 · loomy/spark-x2.6`、`92×24`、颜色 `rgb(79, 91, 84)`
- 前缀口径：条目 label 的前缀是上游别名（`loomy/`、`auto/`），与下拉里的渠道分组不是一回事，所以取"最后一个 `/` 之后"，而不是按 provider id 剥——第一版按 provider id 剥失败，实测文案没变才发现

## 体量棘轮收口

U7 把 `web/src/components/chat/ChatInput.tsx` 推到 813 行，越过 800 行上限。按棘轮规则"新越界必须拆分、不许写进基线"，采取拆逻辑：

- `web/src/lib/modelOptions.ts` 新增 `modelTriggerLabels(key, options) → { short, full? }`（含注释说明为何取最后一个 `/`）
- `ChatInput.tsx` 里 15 行内联推导换成一行调用，`shown`/`title` 直接取返回值
- `web/tests/modelOptions.test.ts` 新增 4 例（含"没有斜杠""只去最后一段前缀""key 不存在时退回 key"）
- 结果：`✓ 体量棘轮通过：3 个源码目录，0 个文件 >800 行`；`bun-sidecar/src/kernel/pi-contract.ts` 782 行未越界

## 回归

- `web`：`bun run typecheck` 通过；`bun test` **352 pass / 0 fail**（47 文件，较本轮前 340 增 12 例）；`bun run build` 通过（19.12s）
- 体量棘轮：通过，0 offender

## 真机复验（2026-12-14 晚，新标签页 829×917 真实视口）

上一轮 U2 因内置浏览器视口 0×0 没能真机复核，这次新开标签页拿到真实视口，补测并全部通过：

| 项 | 真机实测 |
| --- | --- |
| U1 | 三标签各 120px，文字区 104/96/36；第二条 `scrollWidth 96 == clientWidth 96` 不截断；关闭按钮 24×24，活动态 `opacity 1`、其余 `0`；tablist `scrollWidth == clientWidth` 无溢出 |
| U2 | 长会话 log 1371px / 视口 736px；滚到 200 → 切走 → 切回，**`scrollTop` 回到 200**（流式跟随没有把它拽到底） |
| U3 | 展开采样 `grid-template-rows`：0 → 15.6 → 58.6 → 108 → 160 → 206 → 243 → … → 349px，`transition: grid-template-rows, opacity 0.12s`；收起 0px、`inert=true`、`opacity 0` |
| U4 | 对话页首屏 7 条骨架全部可见（56×10 / 144×20 / 288×12 / 561×16×4），统一 `rounded-md bg-muted`，无 `/60` 混用 |
| U5 | 键盘态下 tab 与关闭按钮都是 `0 0 0 2px inset ring/55`；关闭按钮聚焦时 `opacity 1` |
| U6 | 侧栏 232 → 209 → 189 → 170 → … → 64（约 150ms 连续），`aside` 自身 `overflow: visible`；`localStorage` 写 `1`/`0`；收起后导航 `aria-label` 与 `title` 齐全；展开 64 → 232 |
| U7 | pill `spark-x2.6` 92×24，title `Spark X2.6 直连 · spark-x2.6`；思考态色 `alpha 0.6`，权限态 `rgb(79,91,84)` 全色 |

真实模型链路：`Spark X2.6 直连 / spark-x2.6` 走通（↑19.9K ↓578，缓存读 448，31.8s）。

## 真机发现（转入下一轮）

- `Magpie 网关`（`http://127.0.0.1:3425/v1`）当时**未监听**，而默认模型正好挂在它下面，首条消息直接失败并降级到 `Maxma 免费模型 / mimo-v2.6-flash-free`，降级后仍失败，气泡里只剩"（发生错误，回复未完成）"。
- 模型下拉实测 **236 条**，`scrollHeight 7345px` / 可视 351px，**没有搜索框**；`loomy/spark-x2.6`（网关）与 `spark-x2.6`（直连）同名，pill 只显示短名，两者无法分辨。
- 菜单里 `Magpie 网关` 的 220 个模型被归在 **"Maxma 免费模型"** 标题下，与 `/api/providers` 返回的 `label` 不一致。

## 未做与遗留

- **MCP 第三方 OAuth**：按用户明确要求排除，本轮未触碰
- U2 端到端真实滚动记忆：受验收环境限制未真机复核，需在窗口可见（非 0×0）时补一次人工确认（切会话 → 回切，位置应还原）
- 不做全局 `outline` 兜底：会与组件自带 ring 叠成双层