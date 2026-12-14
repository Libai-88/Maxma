# R12 — UI/UX 观感与交互体验打磨（方案）

日期：2026-12-14
基线：`b2aff2e2`（feat/pi-tool-discovery）
目标：过渡丝滑、界面清爽。只动前端观感与交互节奏，不动功能语义。

## 一、现场测量（829×870 视口，8001 真实实例）

用 `tab.evaluate` 取的真实数值，不是印象：

| 项 | 实测 | 含义 |
| --- | --- | --- |
| 会话标签条 | `scrollWidth 656 / clientWidth 597`，**溢出 59px** | 第 3 个标签与「新会话」被裁到看不见 |
| 主区字号档位 | **8 档**：11/12/13/14/15/**15.2**/16/18 | 一屏 8 种字号，15.2px 是孤儿值 |
| 顶部占高 | header 64px + 标签条 47px = **111px** | 两行显示同一个会话名，占一屏 13% |
| 基础组件动效 | 8 处 `duration-100` + tw-animate 默认 `ease` | 业务层 120/200ms + quint，浮层 100ms + ease |
| 工作台面板 | `!isOpen && 'hidden'` + `style={{width}}` | 400–860px 面板瞬间出现/消失，无过渡 |
| 滚动跟随 | `el.scrollTop = el.scrollHeight` 每帧硬赋值 | 流式时文字是「顶上去」，不是「滑上去」 |
| 路由切换 | `animate-in fade-in duration-200`，仅入场 | 旧页瞬间消失，新页空白 200ms 淡入 |
| 状态信号 | `status-glyph` 只服务 ChatWindow；另有 13 处裸 `rounded-full` 点 | 两套状态语言 |
| 懒加载浮层 | `Suspense fallback={null}` | Ctrl+K / 会话抽屉首次打开是纯空白 |
| 最小字号 | `text-[10px]` 6 处 | 低于最小档 11px |

## 二、动作清单（按顺序，收益/风险从高到低）

### R12-1 顶部窄化：标题与标签条不再重复
- 现状：`ChatHeader` 64px（`nd-eyebrow "session"` + h1）与 `SessionTabs` 47px 都在显示会话名。
- 改法：header 64→44px，去掉 `session` 眉标，标题 `text-ui`；标签条保留。主区多出 ~20px。
- 文件：`components/chat/ChatHeader.tsx`
- 验收：主区可用高度 +20px；标题仍完整可读（长标题 truncate + title）。

### R12-2 标签条不溢出
- 现状：`max-w-44` 标签 ×3 + 导入 + 新会话 → 597px 内容宽下溢出 59px。
- 改法：标签上限按数量动态（1 个 44、2 个 36、3 个 30）；「导入 / 新会话」移出滚动区，右侧固定。
- 文件：`components/chat/SessionTabs.tsx`
- 验收：829 / 1024 / 1280 三个宽度下 `scrollWidth <= clientWidth`。

### R12-3 基础组件动效对齐令牌
- 现状：dialog / alert-dialog / popover / dropdown-menu / tag 共 8 处 `duration-100`，曲线是 tw-animate 默认 `ease`。
- 改法：统一 `duration-fast`（120ms）或 `duration-base`（200ms）+ `ease-out-quint`；dialog 的 `zoom-in-95` 收到 `zoom-in-97`。
- 文件：`components/ui/{dialog,alert-dialog,popover,dropardown-menu,tag}.tsx`
- 验收：`rg 'duration-1[0-9][0-9]' components/ui` 为 0；浮层入场与页面同一曲线。

### R12-4 工作台开关做宽度过渡
- 现状：`hidden` 硬切，主区宽度瞬跳。
- 改法：关闭态 `width:0` + `overflow-hidden` + `transition: width 200ms quint`；拖拽期间 `transition:none`；`aria-hidden` 保留。
- 文件：`components/workbench/WorkbenchHost.tsx`
- 风险：拖拽手感、narrow overlay 抽层；必须回归双击最大化与 ←/→ 调宽。
- 验收：开关 200ms 平滑；拖拽跟手无延迟。

### R12-5 流式跟随改缓动贴底
- 现状：每帧硬赋值，token 密集时跳。
- 改法：pinned 时 rAF 渐近（差值 ×0.35，<1px 收口）；用户手势立即退出；`prefers-reduced-motion` 直接跳。
- 文件：`components/chat/ChatWindow.tsx`
- 风险：`content-visibility` 的 3 帧校正要保留，否则长会话会停在半空。
- 验收：连续流式 30s 无回弹；滚动条不抖；手动上滑立刻停止跟随。

### R12-6 路由切换补壳
- 现状：整页 200ms 淡入，首帧空白。
- 改法：降到 120ms + quint；淡入只包内容容器（不包 `app-scroll`），标题/骨架先出。
- 文件：`router.tsx`
- 验收：切页无可感白屏；连续切 5 次不闪。

### R12-7 加载态不空窗
- 现状：`FeatureGate` 能力清单未到时整页只有一个 Spinner；`Suspense fallback={null}`。
- 改法：FeatureGate 换成页面骨架（标题条 + 3 行）；命令面板 / 会话抽屉给 120ms 内可见的 backdrop + 骨架。
- 文件：`router.tsx`、`components/layout/AppShell.tsx`
- 验收：DevTools 6× 降速截图有骨架，不是黑屏。

### R12-8 字号归一到 6 档
- 现状：`index.css` 与 `solid-glass.css` 两套 `@theme` 互相覆盖；实测 8 档。
- 改法：删 `index.css` 重复档（保留 micro/caption/meta/ui/body + display）；`text-[10px]`→`text-caption`；`15.2px`（0.95rem）收回 `text-body`。
- 文件：`src/index.css`、6 处 `text-[10px]`
- 验收：DOM 字号直方图 ≤6 档且无 15.2。

