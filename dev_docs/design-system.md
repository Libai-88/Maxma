# 设计系统（尺度、材质、状态）

> 材质与基础 token 的事实源是 `web/src/solid-glass.css`；五套主题配色的事实源是
> `web/src/theme-palettes.css`。这份文档说明**为什么**是这些数，以及**新页面该用哪一档**。
> 建立于 2026-11-18 的排版整理（此前 33 个视图写了 125 处任意字号、11 个档位）。

## 一、五条材质规则（来自 Solid Glass 主题）

1. **色在边缘。** 面本身是薄的、透的；厚度靠边缘的光（`--glass-rim`）、外侧发丝线（`--glass-edge`）和脚下的影（`--glass-shade`）说出来。面板正面不加渐变。
2. **厚而不透。** 越高的层越实：`.glass-panel`（面板列）< `.bg-card`（一张卡）< `.bg-popover`（浮层）。
3. **深度 = 厚度。** 抬得越高，影越长越散；不要给平的卡片加浮层的影。
4. **一个状态语言。** 选中就是 `.glass-chosen`；按下去就是 `active:translate-y-px`；悬停只变底色一档（`--hover` / `--hover-faint`）。
5. **玻璃只在既有四类上。** `backdrop-filter` 由 `.bg-card` / `.bg-popover` / `.glass-panel` / `.glass-control` 提供，**不要给别的元素加 `backdrop-blur`**。

## 二、字号：六档，没有第七档

| token | 值 | 用在哪 | 不要用在哪 |
|---|---|---|---|
| `text-caption` | 11px / 1.45 | 分组标签、代码块、脚注、trace | 正文 |
| `text-meta` | 12px / 1.45 | 时间戳、计数、标签、副文案 | 表单值、段落 |
| `text-ui` | 13px / 1.5 | 导航项、面板行、按钮文案、菜单项 | 长段落 |
| `text-body` | 14px / 1.65 | 消息正文、说明段落、表单值 | 表格单元格（用 meta） |
| `text-subtitle` | 16px / 1.35 | 面板内小节标题、卡片标题 | 页面级大标题（用 `text-xl` 以上） |
| `text-display` | 22px / 1.15 | 指标大数 | 任何正文 |

规则：

- **不要写 `text-[13.5px]` 这种任意值。** 需要第七个尺寸的时候，通常是间距或字重的问题。
- `text-xs` / `text-sm` 这两个 Tailwind 内置档保留给 shadcn 组件（它们是 12/14，恰好落在 meta/body 上）；视图里请用 token。
- 数字列、耗时、Token 数一律配 `tabular-nums`，否则刷新时列宽会跳。

## 三、动效：三种时长，两条曲线

| token | 值 | 用在哪 |
|---|---|---|
| `duration-fast` + `ease-standard` | 120ms / `cubic-bezier(0.2,0,0,1)` | 只变颜色或背景（hover、选中、禁用） |
| `duration-base` + `ease-out-quint` | 200ms / `cubic-bezier(0.22,1,0.36,1)` | 有位移或尺寸变化（展开、旋转箭头、气泡出现） |
| `duration-slow` | 320ms | 整块进出（抽屉、浮层、页面切换） |

`prefers-reduced-motion` 已在 `index.css` 全局降级，不要再逐组件写一遍。

代码里的公共类名在 `web/src/lib/ui.ts`：

```ts
focusRing   // 2px 环、ring/55、不偏移
interactive // transition-colors duration-fast ease-standard
press       // active:translate-y-px duration-fast ease-out-quint
```

## 四、层级：三级

| 类 | 用于 | 值 |
|---|---|---|
| `elev-1` | 贴在页面上的小件（chip、悬浮按钮） | rim + 发丝线 + 1px 接触影 |
| `elev-2` | 页面由它铺开的卡与面板 | 同 `.glass-panel` |
| `elev-3` | 浮在页面上的菜单、popover、dialog | 同 `.bg-popover` |

**`.bg-card` / `.bg-popover` 本身就画了这些影**（它们是无层样式，会盖住 Tailwind 的 `shadow-*`）。所以：

- 玻璃面 **不要**再写 `shadow-sm/lg/2xl`——那些类从来没生效过，留着只会误导下一个人。
- 非玻璃面（`bg-background`、`bg-muted`）要抬起来时用 `elev-1/2/3`。

## 五、五道自动化守卫

