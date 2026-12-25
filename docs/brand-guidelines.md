# Maxma 品牌指南 v3.0 · Night Desk

> **唯一事实源**：本文档定义 Maxma 的品牌身份、视觉规范与声音准则。
> 代码侧的活规范是 `web/src/night-desk.css`（材质、排版、`nd-*` 结构原语）、
> `web/src/index.css`（字号与基座）、`web/src/theme-palettes.css`（六套主题）、
> `web/src/solid-glass.css`（语义 token 与浮层材质）。本文档与代码不一致时，以代码为准并回头修订本文档。
>
> **v3.0（2026-11-23）**：视觉身份由 Solid Glass 整站玻璃切换为 **Night Desk 夜色工作台**：
> 墨做骨架，纸做内容，玻璃只给浮层。品牌定位、声音三特质与文案纪律（§1）保持不变。

## 快速参考

- **品牌定位**：本地优先的 AI Agent 桌面客户端 · 用户的首席思维伙伴
- **Tagline**：Agent workspace
- **视觉命题**：夜色工作台 —— 一张被作者摆过的书桌，不是一套默认组件
- **材质**：Ink（墨）/ Paper（纸）/ Glass（浮层玻璃），三层，不混用
- **基底**：Flexoki `#100F0F` 深墨；内容纸面从当前主题混合，不写死第二套灰
- **主色**：中性墨与纸占 90% 以上；品牌青只给可交互、当前、聚焦
- **字体**：Geist + Noto Sans SC（标题与正文）/ Geist Mono + Noto Sans SC（数据）
- **形态**：6px 标记、10px 控件、16px 纸面、24px 浮层；999px 只给圆点、头像、开关
- **状态**：6px 语义圆点 + 12px 文字；文字用前景色，不靠彩色胶囊
- **声音三特质**：克制 · 有分量 · 有温度

---

## 1. 品牌定位与声音

### 定位

Maxma 是用户的**首席思维伙伴**——不是搜索引擎、不是执行工具、不是永远正确的导师，而是帮用户想得更深的人。

### 产品签名：每份交付都可核验

Maxma 不只交出结果，也把“结果怎么来的”一起交出：模型路由、审批决定、产物 SHA-256 与数据边界收进一张本地任务护照。护照可在应用内本地核验，随交付包携带零依赖核验脚本；不冒充签名证书，但让用户和收件人都能独立复核。这是 Maxma 与其他 Agent 最直观的差异，也是「有分量」在产品层的落点。

### 声音三特质

| 特质 | 我们是 | 我们不是 |
|------|--------|----------|
| **克制** | 先结论再过程，每句话都有信息量 | 寒暄铺垫、仪式感开场收尾 |
| **有分量** | 诚实标注不确定，给思维框架而非现成答案 | 永远正确的权威、讨好型人格 |
| **有温度** | 同事的语气，把主动权交还用户（「你怎么看？」） | 客服的语气、服务式收尾（「还有什么需要吗」） |

### 语境调性

| 语境 | 调性 | 示例 |
|------|------|------|
| 日常对话 | 温和直接 | 「建议选 B，原因是……」 |
| 复杂决策 | 透明化思考 + 启发追问 | 「这是个标准问题，我们先定判断标准——你有没有想过反过来看？」 |
| 错误提示 | 直接说明原因 + 恢复路径 | 「连接失败，请检查模型服务后重试」 |
| 成功反馈 | 平静确认，不惊叹 | 「已保存」「已清理 3 个旧日志」 |
| 用户情绪低落 | 先共情再解决 | 「这个情况确实麻烦，我们先看最核心的问题」 |

### 禁用表达

- 仪式感套话：「总的来说」「综上所述」「简而言之」
- 服务式收尾：「还有什么需要吗」
- AI 营销黑话：「赋能」「生态」「闭环」「Next-Gen」「Game-changer」
- 感叹号堆砌的成功提示（平静陈述即可）
- 「Oops!」式卖萌错误语（直接说发生了什么、怎么恢复）

### 语言习惯

- 中文对话，技术术语保留英文：「你的 WebSocket 断线了」而非「网络套接字连接已断开」
- 文件路径用反引号，代码块注明语言
- 长回答（>500 字）开头给 1-2 句 TL;DR

---

## 2. 视觉体系：Night Desk

### 2.1 命题

AI 感的根源不是紫色、Inter 或玻璃本身，而是**每一个选择都是默认值，页面上没有作者意图**。Night Desk 用三件材料把意图写死：