### R12-9 状态点统一
- 现状：`status-glyph` 只用于 ChatWindow；侧栏「正在生成」、QuickChat 三点、扩展忙碌态各自裸写。
- 改法：抽 `status-dot`（尺寸/节奏/无色差），替换 13 处裸点。
- 文件：`components/ui/status-glyph.tsx` + 13 处调用
- 验收：同一状态在所有入口同一个点。

### R12-10（可选，最后）主题切换交叉淡入
- 现状：`data-theme` 硬切，颜色瞬变。
- 改法：`document.startViewTransition` 可用时包住 `applyTheme`，否则直接切。
- 文件：`lib/theme.ts`
- 风险：桌面壳 WebView 版本不确定，必须 feature detect，失败静默。

## 三、验收口径

1. 每条都留 DOM 测量或截图证据，写进本目录 `REPORT.md`。
2. 三端 `tsc --noEmit` 0 错；web `bun test` 全绿；`bun run build` 成功。
3. 真机 8001 巡检：对话页、模型页、设置页、扩展页各一张首屏截图；窄窗 829 与常规 1280 各一遍。
4. 回归点：标签条溢出、工作台拖拽、流式粘贴长文、`prefers-reduced-motion` 下无动画。

## 四、不做

- 不重做信息架构，不改导航分组。
- 不动配色与十套主题色值。
- 不为动效引入新依赖（不引 framer-motion）。
- 不为了"高级感"加阴影/玻璃/发光。

## 五、执行记录与偏差（事后补，按真实证据修订）

计划不是判决书；以下是执行中推翻/补充方案的地方。

1. **R12-8 的病根不是"两套 @theme 互相覆盖"。** 真正原因是 `cn() = clsx + twMerge`，而 tailwind-merge 默认把自定义字号 `text-caption/meta/ui/body/micro…` 当成**文字颜色**：`cn('text-caption text-muted-foreground')` 会把字号丢掉，回退浏览器 16px。实测 `twMerge("flex text-caption text-muted-foreground") === "flex text-muted-foreground"`。只删重复档位不会消失，必须在 `lib/utils.ts` 用 `extendTailwindMerge({ extend: { classGroups: { 'font-size': [...] } } })` 登记。修完 `cn` 才真正保住字号。
2. **两套字号并非都在 `index.css`。** `solid-glass.css` 里那段重复 `@theme` 已删，字号现由 `index.css` 唯一定义（micro 11 / caption 12 / meta 13 / ui 14 / body 15 / subtitle 17 / display 22）。
3. **R12-9 实际是 8 处真实裸点，不是 13 处。** 另 5 处是 `context-ring`、`switch`、`dot-loader`、数字角标等非状态点，不该被替换。新增 `components/ui/status-dot.tsx`（两档尺寸 + 六档语义色），替换：ChatView 它窗提示、Sidebar 生成中、CoworkActivityDialog、taskUi（状态色函数改返回 tone）、ActivityView 连接态、FilePreview 未保存、MetricsView 健康、task-notice 完成/失败（原来用 `emerald-500/80`，与站内 success 不是一个绿）、SessionTabs 后台信号（`dotClassName` → `dotTone`，单测同步改）。`status-glyph` 保持原样，它承载的是"活动动画"，不是色点。
4. **顺手逮到一个真 bug：`.nd-badge` 从未定义。** ProvidersView 的「订阅 / 已配置 / 未登录」一直用这个类名，CSS 里只有 `.nd-badge-clash`。结果这些字以浏览器默认 16px 裸文本出现，是模型页 18 个 16px 里的大头。已在 `night-desk.css` 补中性徽章底座（mono + micro 11px + 细边），颜色仍交给调用处的 success/muted。
5. **R12-4 有个漏网场景。** 400–860px 与最大化走的是 `fullBleed`（覆层），本来就没有宽度可过渡，打开仍是硬糊。补了 `fullBleed && isOpen && 'animate-fade-in'`（沿用站内 240ms `sg-fade-in`）。
6. **R12-10 按计划做了 View Transition，但发现快照层的副作用。** 淡入期间整页在快照上，实测自动化点击会被 `<html>` 挡住（`Blocked by element=html`）；对真人意味着 200ms 内点第二下主题可能丢。缓解：给 `::view-transition*` 五层都 `pointer-events: none`，时长压到 200ms；若第二次点击仍丢失，用户再点一次即可（过渡已结束）。绝不因此去掉淡入——主题是整块色板替换，硬切更刺眼。不支持 `startViewTransition` 或 `prefers-reduced-motion` 时直接切。
7. **R12-6 不再用 tw-animate 的 `animate-in fade-in`。** 改为 `index.css` 自建 `.route-enter`（120ms、只动透明度、reduced-motion 下关闭）。整页位移会让侧栏与滚动条一起抖，位移版明确不做。
8. **R12-5 加了手势让位。** 渐近贴底若与用户上滑同时发生会互相对撞：滚轮/触屏一触发就清掉 `glidingRef` 并解除 pinned；同时 `onScroll` 在滑行中直接 return，避免自己写 `scrollTop` 被误判成"用户离开底部"。
9. **文件体积守卫未过是既有债。** `check-file-size-budget` 报 4 个 >800 行文件（sessions.ts 1194、bridge-pi.ts 902、useChat.ts 892、chat-events.ts 828），都不在本轮改动范围内，基线也未记账。本轮不夹带重构，登记为后续项。