| 脚本 | 断言 | 失败时怎么办 |
|---|---|---|
| `web/scripts/check-type-scale.mjs` | 无任意字号、`transition` 必须有时长、无散落 `shadow-*` | 按提示改成 token；确属例外才动基线 |
| `web/scripts/check-css-weight.mjs` | `backdrop-filter` 生效声明 ≤ 8 组 | 不要靠加模糊变美 |
| `web/scripts/check-spacing.mjs` | 自绘边框/底色容器的内边距下限 | 补 `p-2 / px-2 / py-1.5` |
| `scripts/check-contrast.mjs` | 12 组主题 token 的 WCAG 比值（fg/bg ≥ 7、muted / 按钮 / 链接 ≥ 4.5） | 改 token，不要靠"看起来还行" |
| `scripts/check-no-purple.mjs` | 两份主题 CSS 里没有 270°–325° 的紫罗兰色相 | 换成蓝/青/粉，不要用紫灰“显高级” |
| `scripts/check-chroma.mjs` | 强调色 OKLCH chroma ≤ 0.12（不用 HSL 饱和度——它在浅色上会把柔和的淡樱粉误判成 54%） | 只降 chroma、不动色相与明度；“太鲜艳”是 chroma 问题，不是对比度问题 |

全部挂在 `bash scripts/verify-all-gates.sh` 里。排版守卫是**棘轮**：存量记在
`web/scripts/type-scale-baseline.json`，只准降不准涨；当前已降到 **0 条**（即硬约束）。
改动后跑一次 `node scripts/check-type-scale.mjs --prune` 收敛基线。

对比度守卫**不维护第二份色表**：它直接读 `web/src/solid-glass.css` 的 `:root` / `.dark`，
以及 `web/src/theme-palettes.css` 的 10 个 `[data-theme]` 块，把 OKLCH 转成线性 sRGB 再按
WCAG 相对亮度算；玻璃卡片（`--card` 带 alpha）和芯片（`--secondary` 带 alpha）先与页面底色
做 alpha 合成，再跟文字比——否则算的是"叠好后的景"对"没叠的色"，结论会虚高。它守的是
**12 组**搭配（基础浅/深 + 五套主题 × 明暗），共 **84 项**。

## 六、视觉验收（截图存证）

`scripts/verify-ui-visual.mjs` 起真实后端 + 真实 Electron 窗口（1280×800），把六个关键页面
（空对话 / 有会话 / 指标 / 设置 / 扩展 / 外观）截图到 `dev_docs/visual/<日期>/`，并输出每张图的
尺寸与平均亮度。亮度是廉价探针：玻璃塌了、遮罩写错、页面空白，会先在这里露馅。

```bash
bun scripts/verify-ui-visual.mjs                 # 存证到当天目录
bun scripts/verify-ui-visual.mjs --update-baseline  # 覆盖 dev_docs/visual/baseline/
VISUAL_THEME=flexoki-light bun scripts/verify-ui-visual.mjs # 亮色抽查（完整 ThemeId，不是旧的 light/dark）
```

驱动每次运行都换一个干净的 Electron profile（`app.setPath('userData', mkdtemp)`）。
不这么做，上一次亮色抽查写进 `localStorage` 的 `maxma.theme` 会留到下一次，
"深色基线"就悄悄变成亮色（本轮真踩过：基线平均亮度从 17 跳到 228）。

**"有会话的对话页"以前是假绿。** 早先脚本只 `POST /api/sessions` 建个空会话就截图，
于是 `chat-empty` 与 `chat-session` 是同一张图（连字节数都一样）。现在脚本先起一个本地假模型
（OpenAI 兼容 SSE，端口 8135），用 WS 真发三个回合（带标题、列表、行内代码的回答），
再回读 `/messages` 确认落库；空态页则另建一个**空会话**——不能靠删 `localStorage` 键，
会话 store 在没有本地记录时会"默认续上最近一次对话"，删键反而拿到有消息那条。
两张图各自断言轮次数：`chat-session` ≥ 3、`chat-empty` = 0，做不到就直接红。
（`article` 是一个回合一个，不是一条消息一个。）

像素级 diff 没有做：要自己解 PNG（zlib + filter），维护成本高于收益。改动前后人工对照这两组图即可。

