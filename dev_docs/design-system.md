# 设计系统（尺度、材质、状态）

> 事实源：`web/src/index.css`（字号、圆角、密度）、`web/src/solid-glass.css`（材质、动效、层级）、`web/src/theme-palettes.css`（十套主题 × 浅/深）、`web/src/night-desk.css`（纸面材质覆盖）、`web/src/kanna.css`（Kanna 壳层）、`web/src/liquid-glass.css`（可选液态材质）、`docs/brand-guidelines.md`（品牌）。

## 一、材质规则

1. **色在边缘。** 面本身是薄的、透的；厚度由边缘光 `--glass-rim`、外侧发丝线 `--glass-edge` 与脚下阴影 `--glass-shade` 表达。面板正面不加渐变。
2. **厚而不透。** 层级越高越实：`.glass-panel`（面板列）< `.bg-card`（卡片）< `.bg-popover`（浮层）。
3. **深度 = 厚度。** 抬得越高，阴影越长越散；平面卡片不加浮层阴影。
4. **一个状态语言。** 选中使用 `.glass-chosen`；按下使用 `active:translate-y-px`；悬停只变一档底色（`--hover` / `--hover-faint`）。
5. **玻璃只在既有四类上。** `backdrop-filter` 由 `.bg-card` / `.bg-popover` / `.glass-panel` / `.glass-control` 提供，不给其他元素新增 `backdrop-blur`。
6. **默认纸面，液态可选。** 默认 `paper` 材质不写 `data-material`，由 `night-desk.css` 提供纸面表面；`liquid` 材质通过 `<html data-material="liquid">` 启用。主题只管颜色，材质只管表面，两者正交。

## 二、字号与圆角

字号事实源是 `web/src/index.css` 的 `@theme`（默认 `--fs-ui-scale: 1`、`--fs-code-scale: 1`，四档缩放只改这两个系数）：

| token | 值 / 行高 | 用途 |
| --- | --- | --- |
| `text-micro` | max(12px, 12px × scale) / 1.4 | 品牌字标、最小辅助标签（compact 缩放也不低于 12px） |
| `text-caption` | 13px / 1.45 | 起步卡说明、副文案、时间与计数 |
| `text-meta` | 13px / 1.45 | 页分区说明、行内说明、标签、表格与行内信息 |
| `text-ui` | 14px / 1.5 | 页面副标题 `.page-lede`、导航项、起步卡标题、按钮、菜单项、composer 底栏 |
| `text-body` | 16px / 1.7 | 消息正文、统计值、用户气泡、输入框 textarea |
| `text-code` | 13px / 1.6 | 代码块与行内代码（跟随 `--fs-code-scale`） |
| `text-subtitle` | 17px / 1.35 | 空态副标题、面板内小节标题、卡片标题 |
| `text-display` | 22px / 1.2 | 页面主章节标题 `.page-section-title`、指标/次级强调数 |
| `text-section` | 18px / 1.25 | 卡片级小节标题（`.settings-block-title`）、扩展工具分组标题、指标诊断句 |
| `text-title` | 32px / 1.18 | 页面级标题 `.page-title`、空态 Hero 主标题（跨视口不漂移）、KPI 大数 |
| `text-hero` | 44px / 1.02 | 欢迎页与主视觉标题 |

规则：