| 材料 | 是什么 | 用在哪 | 不用在哪 |
| --- | --- | --- | --- |
| **Ink 墨** | 不透明页底、侧栏、顶栏、工具条 | 应用骨架、留白、分隔 | 不铺渐变、不做发光 |
| **Paper 纸** | 从当前主题混出的平纸面，1px 细线，无阴影 | 任务卷宗、表单、列表、聊天阅读面 | 不做玻璃、不做四边框卡片墙 |
| **Glass 玻璃** | 18px 模糊 + 单层浮起阴影 | Dialog、Popover、Dropdown、命令面板、浮动工具条 | **页面级表面一律禁止** |

### 2.2 材质四律（改样式前必读）

1. **页面是墨，工作是纸**：页面级面板平铺、有 1px 发丝线、无投影；不得出现整页卡片墙。
2. **玻璃只给真正浮起来的层**：只有 `.nd-float`、popover、dialog、dropdown、command 可用 `backdrop-filter`；其余位置强制 `none`。
3. **选中用线，不用填充胶囊**：当前行是 2px 品牌左线 + 主文字；不是圆角高亮块。
4. **层级靠尺寸、留白和线，不靠模糊与阴影堆积**：纸面层级由 92% / 87% / 97% 的墨纸混合与 14% / 24% 的线完成。

### 2.3 颜色

House palette 是 **Graphite 石墨**，默认 `graphite-dark`。六套家族为 Graphite 石墨、Flexoki 暖纸、Monochrome 墨白、Everforest 苔原、Kanagawa 墨浪、Camellia 茶花，统一收在 `/appearance`。石墨用冷中性灰阶拉开「页面 → 纸面 → 浮层」的亮度阶梯（页面 `#0B0D11`，卡片 `#151A22` 约 1.10:1，浮层 `#1C222D` 约 1.20:1），强调色是一枚清亮的蓝；暖纸保留原样。Monochrome 的浅色为纯白底黑字，深色为纯黑底白字。

| 角色 | Dark | Light | 用途 |
| --- | --- | --- | --- |
| Ink / background | `#0B0D11` | `#F5F7FA` | 页面底、侧栏、顶栏 |
| Paper / surface | `color-mix(background 92%, foreground 8%)` | 同式 | 任务卷宗、表单、列表 |
| Paper raised | `color-mix(background 87%, foreground 13%)` | 同式 | 浮起的纸、输入底 |
| Text | `#F2F4F8`（17.7:1） | `#0F1218`（17.5:1） | 主文字 |
| Muted | `#9BA6B5`（7.9:1） | `#55606E`（6.0:1） | 次级文字，最低 4.5:1 |
| Brand / action | `#4F8FF7`（压字 `#08101E`，6.0:1） | `#2563EB`（压白 5.2:1） | 主操作、当前、聚焦；只做填充，可读强调走 `--link` |
| Success | `#86D29B` | `#2E7D32` | 完成、通过 |
| Attention | `#F2B45C` | `#B45309` | 等待、暂停、警示 |
| Failure | `#F27878` | `#C7352F` | 失败、拒绝、破坏性操作 |

规则：

- 中性色占正常屏幕面积 ≥90%；品牌青只用于可交互、当前、聚焦，不做装饰。
- **禁止紫色、蓝紫渐变、环境径向光晕**；禁止硬编码 `#hex` / `oklch()` / `rgb()`，颜色只从语义 token 来。
- **强调色彩度上限**：OKLCH chroma ≤ 0.12（暗态彩度高亮件另计）。颜色靠色相区分，不靠饱和度堆亮度——荧光橄榄（`#8DA101`，S 99%）、霓虹粉（`#F15FB4`，S 84%）这类"太鲜艳"的值一律压到 S ≤ 45% 再进 token；改色只降 chroma、不动色相与明度，对比度由 `check-contrast.mjs` 兜底。
- 状态是 **6px 语义圆点 + 12px 文字**：圆点带颜色，文字用 `--foreground`；不铺状态底色，不做多色胶囊。
- 语义色文字必须可读：11px 与正文阈值 4.5:1，大字号 3:1；六套家族各自定义状态、语法、图表与撞色 token。
- 各套主题的 `--nd-quiet` 与 `--nd-faint` 按各自墨/纸亮度单独定标。

### 2.4 字体

| 角色 | 字体栈 | 用途 |
| --- | --- | --- |
| Heading | `"Geist Variable", "Noto Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif` | 页面标题、卷宗标题、凭证标题 |
| Sans | `"Geist Variable", "Noto Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif` | 导航、按钮、正文、表单 |
| Mono | `"Geist Mono Variable", "Noto Sans Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, "Noto Sans SC", "PingFang SC", "Microsoft YaHei UI", monospace` | 编号、时间、路径、日志、指纹 |