**窄窗巡检（960×720，2026-11-30 起）。** 同一次运行会先跑一趟 960×720，再跑宽屏那趟，
产物是同名的 `-narrow` 后缀（`dev_docs/visual/<日期>/chat-empty-narrow.png` 等）。
理由很直白：宽屏六页全绿不代表窄窗不挤，而此前窄窗一次都没看过。结构检查之外，
**这一趟也跑探针**——只有空会话防连点、命令面板键盘、MCP 表单、以及输入区那支只读的
`NARROW_CHAT_PROBE`（抽屉开合 / `/` 菜单 / `@` 菜单）；宽屏那支 `RENAME_PROBE` 会改名、
会删会话，跑在窄窗上会把后面宽屏那趟的会话毁掉，所以换掉而不是跳过。

`overflowX`（`documentElement.scrollWidth - clientWidth`）由驱动回传：整页被撑出横向
滚动条时，多出来的部分在截图之外，光看图看不出来。

顺序不能反：宽屏那趟的探针会删会话、改标题。起初把窄窗放在宽屏之后，灌入的会话已经
被删掉，`chat-empty-narrow` 与 `chat-session-narrow` 落成同一张图（字节数完全相同），
亮度、尺寸、路由全部照样"通过"。现在窄窗先跑，并且对这两页各自断言轮次数（0 / ≥3）。

## 七、滚动边缘

滚动容器加 `scroll-fade` 类 + `ref={useScrollFade()}`（`web/src/lib/useScrollFade.ts`）。
它在滚动时写 `data-fade-top` / `data-fade-bottom`，CSS 据此加 24px 遮罩：

- **没滚动就不渐隐**：静态 `mask-image` 会把首屏标题永久淡掉，比不渐隐更糟；
- 内容不足一屏两侧都不渐隐（判定见 `lib/scrollFade.ts` 的 `computeScrollEdges`，有单测）；
- 遮罩兜底是 `none`，未滚动时不给内容建合成层。

## 八、主题与密度的唯一入口

`web/src/lib/theme.ts`（读 / 写 / 应用 / 启动恢复）是唯一入口。此前主题只在"打开外观页"时生效，
重启后选了浅色的人照样看到深色；引导页还往另一个键（`maxma-theme`）写。
现在 `main.tsx` 在等后端之前调用 `restoreTheme()`，组件只调 `setTheme`。

`ThemeId` 是 `family-mode` 的完整 ID，例如 `flexoki-dark`、`sakura-light`；`applyTheme`
按模式切 `.dark`，并把完整 ID 写到 `<html data-theme>`，让 `theme-palettes.css` 按家族覆盖 token。
旧的 `light` / `dark` 仍在读取层迁移到 `flexoki-light` / `flexoki-dark`，已有用户的
`maxma.theme` 不会失效。

### 五套无紫主题

| 家族 | 中文名 | 气质 | ID 前缀 |
|---|---|---|---|
| Flexoki | 暖纸 | 奶油纸、墨黑与铜青，白天最耐看 | `flexoki-` |
| Everforest | 苔原 | 奶油纸与苔绿，低饱和、护眼 | `everforest-` |
| Primrose Peach | 蜜桃 | 蜜桃、报春粉与薄荷 | `primrose-` |
| Light Pink | 樱花 | 灰粉与炭黑，轻但不幼 | `sakura-` |
| Kanagawa | 墨浪 | 墨蓝、浪白与橘，安静里有锋利的边 | `kanagawa-` |

每套都有 `light` / `dark` 两态；默认 `flexoki-dark`。外观页用五张家族卡，每张卡里放
**真实的 `data-theme` token 预览块**，不在 TSX 里另抄一份 hex；引导页只给
`暖纸 · 浅色` 与 `墨浪 · 深色` 两个起点，完整五套留在外观页。

**无紫是硬约束。** 所有主题 token、语法高亮、背景第二色相都不落进 OKLCH 的
270°–330° 紫色带（`check-no-purple.mjs` 按 **270°–325°** 拦紫罗兰，325° 以上归樱花粉）。
`themeColor.ts` 的 `deriveAltHue` 在 `+28°` 落入紫色带时先试 `-28°`，两边都落入时落到
冷侧 `235°`；浅色的 `--syn-name` 也改成蓝而不是紫。
被否决的候选（Rosé Pine、Catppuccin Mocha、Lavender）都是因为深色底或强调色偏紫。

`web/src/lib/density.ts` 同构，存 `maxma.density`，值只有 `comfortable` / `compact`，
写到 `<html data-density>`。CSS 侧三档变量：