- 不写 `text-[13.5px]` 等任意字号；确需新尺寸时先确认能否用现有档位或通过字重、间距解决。
- Tailwind 内置 `text-xs` / `text-sm` 保留给 shadcn 基础组件。
- 数字列、耗时、Token 数使用 `tabular-nums`。
- **最小可读字号 12px**（`--text-micro: max(12px, calc(0.75rem * var(--fs-ui-scale)))`，compact 下 `0.75rem×0.94=11.28px` 被地板托回 12px）；全站 CSS 的 `font-size` 一律写 `var(--text-*)`，禁止 `px`/`rem`/`calc`/`clamp` 字面量及 `var(--text-*, <rem fallback>)` 绕过写法（仅放行 `inherit` 与 markdown 内部相对 `em`）；`.page-title` 与空态 Hero `h2` 统一用 `var(--text-title)`，不写随视口宽度漂移的 `clamp()`。
- **空态与会话共享几何契约**：`.kanna-shell .chat-column` 定义 `--chat-measure: 960px` 与 `--chat-gutter: clamp(16px, 4vw, 36px)`（视口 ≤900px 时 `--chat-gutter: 12px`）。Hero（`.empty-hero-heading`）、起步卡容器（`.kanna-shell .welcome-screen`）、对话流（`.chat-thread`）与输入框内盒（`.chat-input-inner`）统一 `max-width: var(--chat-measure)`，Hero/起步卡宽 `calc(100% - 2 * var(--chat-gutter))`，输入框水平 padding 同为 `var(--chat-gutter)`，空态→会话态输入框与标题容器左缘和宽度零跳变。`.chat-scroll` 使用 `scrollbar-gutter: stable both-edges` 预留滚动条槽位：宽屏/笔记本三容器完全像素重合，窄窗滚动条出现后对话流与输入框中心线保持重合（对话流让出两侧滚动条槽位，不得为消除槽位给输入框加 `overflow: hidden` 裁掉弹出菜单）。移动端 `.empty-context` 在 Hero 内宽 `100%`，不再二次内缩。
- **起步卡规范**：`.welcome-screen` 使用 `.welcome-card`（图标徽章 + `.welcome-card-title` `--text-ui` 14px/600 + `.welcome-card-desc` `--text-caption` 13px 且 ≤14 字单行防孤字），宽屏 4 列、`max-width:1540px` 退为 2×2、`max-height:740px` 紧凑高度收敛；点击保持 `onStart(prompt)` 填入输入框并聚焦，不自动代发。
- **三形态可读性**：紧凑小窗空态标题用 `text-display`（22px）、快捷行 `--text-ui`（14px）/`min-height:44px`；全屏 `.companion-full-controls` 固定在顶栏 `top:8px; right:210px`（避开「导入/+」右侧操作组与左下侧栏底部），纸面实体背景不加 `backdrop-filter`（全局 `backdrop-filter` 预算保持 10/10 内）。
- 圆角只用 `--radius-sm/md/lg/xl/2xl/3xl/4xl`（6/10/16/24/32/40/48px）、守卫允许的小尺寸字面量 3/4/12 与胶囊值 999px；守卫的圆角判定集是 3/4/6/12/16/24/32/999/9999，其余一律走 token。

## 三、动效

| token | 值 | 用途 |
| --- | --- | --- |
| `duration-fast` + `ease-standard` | 120ms / `cubic-bezier(0.2,0,0,1)` | 只变颜色或背景（hover、选中、禁用） |
| `duration-base` | 200ms | 通用过渡；`@utility duration-fast/base/slow` 必须同时写 `--tw-duration` 与 `--tw-animation-duration`，确保 tw-animate-css 浮层动画也吃到自定义时长 |
| `duration-slow` | 320ms | 整块进出 |
| `--ease-spring-gentle` | `linear()` 解析预采样（阻尼比 ζ=0.92，无超调） | 弹窗/浮层进退场（`ease-spring-gentle` 工具类） |
| `--ease-spring-snappy` | `linear()` 预采样（ζ=0.72，首峰约 +3.8%） | 轻弹反馈、按压类过渡 |
| `--ease-spring-bounce` | `linear()` 预采样（ζ=0.58，首峰约 +10.7%） | 活泼按压、小元素回弹 |

物理弹簧与共享布局补充规则（v2.8.31 起）：