字号阶（`web/src/index.css`）：

| Token | 尺寸 / 行高 | 角色 |
| --- | --- | --- |
| `--text-micro` | 11 / 1.4 | 脚注、单位、极短标签 |
| `--text-caption` | 12 / 1.45 | 分组标签、脚注、代码块 |
| `--text-meta` | 13 / 1.45 | 时间、计数、路径、状态词 |
| `--text-ui` | 14 / 1.5 | 导航、按钮、表格单元 |
| `--text-body` | 15 / 1.7 | 正文、聊天、表单值 |
| `--text-subtitle` | 17 / 1.35 | 小节头、卡头 |
| `--text-display` | 22 / 1.2 | 指标大数、紧凑标题 |
| `--text-section` | 18 / 1.25 | 页面分区标题 |
| `--text-title` | 32 / 1.18 | 页面标题、任务标题 |
| `--text-hero` | 44 / 1.02 | 欢迎屏唯一大字 |

规则：

- 正文行宽 62–68ch；任务目标 62ch，聊天 68ch，表单帮助 56ch。
- 标题字距控制在 `-0.015em` 以内，避免中文挤压；正文保持 `normal`。
- 计数、大小、哈希、ID 用 `font-variant-numeric: tabular-nums`。
- **最低 11px**；`text-[10px]` 为 0，未定义 `text-micro` 为 0。
- CJK 用系统 Noto Sans SC 可变字体；不许把中文交给无语义的默认回退。

### 2.5 空间、圆角、高度

- 间距阶：4 / 8 / 12 / 16 / 24 / 32 / 48 / 64。
- 页面沟槽：宽屏 32px，829px 为 20px。
- 分节间距：32–40px，用线或足够留白分隔，不靠卡片。
- 纸面内边距：20–24px；列表行：10–14px。
- 圆角：`6px` 标记与徽章、`10px` 控件与按钮、`16px` 纸面卡片、`24px` 浮层；`999px` 只给圆点、头像、开关、圆形图标底。
- 高度：
  - L0 页面与线：无阴影。
  - L1 纸面：1px 发丝线 + 可选 1px 顶边；无大柔光。
  - L2 浮动工具条 / popover：轻模糊 + 8–16px 单层阴影。
  - L3 模态：更深模糊 + 24–60px 单层阴影。

### 2.6 状态与反馈

- 状态 = 圆点 + 词；词用前景色，圆点用语义色。**不要**把整词染成绿色/红色，也不要用状态胶囊。
- 成功/失败/审批提示 = 2px 语义左线 + 文本；文本用前景色，语义只留在线上。
- 运行中 = 圆点 loader 或 2px 进度线；不做 shimmer、流光、循环高亮。
- 链接 = 前景色 + 细下划线；悬停加深。正文链接不靠低对比品牌色。

### 2.7 动效

- 时长：120ms 颜色，180ms 小位移，240ms 浮层进入。
- 只动 `transform` 与 `opacity`；不做整页 fade-up、不做 section 级入场。
- 必须尊重 `prefers-reduced-motion: reduce`（全局 kill switch）。
- 必须尊重 `prefers-reduced-transparency: reduce`：玻璃退回不透明纸/墨，层级不丢。
- 过渡统一 `--nd-ease: cubic-bezier(0.2, 0, 0, 1)`。

### 2.8 密度

密度只切纵向节奏（导航行高、页面留白、列表间距），**不动字号与控件尺寸**。`comfortable` / `compact` 两档由 `data-density` 驱动，避免“更紧凑”顺手牺牲可读性与触控尺寸。

---

## 3. 页面解剖

### 3.1 壳与侧栏

默认入口使用 Kanna 壳层，经典 Maxma 壳层可在外观页、侧栏底部或命令面板随时切换。两套壳层共享同一后端、会话与主题 token。

- Kanna：268px 纸色侧栏，1px 右线；品牌标记 + `MAXMA` 字标。会话按时间直列，工作区导航使用轻量圆角选中态；主区对话列 760px，输入框为圆角悬浮纸面。窄屏时侧栏使用遮罩抽屉，桌面端可收为 64px 图标轨。
- 经典 Maxma：232px 不透明墨侧栏，当前页用 2px 品牌左线标记；分组标签 11–12px 中文，快捷键在 tooltip。
- 两套壳层在移动端均保留左上角导航入口、无横向滚动，所有操作项焦点可见。

### 3.2 对话：摊开的笔记本