| 变量 | comfortable | compact | 作用点 |
| --- | --- | --- | --- |
| `--density-row` | 0.5rem | 0.3125rem | 导航行高（`.density-row`） |
| `--density-stack` | 1.25rem | 0.75rem | 列表/分组间距（`.density-stack`） |
| `--density-page` | 1.5rem | 1.125rem | 页面留白（`.density-page`、`.ds-view`） |

**密度只管纵向节奏**，不动字号、不动控件尺寸：字号属于尺度（六档 `--text-*`），
密度属于呼吸感；绑在一起会让"更紧凑"顺势牺牲可读性，控件缩到 30px 以下还会误触。

## 九、亮色主题复查与实测对比度（2026-11-18）

用 `VISUAL_THEME=flexoki-light` 截了六页逐张目检（对话空态 / 有会话 / 指标 / 设置 / 扩展 / 外观）：

- 没有发现"反色错位"（白字压白底、深色卡片残留深底图）一类的问题；
- 侧栏当前项与选中卡片都落在 `.glass-chosen`，浅色下靠亮度差 + 勾号区分，可辨。

**"浅色 muted 偏淡"这个判断是错的，已用测量推翻。** 当轮目检时我把
`--muted-foreground: oklch(0.47 0 0)` 判成"对比度临界"，写进了本文件；
`scripts/check-contrast.mjs` 实测是 **5.47:1**（背景 0.925），早已过 WCAG AA 的 4.5:1。
目测在浅色上尤其不可靠——低了看不出来，高了也看不出来。

守卫第一次跑就把**深色**的短板量出来了（浅色反而没问题）：

| 场景（深色） | 修前 | 修后 |
|---|---|---|
| muted vs background | 7.82:1 | 11.12:1 |
| muted vs card（46% 玻璃） | 6.42:1 | 9.12:1 |
| muted vs **secondary**（芯片/标签，10% 白） | **2.75:1 ✗** | 4.86:1 |
| secondary-fg vs secondary | 6.54:1 | 8.12:1 |

2.75:1 的来源：芯片是 10% 白叠在 `oklch(0.16)` 上，底色被抬到约 L≈0.24，而
`--muted-foreground` 是 0.72 的灰，两者太近。指标页的「运行 14s」、类别标签都是这个搭配。
修法是抬深色的两处 token（不动浅色、不动任何组件）：

- `--muted-foreground: 0.72 → 0.82`（次要文字整体提亮一档）
- `--secondary: 10% → 7%`（芯片更收敛，不再把底抬那么高）

改完 12 组全部 ≥ 门槛，`node scripts/check-contrast.mjs` 退出码 0（84/84 项）。

## 十、长会话的离屏渲染（2026-09 起）

`ChatWindow` 的 `TurnBlock` 给除最后一轮之外的 `<article>` 加 `.turn-virtual`：

```css
.turn-virtual { content-visibility: auto; contain-intrinsic-size: auto 600px; }
```

它让 Chromium 跳过**屏外子树**的样式计算 / 布局 / 绘制，不需要 JS 介入，也不动 DOM 与滚动位置。
用 `scripts/measure-turn-virtual.cjs` 在真实 Electron 里铺 300 个"富轮次"量过（可复现）：

| | 插入后首次同步布局 | 总高度 |
|---|---|---|
| 不加 `.turn-virtual` | **62.9ms** | 244,108px |
| 加 `.turn-virtual` | **1.5ms** | 194,408px（按 600px 估算） |

代价两条，都写进代码注释里：

1. **估算高度比真实偏小约 20%**（600px vs 实测约 814px/轮）。所以滚动条长度在"从没进过视口"
   的区间偏短，跳到底部要连续几帧校正——`scrollToBottom()` 因此改成最多 4 帧的循环；
   用 `contain-intrinsic-size: auto` 让访问过的轮次记住实测值，误差会随浏览收敛。
2. **屏外内容不在渲染树里**：Ctrl+F 页内查找、跨屏大范围选中文字，只能命中已渲染部分。
   对"看最近几轮"的对话场景可以接受；若要全文检索历史，走会话搜索而不是页面查找。

它省不到的地方：React 的挂载与协调成本（几百轮仍是几百个组件）。真要做完整虚拟化，
就得卸载 DOM——历史消息将不可选中、不可页内查找、搜索锚点失效，权衡后没这么做。

## 十一、会话标题与重命名（2026-11-18）

标题曾经恒为「会话 <id 前 8 位>」：`ChatHeader` 只读 `const_name`，后端的列表与详情
都不带 `name`，重命名的 `PUT /api/sessions/:id/name` 早就存在却没有任何界面入口。