- **共享滑动胶囊优先**：同一容器内的「当前项指示背景」必须只有**一个共享胶囊 DOM** 跟随激活项移动，不要再用两个 DOM 背景互淡或 `font-weight` 变化强调选中（字重 400↔500 跳变会让文字宽度微抖）。已落地：`KannaSidebar` 使用自研共享胶囊 `lib/nav-pill-spring.ts`（整栏唯一 `.kanna-shared-pill` 节点，`layoutId`/`motion.span` 已移出首屏静态链；静止态写 `left/top/width/height` 且不挂 `transform` 残留，路由运动态用 WAAPI `translate3d + scale` 合成器动画，打断时从解析弹簧时钟位置与速度携带动量交接，阻尼比 ζ=0.86、ω=32、时长 300ms；侧栏宽度变化/滚动/子树 DOM 增删只走带差量守卫的 `sync(false)` 几何跟随，弹簧飞行中不被 MutationObserver 打断）。通用小组件 `components/ui/segmented-control.tsx` 仍保留 `motion/react`（仅被懒加载页面引用，不进首屏 `main`）。胶囊在列表里的层叠放在行背景之上、文字之下（`.kanna-sidebar-head/.kanna-sidebar-scroll/.kanna-sidebar-foot` 均为 `position: relative` 且背景透明），不得用负 `z-index` 掉到不透明父背景后面。
- **按压回弹走全局 WAAPI 弹簧**：`lib/press-spring.ts` 对 `.press-scale`、`.kanna-icon-btn`、`.kanna-new-chat`、`.kanna-search` 统一处理，驱动独立 CSS `scale` 属性（不碰 `transform`）；按下（target=0.95，ζ=0.8, ω=68, 190ms，解析 64 步采样）与松手回弹（target=1，ζ=0.34, ω=54, 280ms）采用分段解析弹簧采样（`springProgressAt` 位置与速度导数），新一段从上一段解析时钟的瞬时 `scale` 与进度速度计算 `v0Norm` 交接（不依赖 `getComputedStyle` 字符串解析做打断），终态残余锁定为精确 1；`prefers-reduced-motion` 下直接落位不挂动画。
- **退场时长契约**：`motion-presence` CSS 退场动画 150ms、transform 180ms，必须小于 `usePresence` 默认卸载时长 `200ms`，禁止再把卸载时间写成 140ms 砍掉尾段；composer 浮层 `.composer-popover-presence` 卸载时长 attach 160ms / picker 170ms，对应 CSS closed 淡出没超过 120ms；弹窗遮罩不再叠 `backdrop-blur-*` 跑 opacity，避免每帧全屏毛玻璃重采样。
- **浮层淡出没影红线**：`dialog`/`alert-dialog`/`popover`/`tooltip`/`dropdown-menu` 禁止再给 `data-closed:animate-out data-closed:fade-out-0` 同挂 `data-closed:opacity-0`（`tw-animate-css` 的 `exit` 无显式 `0%`，隐式起点会读到已被置 0 的当前计算样式，导致 0→0 瞬隐并留 ~165ms 隐形遮挡，由 `check-motion-guard.mjs` 守卫）。`usePresence` 必须在 render 阶段派生 `mounted:true, state:'closed'` 并在目标节点上强制样式解析后于 `useLayoutEffect` 翻 `open`（防同帧合并瞬开与先 `null` 后挂载同代合并）；`inert` 只在「已打开过的退场 closed」挂，避免首挂载 `closed` 拦截子组件 `autoFocus`。
- **三形态形变**：主进程原生窗口补间（默认 8ms 帧间隔、`performance.now()` 单调时钟）与渲染层固定舞台缩放（`lib/surface-morph.ts` 的 `morphStageFrameAt`）共用零初速阻尼谐振子函数 `springStep`（非全屏 ζ=0.8、uEnd=6.8；全屏 ζ=1、uEnd=5.6，ζ≥1 必须走极限式 `1-e^(-u)(1+u)` 防 NaN）。舞台 CSS 宽度恒定目标宽、`scale = min(1, ...)` 永不超过 1，打断时原生 `cancel()` 原地停住而非 `finish()` 跳终点。

`prefers-reduced-motion` 在全局样式中降级，不逐组件重复实现。公共交互类在 `web/src/lib/ui.ts`：

```ts
focusRing       // 2px 环、ring/55、不偏移
focusRingInset  // 同上，画在内侧，给会被滚动容器裁剪的元素
interactive     // transition-colors duration-fast ease-standard
```

## 四、层级与颜色角色

| 类 | 用于 |
| --- | --- |
| `elev-1` | 贴在页面上的小件（chip、悬浮按钮） |
| `elev-2` | 页面上的卡片与面板 |
| `elev-3` | 菜单、popover、dialog 等浮层 |

玻璃面（`.bg-card` / `.bg-popover` / `.glass-panel`）自带阴影，不再叠加 `shadow-*`；非玻璃面需要抬起时使用 `elev-*`。

