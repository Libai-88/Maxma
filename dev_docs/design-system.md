# 设计系统（尺度、材质、状态）

> 事实源：`web/src/index.css`（字号、圆角、密度）、`web/src/solid-glass.css`（材质、动效、层级）、`web/src/theme-palettes.css`（十一套主题 × 浅/深）、`web/src/night-desk.css`（纸面材质覆盖）、`web/src/kanna.css`（Kanna 壳层）、`web/src/liquid-glass.css`（可选液态材质）、`docs/brand-guidelines.md`（品牌）。

## 一、材质规则

1. **色在边缘。** 面本身是薄的、透的；厚度由边缘光 `--glass-rim`、外侧发丝线 `--glass-edge` 与脚下阴影 `--glass-shade` 表达。面板正面不加渐变。
2. **厚而不透。** 层级越高越实：`.glass-panel`（面板列）< `.bg-card`（卡片）< `.bg-popover`（浮层）。
3. **深度 = 厚度。** 抬得越高，阴影越长越散；平面卡片不加浮层阴影。
4. **一个状态语言。** 选中使用 `.glass-chosen`；按下使用 `active:translate-y-px`；悬停只变一档底色（`--hover` / `--hover-faint`）。
5. **玻璃只在既有四类上。** `backdrop-filter` 由 `.bg-card` / `.bg-popover` / `.glass-panel` / `.glass-control` 提供，不给其他元素新增 `backdrop-blur`。
6. **默认纸面，液态可选。** 默认 `paper` 材质不写 `data-material`，由 `night-desk.css` 提供纸面表面；`liquid` 材质通过 `<html data-material="liquid">` 启用。主题只管颜色，材质只管表面，两者正交。

## 二、字号与圆角

字号事实源是 `web/src/index.css` 的 `@theme`：

| token | 值 / 行高 | 用途 |
| --- | --- | --- |
| `text-micro` | 11px / 1.4 | 极小的辅助标签、trace、代码注记 |
| `text-caption` | 12px / 1.45 | 分组标签、脚注、代码块、时间与计数 |
| `text-meta` | 13px / 1.45 | 时间戳、标签、副文案、表格与行内信息 |
| `text-ui` | 14px / 1.5 | 导航项、面板行、按钮、菜单项、表单 |
| `text-body` | 15px / 1.7 | 消息正文、说明段落 |
| `text-subtitle` | 17px / 1.35 | 面板内小节标题、卡片标题 |
| `text-display` | 22px / 1.2 | 指标大数、紧凑标题 |
| `text-section` | 18px / 1.25 | 页面分区标题 |
| `text-title` | 32px / 1.18 | 页面级标题 |
| `text-hero` | 44px / 1.02 | 欢迎页与主视觉标题 |

规则：

- 不写 `text-[13.5px]` 等任意字号；确需新尺寸时先确认能否用现有档位或通过字重、间距解决。
- Tailwind 内置 `text-xs` / `text-sm` 保留给 shadcn 基础组件。
- 数字列、耗时、Token 数使用 `tabular-nums`。
- 圆角只用 `--radius-sm/md/lg/xl/2xl/3xl/4xl`（6/10/16/24/32/40/48px）或胶囊值，不写任意圆角字面量。

## 三、动效

| token | 值 | 用途 |
| --- | --- | --- |
| `duration-fast` + `ease-standard` | 120ms / `cubic-bezier(0.2,0,0,1)` | 只变颜色或背景（hover、选中、禁用） |
| `duration-base` + `ease-out-quint` | 200ms / `cubic-bezier(0.22,1,0.36,1)` | 有位移或尺寸变化（展开、旋转箭头、气泡出现） |
| `duration-slow` | 320ms | 整块进出（抽屉、浮层、页面切换） |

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
| `web/scripts/check-type-scale.mjs` | 无任意字号/圆角字面量、`transition` 必须带时长、无 `shadow-*`；存量记在 `web/scripts/type-scale-baseline.json`，只准降 |
| `web/scripts/check-css-weight.mjs` | 生效的 `backdrop-filter` 声明不超过 10 组 |
| `web/scripts/check-spacing.mjs` | 自绘边框/底色容器的内边距下限 |
| `web/scripts/check-hardcoded-colors.mjs` | `.tsx` 不含硬编码颜色与非语义调色板类 |
| `scripts/check-accent-text.mjs` | 主色只做填充，不用于文字/边框/焦点 |
| `scripts/check-contrast.mjs` | 直接读取 CSS token 计算 WCAG 对比度；正文与次要文字、按钮、链接达到门槛 |
| `scripts/check-no-purple.mjs` | 270°–325° 紫色相禁用；仅 `wisteria-light` / `wisteria-dark` 家族块显式豁免 |
| `scripts/check-chroma.mjs` | 强调色 OKLCH chroma ≤ 0.22（含 `--clash`） |

守卫失败时修改 token 或实现，不放宽守卫。

## 六、主题、材质与密度

### 6.1 主题

`web/src/lib/theme.ts` 是主题读写的唯一入口，组件只调用 `setTheme`。启动时由 `restoreTheme()` 恢复；`maxma.theme` 保存完整的 `family-mode` ID。旧的 `light` / `dark` 自动迁移到 `flexoki-light` / `flexoki-dark`。

十一套家族，每套都有 `light` / `dark`：

| 家族 | 中文名 | ID 前缀 |
| --- | --- | --- |
| Flexoki | 暖纸 | `flexoki-` |
| Monochrome | 墨白 | `mono-` |
| Everforest | 苔原 | `everforest-` |
| Primrose Peach | 蜜桃 | `primrose-` |
| Light Pink | 樱花 | `sakura-` |
| Kanagawa | 墨浪 | `kanagawa-` |
| Sweet Cool | 甜酷 | `sweetcool-` |
| Deep Sea | 深海 | `deepsea-` |
| Wisteria | 藤紫 | `wisteria-` |
| Azure | 蔚蓝 | `azure-` |
| Camellia | 茶花 | `camellia-` |

默认 `flexoki-dark`。外观页的家族卡使用真实 `data-theme` token 预览，不在 TSX 中复制色值。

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
.turn-virtual { content-visibility: auto; contain-intrinsic-size: auto 600px; }
```

Chromium 跳过屏外子树的样式、布局与绘制，不改变 DOM 与滚动位置。约束：

- 屏外高度为估算值，滚动条在未访问区间可能偏短；`scrollToBottom()` 做多帧校正，访问过的轮次会记住实测高度。
- 屏外内容不在渲染树中，页内 Ctrl+F 与跨屏选择只覆盖已渲染部分；全文检索走会话搜索。
- React 组件仍挂载；这是渲染跳过，不是 DOM 虚拟化。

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