现在分三档回退，越靠前越"人话"：

| 档 | 来源 | 何时出现 |
|---|---|---|
| 1 | `name` | 用户在「更多会话操作 → 会话名称」里设过 |
| 2 | `preview` | 没设名字但有消息：后端取**第一条**用户消息，压成一行、≤60 字 |
| 3 | `新会话` / `会话 <id 前 8 位>` | 还没聊过 → `新会话`；聊过却仍没名字 → id |

落点：

- `bun-sidecar/src/kernel/session-catalog.ts`：`PersistedSessionInfo` 加 `name`，
  由 `manager.getSessionName()` 读回。pi 把会话名存成一条 `session_info` 条目，
  不回读它，重命名过的会话**一重启**就退回 id。
- `bun-backend/src/routes/sessions.ts`：`firstUserText()` 算 `preview`；活会话的列表与
  详情都带 `name` + `preview`。
- `web/src/lib/sessionMeta.ts`：三档回退的唯一实现 `sessionTitle()`，页头、并行标签、
  会话抽屉、Quick Chat 下拉都从这里取（此前四处各写一套，口径互相打架）。
- `web/src/views/ChatView.tsx`：更多菜单顶部一个 `#session-name-input` + 保存，
  Enter 亦可提交；空串即清除，提示写明"没设名字时标题取首条消息"。

验收不是"看一眼标题"：截图脚本给灌好的会话起名 `排版与空态的收口`，驱动回读
`header h1` 断言**等于**这个名字；空会话页断言等于 `新会话`。截图之后再跑一段
`RENAME_PROBE`（`page.probeAfter`）——真的点开菜单、填名字、按保存、读回页头，
所以"入口存在但保存无效"也会红。负向验证做过一次：把 `ChatHeader` 里的 `name`
去掉重跑，断言立刻点名失败（页头退回首条消息），证明守卫生效而不是摆设。

### 11.1 收口（2026-11-29）

重做页层级时加的**并行会话标签**（`SessionTabs`）漏了这一档：只认 `name`，没有就
直接露 `会话 <id 前 6 位>`。于是新建的空会话，页头写「新会话」、旁边的标签却写
「会话 7ea009」——同一次对话两个名字，人第一反应是串台。

现在三档回退收进纯函数 `web/src/lib/sessionMeta.ts`，标签也走同一条路；单位测在
`web/tests/sessionMeta.test.ts`（命名、压缩换行、空会话、聊过却没名字四种情形）。
同一份文件还带两个列表工具：

- `filterSessions(sessions, query)`：抽屉顶部搜索，名字 / 内置名 / 首条消息 / id
  都能命中；没命中时给出"没有匹配…"与清除入口，而不是一张空列表。
- `formatSessionWhen(ms)`：抽屉右侧时间，刚刚 / N 分钟前 / 3 小时前 / 昨天 /
  11-12 / 2025-12-14。同一条模板问出来的会话（预览一模一样）靠它区分。时间与
  删除按钮共用一个格子，悬停时时间让位，行宽不跳。

抽屉现在也能不碰鼠标走完：搜索框里 ↑↓ 移动选中行（到头回绕、行数变少时夹回
合法位置），回车直接打开并收起抽屉；搜索时输入框下面给出「匹配 N / 共 M」——
只看到两三条命中时，人没法判断是筛出来了还是丢了几条。一条会话都没有时不再是
「暂无会话」四个字，而是「还没有会话。按 Ctrl N，或点上面的 + 开始第一条」。
游标的回绕与夹紧在 `web/src/lib/listCursor.ts`，单测
`web/tests/listCursor.test.ts`；真实窗口里的这条路（打开 → 搜名字 → 匹配 1 / 共 2
→ 回车收起）由 `RENAME_PROBE` 顺带验收。

标签栏这一格也有两条边界：悬停提示改用会话名（不再把裸 id 弹出来）；三个标签
满时「+ 新会话」不消失，只是变灰，点一下说明「最多同时开 3 个会话，先关一个再开」
——按钮凭空不见最容易让人以为界面坏了。空会话上连点「+」、再按 `Ctrl+N`，都不该
多出标签；`scripts/verify-ui-visual.mjs` 的 `EMPTY_TAB_PROBE` 在真实窗口里走完这
三步验收：标签数不变 + 提示只出现一条（口径见第十四节）。

## 十二、收尾浮窗：完成后验收常驻（2026-11-18）