颜色角色：

- `--primary` 只做填充（按钮、选中底、指示点）。正文、图标、边框、焦点等可读强调使用 `--link`；`check-accent-text.mjs` 禁止 `text-primary` / `border-primary` / `ring-primary` / `outline-primary`。
- `--clash` 是各主题派生的注意力色，只做小面积（徽章、状态点、当前项竖线、图表第二系列、未读计数）。`--clash-fill` / `--clash-fill-foreground` 用于高饱和填充色与压在其上的文字。
- `--status-interrupted` 跟随 `--clash`；语法高亮数字 `--syn-number` 独立于撞色。
- 颜色只在 CSS token 中定义；`.tsx` 不写硬编码 hex/rgb/oklch 或 Tailwind 默认调色板类。

## 五、自动化守卫

全部接入 `scripts/verify-all-gates.sh`：

| 脚本 | 断言 |
| --- | --- |
| `web/scripts/check-type-scale.mjs` | TSX 无任意字号/圆角字面量，CSS `font-size` 必须 `var(--text-*)`（查 px/rem/calc/clamp 与 fallback 绕过），CSS 圆角归阶梯、`transition` 必须带时长、无 `shadow-*`；存量记在 `web/scripts/type-scale-baseline.json`，只准降 |
| `web/scripts/check-css-weight.mjs` | 生效的 `backdrop-filter` 声明不超过 10 组 |
| `web/scripts/check-spacing.mjs` | 自绘边框/底色容器的内边距下限 |
| `web/scripts/check-hardcoded-colors.mjs` | `.tsx` 不含硬编码颜色与非语义调色板类 |
| `scripts/check-accent-text.mjs` | 主色只做填充，不用于文字/边框/焦点 |
| `scripts/check-contrast.mjs` | 直接读取 CSS token 计算 WCAG 对比度；正文与次要文字、按钮、链接达到门槛 |
| `scripts/check-no-purple.mjs` | 270°–325° 紫色相禁用，覆盖全部 CSS 与十套主题块 |
| `scripts/check-chroma.mjs` | 强调色 OKLCH chroma ≤ 0.22（含 `--clash`） |

守卫失败时修改 token 或实现，不放宽守卫。

## 六、主题、材质与密度

### 6.1 主题

`web/src/lib/theme.ts` 是主题读写的唯一入口，组件只调用 `setTheme`。启动时由 `restoreTheme()` 恢复；`maxma.theme` 保存完整的 `family-mode` ID。旧的 `light` / `dark` 自动迁移到当前默认家族 `graphite-light` / `graphite-dark`，已停用家族经 `LEGACY_THEME_FAMILIES`（`theme.ts` 与 `theme-boot.js` 同步维护）迁移到相近家族并保留明暗模式；当前映射含 `soda→catppuccin`、`sunset→ayu`、`peach→rosepine`、`tide→vitesse`，另有历史迁移 `sakura` 等。

十套家族（4 套新潮 `youth` + 6 套经典 `classic`），每套都有 `light` / `dark`。4 套新潮家族自 2.8.30 起采用成熟开源官方色板（MIT，出处 `assets/vendor-themes/LICENSES.md`），产品 ID 仅限纯字母（`theme-boot.js` 与 `theme.ts` 正则 `/^([a-z]+)-(light|dark)$/`）：

| 家族 | 中文名 | ID 前缀 | 官方色板来源与场景标签 |
| --- | --- | --- | --- |
| Catppuccin | 猫咖奶泡 | `catppuccin-` | Catppuccin Latte / Mocha · youth · 奶泡自习 |
| Rosé Pine | 雾玫瑰 | `rosepine-` | Rosé Pine Dawn / Moon · youth · 玫瑰信笺（ID 无连字符） |
| Ayu | 琥珀暖阳 | `ayu-` | Ayu Light / **Mirage**（深色选 Mirage，非 Ayu Dark `#0D1017`）· youth · 焦糖午后 |
| Vitesse | 森屿极简 | `vitesse-` | antfu Vitesse Light / Dark · youth · 森屿留白 |
| Graphite | 石墨 | `graphite-` | classic · 百搭专注（默认家族） |
| Flexoki | 暖纸 | `flexoki-` | classic · 纸感阅读 |
| Monochrome | 墨白 | `mono-` | classic · 纯粹黑白 |
| Everforest | 苔原 | `everforest-` | classic · 森林漫步 |
| Kanagawa | 墨浪 | `kanagawa-` | classic · 浮世夜色 |
| Camellia | 茶花 | `camellia-` | classic · 复古胶片 |

