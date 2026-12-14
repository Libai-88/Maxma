# R13 — UI/UX 二轮：标签条降噪、滚动记忆与折叠连续性（方案）

日期：2026-12-14 ｜ 分支：`feat/pi-tool-discovery` ｜ 基线：`ac3953ca`
范围：只动观感与交互节奏，不改功能语义、不改配色与主题色值、不引新依赖。

## 一、现场测量（829×870，8001 真实实例，DOM 取值）

| 项 | 实测 | 含义 |
| --- | --- | --- |
| 标签条关闭按钮 | 3 个，各 **20×20**，`opacity: 1` 常显 | 全页唯一小于 24px 的命中区；27px 高的条里三个 × 抢注意力 |
| 标签按钮焦点 | `outline: none`，`box-shadow: none`，类名里无 `focus-visible` | 键盘切到标签时没有任何可见反馈 |
| 标签文字宽 | 3 标签时每个 **92px**（≈7 个汉字） | 「收到图片请只回复…」「文件里写了什…」都读不全；全量只在不 hover 才有 title |
| 长会话切 tab | `SessionAliveCache.rememberScroll/restoreScroll` **已实现但无人调用**；`useChat` 每次 `touch(newId, { scrollTop: 0 })` | 切走再切回，读到一半的位置丢失；`pinned` 又是跨会话共享的单个 state |
| 折叠块 | 思考用原生 `<details>`；工具步骤用 `{open && …}` | 展开/收起是瞬开瞬关，只有箭头在转 |
| 骨架 | `AppShell.OverlaySkeleton` 手写 **9 条** `animate-pulse`，两种底色（`bg-muted` / `bg-muted/60`），未用 `<Skeleton>` | 同一屏里骨架深浅不一；换真内容时行高不等，界面跳一下 |
| 侧栏 | 固定 **232px**，829 窗口下占 28%，无收起 | 小窗里正文只剩 597px；宽屏用户也无法把版面让给内容 |

> 注：`.provider-card-head` 的 `scrollWidth 495 > clientWidth 484` 是开关拇指位移造成的，
> 不是布局溢出（逐个子元素右边界都在容器内），本轮**不当作 bug 修**。

## 二、动作清单（按执行顺序）

### U1 标签条降噪与可达性
- 现状：三个 × 常显、20px 命中、无焦点环；标签文字被压到 92px。
- 改法：
  1. 关闭按钮只让**活动标签**常显，其余标签 `opacity-0 group-hover:opacity-100 group-focus-within:opacity-100`（占位不变，避免 hover 时布局跳动）。
  2. 命中区 20→24（`p-1.5` + `size-3` 图标）。
  3. 标签与关闭按钮补 `focus-visible:outline-2 outline-offset-2 outline-[var(--ring)]`。
  4. 标签文案走新的 `tabLabel()`：取首句、去掉结尾标点、最多 14 字，超出加「…」；`title` 仍给全量标题。与 `sessionTitle()`（页头/抽屉）分开，避免标签口径污染全站标题。
- 文件：`components/chat/SessionTabs.tsx`、`lib/sessionMeta.ts`、`tests/sessionMeta.test.ts`
- 验收：3 标签时 `×` 只有活动那个可见；hover/键盘聚焦时出现；命中区 ≥24×24；Tab 遍历时焦点可见（截图）。
- 风险：低。`sessionTitle` 不动，只加新函数；单测覆盖首句/标点/超长三种输入。

### U2 每个会话记住滚动位置
- 现状：`rememberScroll/restoreScroll` 是死代码；切会话按 0 处理，`pinned` 还是全局单值。
- 改法：
  1. `ChatWindow` 在滚动停止（rAF 节流）与卸载时 `rememberScroll(sid, scrollTop)`。
  2. 切会话后 `useLayoutEffect` 里 `restoreScroll(sid)`：有值就定位并置 `pinned=false`（离底时），无值则贴底并 `pinned=true`。
  3. 恢复那一帧屏蔽自动贴底（复用现有 `glidingRef` 语义），避免"先跳底再跳回"。
- 文件：`components/chat/ChatWindow.tsx`、`views/ChatView.tsx`（传 sid）、`hooks/sessionAliveCache.ts`（已就绪）
- 验收：长会话滚到中部 → 切 tab → 切回，位置误差 <40px；从未读过的会话仍默认贴底；流式中的会话切回仍贴底。
- 风险：中。恢复与 `content-visibility` 的高度估算会打架——恢复后允许 2 帧内再校一次；用真实长会话（>50 轮）验证。