「完成后验收」原先内联在消息区与 composer 之间：回答一结束就多出一条卡片，
把输入框往下顶，长对话里还会把刚读到的段落挤出视口。它本质是**对上一轮的收尾
操作**，不该参与消息流排版。

现在与「实时调整」同属浮窗家族，但生命周期不同：

| 窗口 | 何时出现 | 何时消失 | 关闭方式 |
|---|---|---|---|
| 实时调整 `SteeringWindow` | 流式进行中 | 回合结束 | 收起 / 关闭（本轮不再弹） |
| 完成后验收 `TaskReviewWindow` | 回合结束且 `task_review_update(available)` | 用户「结果符合预期」或「按反馈修订」 | 只收起，**不关闭**——一直悬浮 |

两条窗口共用 `utils/floatingWindow.ts` 的钳制/默认锚点/存储逻辑：拖动位置与
收起态存 localStorage，视口变小时自动拉回可视区，窗口永远不会被拖出屏幕。
验收窗默认停靠右下、输入框上方，宽 `min(360px, 100vw-24px)`，`position: fixed`，
滚动聊天区时位置不变。

为什么没有关闭按钮：这一轮还没被确认或修订，关掉只会让用户以为"已经处理过了"。
需要腾地方时收起成标题条即可，它仍在那儿等着。

验收方式（`verify-ui-chat-roundtrip.mjs` 真实界面）：
回答结束后断言 `[data-slot="task-review-window"]` 存在、`position=fixed`、
在视口内；再滚动聊天区，窗口位移必须 ≤1px；等 1.5 秒仍在。截图存证
[task-review-floating.png](visual/task-review-floating.png)。

## 十三、命令面板：最近使用（2026-11-29）

面板打开的第二次，多半是想把刚才那个动作再来一次，而不是去别的地方。空查询时
顶部固定一组「最近使用」，记最近三次；一旦开始输入，这组就让位给搜索结果，不抢
首屏的注意力。

只存命令 id（`maxmahere.command-recents.v1`），不存文案：命令改名或下线后，
老 id 找不到对应项就自然跳过，面板里不会留下一条点不动的死项。纯函数在
`web/src/lib/commandRecents.ts`，单测 `web/tests/commandRecents.test.ts`。
入口是否真接上由 `verify-ui-visual.mjs` 的 `PALETTE_RECENTS_PROBE` 在真实窗口验收：
打开面板 → 搜「运行指标」→ 回车执行 → 重开面板，首组必须是「最近使用」。

## 十四、全局键的归属，与「同一个动作不产生两份结果」（2026-11-29）

三个全局键现在都归 `AppShell` 管：`Ctrl/Cmd+K` 开命令面板、`Ctrl/Cmd+N` 新会话、
`Ctrl/Cmd+L` 回到输入框。原因不复杂——这三个动作都要导航，而 `useNavigate` 只有
Router 里才有；此前它们散在启动编排 `useAppInit` 里，靠自定义事件通知导航，其中
`Ctrl+L` 派发的还是 `maxma:focus-input`（真正的监听在 `maxma:focus-composer`），
在非对话页按下去等于按了个空气。

同一个教训还落在「新会话」上：标签栏、会话抽屉、命令面板三个入口都学会了「当前
这块本来就空着就别再开」，唯独 `Ctrl+N` 还在无条件 `createSession()`，连按两次
就多出两个同名的「新会话」标签。判断现在只有一份：
`web/src/lib/sessionIntent.ts` 的 `planNewSession`（纯决策，可单测）与
`startNewSession`（取 store 现状），四个入口都调它，文案
`EMPTY_SESSION_HINT` 也只在这里写一次。

提示也不再叠：一份内容连点两次，往往说明「上一次好像没反应」，此时再盖一条相同
的只会加深这个错觉。全局 toast 用 `maxma:<message>` 作 sonner 的 `id`，同一句话
第二次到达时替换原条，而不是并排两条。

验收（`EMPTY_TAB_PROBE`，真实窗口）：空会话页连点「+ 新会话」→ 按 `Ctrl+N` →
再点一次「+」，标签数必须仍是 2 → 2，且「还没开始」的提示**只出现 1 条**。

## 十五、空态：说清「为什么空」和「下一步在哪」（2026-11-29）

空态最容易让人以为页面坏了。一句「无数据 / 暂无」只回答了「这里空」，没回答
「为什么空」「我能做什么」，所以这一轮把还留着的那几处补成了两句：