默认 `graphite-dark`（2.8.28 起；此前默认是 `flexoki-dark`）。`THEME_FAMILY_IDS` 顺序同时决定 `Alt+T` 的轮转顺序；`theme-boot.js` 白名单必须同步维护，新家族 `--nd-surface*` 覆盖写在 `night-desk.css`（因其晚于 `theme-palettes.css` 导入：`--nd-surface` 默认是 `color-mix(background 96%, foreground 4%)`，而侧栏 `.kanna-sidebar`、`.bg-card`、`.bg-sidebar` 都吃 `--nd-surface`/`--nd-paper`，只改 `--card` 不会改真实侧栏与卡片底色）。

**颜色分布硬规则（2.8.30 起）**：
- **`--primary`（实心按钮填充/大统计卡/缩略 CTA）与 `--brand`（`color: var(--brand)` 的激活图标、徽章文字、进度条）解耦**：`--primary` 只需满足 `primary-foreground` 对比 ≥4.6；亮底配深字（如 Ayu Light `#F29718` 配 `#2B1A05`）不强求按钮填充与浅画布比 4:1（边界交给描边与阴影），白字按钮则要求与画布 ≥4.0。--brand 必须单独满足在 bg/card/paper/side 及自身 11% 淡色底（`--brand-muted`）上对比 ≥4.6，禁止直接把浅亮 `--primary` 复制给 `--brand`。
- **禁紫看渐变中点与 hover 叠色，不只看单色 token**：Chromium 默认在 OKLab 插值，蓝 brand 与酒红/粉 clash 混色中点可能变紫；每族在 `night-desk.css` 显式指定安全的 `--grad-a`/`--grad-b`（如蓝→青、蓝→薄荷绿、琥珀→暖橙、玫瑰→暖金），并用 OKLab 50% 中点校验非紫。--accent 等大面积 hover 底色用「中性前景薄叠纸面」，不用粉色/彩色混色以免撞禁紫守卫。CSS 实体色统一 6 位大写 hex，带透明度的 token 用 `rgba(r, g, b, a)`（禁紫守卫只扫字面 hex 与 oklch）。
- **次文字对比不靠拍脑袋百分比**：`--nd-quiet-strength` / `--nd-faint-strength` 必须按「合成色在实际纸面/卡片上 ≥5.2 / ≥4.65」解算（旧自研暗色 46%/36% 会发灰发糊，禁用）；强调色 OKLCH chroma ≤0.22 且禁止荧光。

外观页（2.8.29 起）为「主题画廊优先」：卡片主预览用嵌套 `data-theme` 渲染缩略界面；画廊 `浅色/深色` 分段只切预览明暗不改已保存主题；「试穿」只调 `applyThemeTransition` 不落盘，`Esc`、取消或离开路由恢复原主题，「应用这套」才走 `setTheme`。纯逻辑筛选/轮转/随机/20 条换肤命令集中在 `web/src/lib/themeGallery.ts`；`setTheme` 广播 `THEME_CHANGED_EVENT` 供外观页与 `Alt+T`、命令面板跨入口同步。`applyThemeTransition` 对被打断的 View Transition 会跳过旧过渡、抑制拒绝并在回调未执行时兜底应用最新主题。

### 6.2 材质

`web/src/lib/material.ts` 管理 `paper` / `liquid`，存储键 `maxma.material`。`paper` 为默认值，不写 `data-material`；`liquid` 写入 `<html data-material="liquid">`，由 `liquid-glass.css` 命中。

### 6.3 密度

`web/src/lib/density.ts` 管理 `comfortable` / `compact`，存储键 `maxma.density`，写到 `<html data-density>`：