### U3 折叠块高度过渡
- 现状：思考（`<details>`）与工具步骤（`{open && …}`）瞬开；箭头 200ms 转完，内容已经出现。
- 改法：抽一个 `Disclosure`（`grid-template-rows: 0fr → 1fr` + `opacity`，120ms `ease-out-quint`）；
  内容高度 >200px 时不做逐帧动画（直接显示），避免长 diff 卡顿。
  `Reasoning` 改用它（保留 `<details>` 的语义或换 `button + aria-expanded`，二者取其一，不混用）。
- 文件：`components/ui/reasoning.tsx`、`components/ui/tool-steps.tsx`、新增 `components/ui/disclosure.tsx`
- 验收：展开/收起 120ms 内完成、无跳变；`prefers-reduced-motion` 下瞬开；长 diff（>800px）不卡。
- 风险：中低。`<details>` 的原生行为（Find-in-page 展开）会丢，需确认不影响搜索。

### U4 骨架统一
- 现状：`OverlaySkeleton` 手写 9 条 pulse，两种底色，未用 `<Skeleton>`。
- 改法：全部换 `<Skeleton>`；行高对齐真实行（命令面板 36px、抽屉 36px）；只保留一种底色与一种呼吸节奏。
- 文件：`components/layout/AppShell.tsx`
- 验收：Ctrl+K / 会话抽屉首次打开，骨架→真内容无高度跳变（前后截图 + `getBoundingClientRect` 对比）。
- 风险：低。

### U5 焦点可见性补漏
- 现状：多数组件已有 `focusRing`，但标签条这类手写按钮漏了；不做全局 `outline` 兜底（会与组件自带的 ring 叠成双层）。
- 改法：按"交互元素清单"逐个补 `focusRing`/`focus-visible:*`，优先：标签条、工作台面板 tab、消息操作条、代码块复制。
- 文件：上述四处组件
- 验收：只用键盘走完对话页（侧栏 → 标签 → 页头 → 消息操作 → 输入区），每一步焦点都可见。
- 风险：低。

### U6 侧栏可收起（图标轨）
- 现状：固定 232px，无收起；829 窗口正文仅 597px。
- 改法：顶栏加一个收起按钮；收起态 64px 图标轨（分组标题隐藏、图标居中、`title` + `aria-label` 兜底）；
  状态存 `localStorage`（与密度/主题同一套偏好存储），默认展开；`transition: width 200ms`，拖拽无关。
- 文件：`components/layout/Sidebar.tsx`、`stores/uiPrefs`（或现有偏好 store）、`AppShell.tsx`
- 验收：829 / 1024 / 1280 三档收起后正文宽度 +168px；图标轨 hover 有 tooltip；刷新后状态保持；`aria-current` 仍正确。
- 风险：中。分组标题隐藏后要保证 11 个入口仍可辨认（图标 + tooltip）；不与"命令面板"快捷键冲突。

### U7（可选）输入区信息层级
- 现状：模型 pill 显示 `loomy/spark-x2.6`（渠道前缀），思考显示「关闭」，权限显示「逐次确认」，三枚同权重、同一行 24px。
- 改法：模型 pill 只显示模型名，渠道进 tooltip；档位为「关闭」时文字降为 `muted`，有值时用前景色。
- 验收：597px 宽下单行不换行；三种状态（关/开/权限变更）颜色层级可辨。
- 风险：低，纯展示。

## 三、验收口径

1. 每条留 DOM 测量或前后截图，写进本目录 `REPORT.md`。
2. `web` 三门：`tsc --noEmit` 0 错、`bun test` 全绿、`bun run build` 成功；体积棘轮保持 0 offender。
3. 真机 8001 巡检：对话页（1/2/3 标签）、模型页、设置页、扩展页；829 与 1280 各一遍。
4. `prefers-reduced-motion: reduce` 下新增动效全部关闭。
5. 十套主题抽 3 套（paper / night / glass）看折叠块与骨架，不做全量截图。

## 四、不做

- 不改配色、主题色值、字体尺度。
- 不加阴影/发光/玻璃等"高级感"装饰，不引动效库。
- 不重排导航分组、不改路由结构（U6 只是同一结构的窄态）。
- 不做全局 `outline` 兜底（会与组件 ring 叠加）。
- 不为标签条强行塞更多字（92px 内的物理上限），只做降噪与可达性。