- 指标面板里的柱状图：`还没有样本，跑一次对话后这里开始统计`；
- 走势条：`还需要一个采样点才能画出走势`；
- 会话抽屉：`还没有会话。按 Ctrl N，或点上面的 + 开始第一条`；
- 规则页：`还没有规则。把反复交代的要求写成一条（比如「回答先给结论」），以后就不必每轮再说`；
- 协作页：分享链接与快照各一句，说明它们是干什么的、按钮在哪；
- 隐私页的日志：带筛选时说「这个类型还没有请求记录」，不说「暂无日志」——不然会被读成
  「一条都没发生过」；没有筛选时才说「发起一次对话后，这里会逐条列出每一次调用」；
- 能力页的运行时设置、工具与扩展页的工具 tab：同样各补一句原因。

写法上有两档，别混：**整块/整页**的空态用 `components/common/EmptyState`
（眉标、标题、一句提示、可选动作；它带的 `eyebrow` 可以沿用所在页的口径，如
`tools / 00`）；**列表行内**的空态保持一行句子，别再外套一层卡片——行内空态跟着
列表的边框走，加卡片只会把一张空表撑成两截。

## 十六、模态面板的键盘闭环：焦点从哪来、回哪去（2026-11-30）

命令面板是全键盘入口（`Ctrl+K`），但它自己有两个说不通的地方：

一是**关掉之后光标不知道去哪**。面板由 `AppShell` 条件渲染，关掉即卸载；以前卸载时
浏览器把焦点丢回 `body`，从输入框按 `Ctrl+K` 进来、按 `Esc` 退出去的人，得从头 Tab
一遍才能接着写。现在面板挂载时记住 `document.activeElement`，卸载时若它还在文档里
就还给它（`restoreFocusRef`）。命令真的要跳走页面时，原元素已经卸载，`isConnected`
为假就安静跳过，不会把焦点塞进一个死的节点。

二是**Tab 会把焦点带出面板**。面板是 `aria-modal` 的对话框，后面还有整页可聚焦元素；
以前按 Tab，焦点一路跑到背后的页面上，对话框还开着。现在 Tab / Shift+Tab 在候选之间
走（和 ↑↓ 同一条 `moveCursor`，到头回绕），焦点始终留在输入框里。

读屏也要能知道选中了哪条：候选带 `id="command-<id>"`，输入框挂
`aria-activedescendant`。这条不是装饰——方向键在输入框里移动的是「虚拟选中」，
不写这个属性，读屏只会听到「输入框」。

验收在 `scripts/verify-ui-visual.mjs` 的 `PALETTE_RECENTS_PROBE` 里（真实窗口）：
先记住 `main` 为来源焦点 → 开面板 → ↑ 一下、Tab 一下，`aria-activedescendant` 必须
两次都变 → 连按 12 次 Tab，`document.activeElement` 必须仍是面板输入框 → `Esc`，
面板消失且焦点回到 `main`。

## 十七、补全菜单：候选要能用方向键走到（2026-11-30）

输入框上悬着两个菜单：打 `/` 出斜杠命令，打 `@` 出工具提及。它们此前只认鼠标——
候选的 `onMouseEnter` 会跟着走、`onClick` 会执行，可方向键按下去什么都不发生；
`Enter` 只会认第一条（`slashMatches[slashActive]` 恒为 0），`@` 菜单更是连「当前选中哪条」
都没记录，`aria-selected` 写死成 `false`。

现在按键先过菜单：`Composer` 多了 `onKeyDownBeforeSend`，返回 `true` 表示这个键被菜单用掉了，
不再落到「Enter 发送」上。菜单里的行为：

- `↑` / `↓` 走候选，到头回绕（和会话抽屉同一条 `moveCursor`）；行数变少时用 `clampCursor` 夹回合法行；
- `Tab` 等于「采用当前候选」——菜单开着时 Tab 的默认行为是把焦点挪走，等于把没写完的半句丢掉；
- `/` 菜单的 `Enter` 仍按「执行选中的命令」处理；`@` 菜单的 `Enter` 是「插入这个名字」；
- `Esc` 只收起菜单，不动已经打下的字。

两个菜单都想开时只认一个（`/goal @xxx` 这种输入）：`@` 更具体，优先它，斜杠菜单让位——
两层浮层叠在同一位置，谁也说不清 Tab 会选到哪一层。

读屏这一侧：`textarea` 挂 `role="combobox"` 与 `aria-expanded` / `aria-controls` /
`aria-activedescendant`，候选带 `id="composer-slash-<i>"`、`id="composer-at-<i>"`。