| 变量 | comfortable | compact | 作用点 |
| --- | --- | --- | --- |
| `--density-row` | 0.5rem | 0.3125rem | 导航行高（`.density-row`） |
| `--density-stack` | 1.25rem | 0.75rem | 列表/分组间距（`.density-stack`） |
| `--density-page` | 1.5rem | 1.125rem | 页面留白（`.density-page`、`.ds-view`） |

密度只影响纵向节奏，不改字号与控件尺寸。

### 6.4 界面壳层

`web/src/lib/frontend.ts` 定义两套壳层：`kanna`（默认）与 `classic`。当前选择写入 `<html data-frontend>` 与 `localStorage` 的 `maxma.frontend`，并通过 `GET/PUT /api/ui-preferences` 保存到 `api/data/ui_preferences.json`，跨端口与重启恢复。

- Kanna 壳层：`KannaSidebar` 负责 268px 会话侧栏、最近对话与导航；主区使用 760px 对话列、圆角悬浮输入区与轻量页头。样式全部收在 `web/src/kanna.css` 的 `.kanna-shell` 作用域内。
- 经典 Maxma：沿用 `Sidebar`、原有页面密度与工作台布局，样式不命中 `.kanna-shell`。
- 切换入口：外观页 `FrontendPicker` 与命令面板中的界面切换项在两套壳层中都可用；Kanna 侧栏底部另有“经典界面”入口。两套壳层共享同一后端与状态。

## 七、滚动边缘与长会话渲染

### 7.1 滚动渐隐

滚动容器使用 `scroll-fade` 类与 `useScrollFade()`。它在滚动时写 `data-fade-top` / `data-fade-bottom`，CSS 据此添加 24px 遮罩：

- 未滚动时不渐隐；
- 内容不足一屏时两侧都不渐隐（`computeScrollEdges`，有单测）；
- 遮罩兜底为 `none`，未滚动时不创建合成层。

### 7.2 长会话离屏渲染

`ChatWindow` 的 `TurnBlock` 给非最后一轮的 `<article>` 加 `.turn-virtual`：

```css
.turn-virtual { contain: layout paint style; }
```

`contain` 把每一轮的布局、绘制与样式影响限制在自身子树内，不改变 DOM 与滚动位置，也不跳过渲染。约束：

- React 组件与 DOM 仍全部挂载；这是渲染隔离，不是 DOM 虚拟化。
- 页内 Ctrl+F 与跨屏选择覆盖全部轮次；全文检索走会话搜索。

## 八、视觉验收

### 8.1 页面截图

`scripts/verify-ui-visual.mjs` 启动真实后端与 Electron 窗口，按 `PAGES` 清单逐页检查并截图：

- 输出目录：`artifacts/visual/<日期>/`；`--update-baseline` 写入 `artifacts/visual/baseline/`。
- `artifacts/` 已被 `.gitignore` 忽略，不进入版本控制。
- 每次运行使用独立 Electron profile，避免主题或 localStorage 串场。
- `chat-session` 通过本地假模型真实发送回合并回读消息；`chat-empty` 使用独立空会话。两页分别断言轮次数。
- 宽屏 1280×800 与窄窗 960×720 各跑一趟，窄窗先跑；产物带 `-narrow` 后缀。
- 检查项：落点路由、宽高比、平均亮度、横向溢出 `overflowX`、高等级 console error，以及 chat/metrics/extensions 的专属探针。

### 8.2 表情界面

`scripts/verify-ui-stickers.mjs` 验证选择器与管理面板的焦点、Tab、Escape、触控、键盘、IME、多指与三场景截图（深色桌面、浅色桌面、768px 窄窗）：

- 基线目录：`artifacts/visual/sticker-baseline/`，通过 `--update-baseline` 生成。
- 当前截图保留：设置 `UI_KEEP_SHOTS=1` 时写到 `artifacts/visual/sticker-current/`。
- 像素阈值：单像素差值 > 6/255 记为不同，差异比例 > 2% 判失败。

### 8.3 其他验证输出

主题首帧、权限模式、WS 断线等脚本通过 `THEME_SHOT_DIR` / `PERMISSION_SHOT_DIR` / `WS_OUTAGE_SHOT_DIR` 指定输出目录，统一放在 `artifacts/validation/<日期>/...`。