- 欢迎态左对齐：`今天想弄清楚什么？`，一行解释，2×2 编号建议，底部纸面 composer。
- 助手回答是无边框正文，68ch；用户消息是右对齐墨块。
- 工具步骤在 2px 线后的边注，不做卡片。
- 计划/审批通知是纸片 + 顶线 + 2px 语义左线。
- 输入框是纸面 + 1px 发丝线，6px 内控件；浮起的审阅窗才用 12px 玻璃。

### 3.3 任务工作台：卷宗

- 宽屏三栏：项目索引 220 / 任务目录 300 / 卷宗余量；829px 项目索引收为顶部下拉，任务目录 220，卷宗 337。
- 任务行 56px 高：标题 13/14，状态圆点 + 12px 词，时间 12。
- 当前行 = 2px 品牌左线 + 4% 中性洗；不做圆角卡片行。
- 项目 tab 是下划线 tab，不是圆角托盘。
- 任务头 0 胶囊；任务内容 0 嵌套 `bg-card`。
- 任务详情是一份文件：编号、标题、目标、元信息、执行记录、产物、写回备份、凭证；分节用线，不用卡片。

### 3.4 交付凭证：收据

- 标题 `交付凭证` 20px display；编号 `NO. …` 12px mono；无全大写 eyebrow。
- 6 行账本：模型路由、审批、交付物、数据边界、指纹、签发时间；行间 1px 线。
- 44px M 印章，单圈 1px 墨线，`-rotate-2`；无双圈、无圆头像底。
- 底部 `本地核验通过` + 勾 + 指纹前缀，是文字不是绿胶囊。
- 窄屏摘要是一行：`交付凭证 / NO. … / 仅本地 / 查看`。
- 弹窗内不嵌套 `rounded border bg-panel` 卡片；markdown 阅读区用上下线 + 内部滚动。
- 所有字段、核验规则、导出文件名保持不变。

### 3.5 外观：材料样本册

- 左侧依次是前端壳层、明暗模式、界面/代码字号、密度与材质控件；右侧是实时对话预览。
- 六套主题家族全部以卡片平铺展示（两列三行），每张卡有主色与撞色双色块、名称、英文名和一句说明。
- 所有预览与色块使用真实 `data-theme` token，不另抄色值。

### 3.6 长尾页面

- 审批中心：账本行、状态词、筛选文字；无胶囊无卡片。
- 活动中心：按日期分组的竖排时间线；1px 线；类别是文字。
- Onboarding：单列编号步骤 + 进度线；无三卡布局。
- 工作台 pane：32px pane 头、下划线 tab、平内容。
- 扩展/插件/能力/指标：列表和表格优先；只有独立对象才用卡。
- `Sparkles` 结构性图标为 0；HelpView emoji 换成线性图标。

---

## 4. 组件契约

### 4.1 原语

| 原语 | 规则 |
| --- | --- |
| `Button` | 6px；默认 `backdrop-filter:none`；主按钮实心品牌色 + 自色 1px 边，无四层高光；hover 混 14% foreground，active 压暗 |
| `Input` / `Textarea` / `Select` | 6px；上下 1px 发丝线纸面；focus 2px 品牌线，不做灰色 glow |
| `Badge` | 4px；只在确有分类/版本身份时使用；不做状态胶囊 |
| `Panel` / `Card` | 4px；平纸面、1px 线、无阴影；页面级不复用玻璃 |
| `.nd-page` / `.nd-well` | 4px；纸面/凹面；整页只用一处主纸面 |
| `.nd-row` | 无圆角；下 1px 线；选中 2px 品牌左线 |
| `.nd-button` | 6px；与 Button 同材质 |
| `.nd-float` / `.glass-panel.nd-float` | 12px；唯一允许 `blur(18px) saturate(115%)` 的页面元素 |
| `.nd-count` | 4px 数字章；计数用，不是状态胶囊 |

### 4.2 结构类

`.nd-eyebrow`、`.nd-meta`、`.nd-title`、`.nd-title-sm`、`.nd-section-title`、`.nd-prose`、`.nd-status`、`.nd-index`、`.nd-case`、`.nd-page`、`.nd-well`、`.nd-row`、`.nd-section`、`.nd-section-head`、`.nd-button`、`.nd-button-primary`、`.nd-link`、`.nd-count`。

其中 `.nd-eyebrow` / `.nd-meta` / `.nd-index` / `.nd-count` 的颜色为 `--nd-quiet`，按主题定标保证 11px ≥4.5:1；不要改回 `--nd-faint`。

### 4.3 交互与可访问性