验收在 `scripts/verify-ui-visual.mjs` 的 `RENAME_PROBE` 末段（真实窗口）：在对话页打一个 `/`，
读到 11 条候选 → 按两次 `↓`，`aria-activedescendant` 必须落到 `composer-slash-2` 且该行
`aria-selected="true"` → `Esc`，菜单消失而输入框里的 `/` 还在。

## 十八、删掉的会话，不能留下一条点不开的标签（2026-11-30）

标签栏只记 id（`maxmahere.session-tabs.v1`），不记会话还在不在；`deleteSession` 也只动
会话列表。于是删掉一个会话之后，标签栏里那一条还挂着——点上去 `switchSession` 找不到
这个 id，什么也恢复不了，人得到的是一块空白，还以为是刚才那个会话坏了。

收尾放在删除动作里，而不是标签栏的渲染里：`stores/session.ts` 在 `deleteSession` /
`batchDelete` 之后调 `useSessionTabs.closeMany(ids)`，`clearTempSessions` 之后调
`closeMissing(liveIds)`。判断本身是纯函数 `dropTabIds(ids, gone)`
（单测 `web/tests/sessionTabs.test.ts`）。不在标签栏里「拿 sessions 列表反推」，
是因为刚建好的会话在 `refreshSessions` 回来之前还不在列表里，反推会把它误收掉。

同一处还补了抽屉的入口：抽屉一打开就把光标放进搜索框。上一轮加的 ↑↓ 选行、回车打开
此前要先用鼠标点一下搜索框才生效——对一抽屉会话来说，等于白给了一套快捷键。

验收（`RENAME_PROBE` 末段，真实窗口）：把灌入的会话改名成「重命名自检」→ 打开抽屉点它的
删除 → 确认 → 标签栏里不能再出现「重命名自检」；抽屉段同时读 `focusedOnOpen`，必须是 `true`。

抽屉里的 Esc 是**两级**（2026-11-30 补）：有搜索词先清词，词已空就直接收起抽屉。
此前光标停在搜索框时 Esc 只会清词，第二次按下去什么都不发生——键盘用户一旦打开抽屉
就再也关不掉，只能去点右上角的 ×。窗口级 Esc 处理器刻意跳过输入框，所以这条语义
必须写在搜索框自己的 `onKeyDown` 里。窄窗那趟的 `NARROW_CHAT_PROBE` 会真的按两次验它。

## 十九、新页面自查清单

- [ ] 字号只用六档 token（`text-caption/meta/ui/body/subtitle/display`）
- [ ] 段落用 `text-body`，表格与行内信息用 `text-meta`，导航与按钮用 `text-ui`
- [ ] 过渡带 `duration-*` 与 `ease-*`（或直接用 `lib/ui.ts` 的常量）
- [ ] 玻璃面不写 `border` / `shadow-*`（材质自带）；非玻璃面用 `elev-*`
- [ ] 不新增 `backdrop-blur`
- [ ] 数字列加 `tabular-nums`
- [ ] 整块空态用 `components/common/EmptyState`（行内空态一句话即可，见第十五节），加载用 `components/ui/skeleton`
- [ ] 可滚动长列表加 `scroll-fade` + `useScrollFade`
- [ ] 主题相关一律走 `lib/theme.ts`，密度相关走 `lib/density.ts`，不要自己碰 `localStorage` 或 `document.documentElement`
- [ ] 纵向节奏用 `.density-row` / `.density-stack` / `.density-page`，不要写死 `py-*`、`gap-*`、`p-6`（否则密度开关对这块无效）
- [ ] 模态面板：`Esc` 关闭后焦点回到打开它的元素（见第十六节）；`Tab` 不把焦点带出面板；受控选中项挂 `aria-activedescendant`
- [ ] 输入框上的补全菜单（`/`、`@`）支持 ↑↓ / Tab / Esc，选中行 `aria-selected` 跟随（见第十七节）
- [ ] 删除/清空会话后，标签栏里不留下点不开的 id（`closeMany` / `closeMissing`，见第十八节）
- [ ] 单文件不越过 800 行；已过线的文件再往里加东西，先拆出去（`node scripts/check-file-size-budget.mjs` 只许收紧，不许用 `--write` 给新越界开绿灯）
- [ ] 新页面要在 960 宽下也看一眼（`verify-ui-visual.mjs` 的窄窗那趟会存证）；整页不许出现横向滚动条