## 九、交互约定

### 9.1 全局快捷键与新建会话

- `Ctrl/Cmd+K` 打开命令面板，`Ctrl/Cmd+N` 新建会话，`Ctrl/Cmd+L` 回到输入框；三者统一由 `AppShell` 管理。
- 所有新建会话入口共用 `web/src/lib/sessionIntent.ts` 的 `planNewSession` / `startNewSession`，当前会话已空时不重复创建。
- 全局 toast 使用 `maxma:<message>` 作为 id，同一提示重复触发时替换而非叠加。

### 9.2 会话标题与抽屉

- 标题回退统一在 `web/src/lib/sessionMeta.ts`：`name` → 首条用户消息 `preview` → `新会话` / `会话 <id 前 8 位>`。页头、并行标签、会话抽屉与快捷对话共用该实现。
- 会话抽屉支持搜索、时间显示、↑↓ 选行、Enter 打开；Esc 两级处理：有搜索词先清空，再按收起抽屉。
- 删除或清空会话后，`stores/session.ts` 同步调用 `useSessionTabs.closeMany` / `closeMissing`，标签栏不留下失效 id。

### 9.3 命令面板与补全菜单

- 命令面板为空查询时显示最近使用（最多三条），只存命令 id；输入后切换为搜索结果。
- 命令面板为 `aria-modal`，Tab/Shift+Tab 在候选间循环，焦点保持在输入框；关闭后焦点回到打开它的元素。
- 输入框 `/` 斜杠命令与 `@` 工具提及支持 ↑↓ 选择、Tab 采用、Esc 收起；同一时间只展开一个菜单（`@` 优先）。
- 输入框使用 `role="combobox"` 与 `aria-expanded` / `aria-controls` / `aria-activedescendant`，选中项 `aria-selected="true"`。

### 9.4 任务验收与修订

- 回合完成后，输入框上方显示三条下一轮建议（`NextPromptChips`），不覆盖消息区。
- 点选建议只追加到草稿，不自动发送，不抢输入框焦点。
- 行末编辑按钮打开内联修订反馈；提交后以新的回合让 Agent 重做上一轮，反馈上限 4000 字符。
- 运行中通过 `CollaborationControls` 提供「立即调整」与「稍后处理」，排队内容可展开查看或清空回填输入框。

### 9.5 空态与模态

- 整块/整页空态使用 `components/common/EmptyState`，说明为什么空与下一步；列表行内空态保持一行文案。
- 模态面板使用 `hooks/useDialogFocus.ts` 管理焦点移入、Tab 循环与关闭归还；Esc 关闭后焦点回到打开它的元素。

## 十、新页面自查清单

- [ ] 字号只用 `@theme` 档位，不写任意 `text-[…]`
- [ ] 圆角只用阶梯值或胶囊值
- [ ] 过渡带 `duration-*` 与 `ease-*`（或使用 `lib/ui.ts` 常量）
- [ ] 玻璃面不写 `border` / `shadow-*`；非玻璃面使用 `elev-*`
- [ ] 不新增 `backdrop-blur`
- [ ] 数字列加 `tabular-nums`
- [ ] 整块空态使用 `EmptyState`，加载使用 `components/ui/skeleton`
- [ ] 可滚动长列表加 `scroll-fade` + `useScrollFade`
- [ ] 主题走 `lib/theme.ts`，材质走 `lib/material.ts`，密度走 `lib/density.ts`
- [ ] 纵向节奏使用 `.density-row` / `.density-stack` / `.density-page`
- [ ] 主色只做填充，可读强调使用 `--link`
- [ ] 模态面板：Esc 归还焦点、Tab 不逃出、选中项挂 `aria-activedescendant`
- [ ] 补全菜单（`/`、`@`）支持 ↑↓ / Tab / Esc，`aria-selected` 跟随
- [ ] 删除/清空会话后，标签栏不留下失效 id
- [ ] 单文件不越过 800 行；已过线文件先拆分（`node scripts/check-file-size-budget.mjs`）
- [ ] 960 宽下无横向滚动条（`verify-ui-visual.mjs` 窄窗趟覆盖）