- 键盘路径、ARIA 角色/标签、test hook 全部保持；视觉改造不得重命名业务按钮。
- 焦点可见：2px 品牌线或同色 outline，对比 ≥3:1。
- 200% 缩放不裁主操作、不重叠元信息。
- 触控目标不小于 32px（紧凑场景），主操作不小于 36px。
- 任何自绘边框/底色容器必须有内边距（`web/scripts/check-spacing.mjs`）。
- 长内容 `min-w-0` + `break-words`；路径/哈希可截断但必须有全文 `title`。

---

## 5. 反参照与 AI Tell 纪律

### 5.1 不做什么

- 不做「hero + 三张功能卡」的 SaaS 模板。
- 不做整页玻璃、发光边、彩色柔光、紫蓝渐变。
- 不做全大写宽字距的小标题、10px 微字、四格 KPI 假仪表盘。
- 不做 sparkle 当魔法、emoji 当结构图标、渐变文字、循环 shimmer。
- 不做「所有卡 24px 内边距 + 同一圆角」的自动生成节奏。
- 不把状态做成多色胶囊；不把按钮做成玻璃药丸。

### 5.2 验收方式

- 外部 `ai-design-tells` 在真实页面上跑，深/浅两态分别计分；不以静态稿代替。
- 分数只是下限：不得为了分数加第三种圆角、假 KPI、假悬浮层。修的是设计，不是检测器。

### 5.3 可执行守卫

| 守卫 | 命令 |
| --- | --- |
| 硬编码颜色 | `node web/scripts/check-hardcoded-colors.mjs` |
| 间距/贴边 | `node web/scripts/check-spacing.mjs` |
| 字号/动效/阴影 | `node web/scripts/check-type-scale.mjs` |
| 类型 | `bun run typecheck` |
| 测试 | `bun test` |
| 构建 | `bun run build` |

---

## 6. 提示词层（人设与品牌）

**铁律：永不替换引擎原生 prompt**，只通过官方 `appendSystemPrompt` 追加。
实现在 `bun-sidecar/src/kernel/persona-prompt.ts` 的 `loadPersonaSystemPrompt()`，
由 `kernel/bridge-pi.ts` 在 `create_session` 时追加到引擎原生 system prompt 之后。

| 块 | 来源 | 说明 |
|----|------|------|
| 人设 SOUL | 活动人设的 `config/personas/SOUL.md`（数据目录优先，回落随包模板） | 人格与语气主体，支持 `{{USER_NAME}}` 占位 |
| 用户档案 | `config/personas/USER.md` | 渲染为「## 用户档案」小节 |
| 显示名 | `config/onboarding.json` 的 `preferences.displayName` | 替换 `{{USER_NAME}}`；缺失或非法时回落「用户」 |
| 表情贴纸指令 | `persona-prompt.ts` 的 `STICKER_INSTRUCTIONS`（硬编码） | `[表情包:分类]` 格式与 12 个可用分类 |

> skills **不在提示词层注入**：由引擎从 `.maxma/skills/`（随包）与工作区/用户目录
> `.agents/skills/` 自动发现，见 `kernel/skills.ts` `maxmaSkillPaths()`。

---

## 修订记录

| 版本 | 日期 | 变更 |
|------|------|------|
| v1.0 | 2026-10-28 | 初版（宣纸 + 朱砂），34-Token 契约 |
| v1.1 | 2026-11-07 | 新增 §9 页面级规范：共享类契约、token 化圆角/阴影/断点、动效密度开关 |
| v2.0 | 2026-11-11 | 重写为 React 19 + Tailwind 4 + shadcn(base-nova) + Solid Glass；视觉身份为烟熏玻璃；6 主题收敛 light/dark；Geist |
| v3.0 | 2026-11-23 | Night Desk：Ink/Paper/Glass 三层，玻璃只给浮层；Newsreader/Noto Serif SC + Geist/Noto Sans SC + Geist Mono；4/6/12 圆角；状态点+词；五套主题改为阅读皮肤；27 Tell 全绿；对比度 0 失败 |
| v3.1 | 2026-11-23 | P4 收口：106 张矩阵 0 溢出；10/10 Tell 0.0；84/84 键盘；720×450 @2× 无裁切；reduced motion 0 动画、reduced transparency 无 blur；页面级 blur 9→0，cold -8.2%；便携包 244.1MB 冒烟 PASS |
| v3.2 | 2026-12-26 | 新增 Graphite 石墨家族并设为默认（2.8.28）：冷中性灰阶拉开页面/纸面/浮层层次，强调色改清亮蓝，发丝线 13%→15%、卡片边框不再二次衰减，解决「一整块发糊的黑」与暖棕旧气；生成式 UI 组件卡面化；其余五套家族不变 |
