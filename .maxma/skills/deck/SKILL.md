---
name: deck
description: 在工作台「演示」面板里制作演示文稿：逐页生成、结构化修改、导入导出 PPTX。
---

# 工作台演示文稿

用户要做 PPT、汇报材料、路演或复盘演示时，交付物是右侧「演示」面板里的可编辑文档，
不是聊天里的大纲，也不是工作区里的 .pptx 文件。先读本技能，再动手。

## 工作流（默认引导模式）

新建的演示文稿自带工作流状态 `runbook`，`deck_read` / `deck_apply` 返回当前阶段与 `blockers`。
按「对齐 → 研究 → 大纲 → 制作 → 视觉审阅 → 导出」推进，不要跳步：

1. **brief**：读用户给的资料；缺关键信息时用 `ask_user` 问 1–3 个选择题（受众、使用场景、页数、风格），
   再用 `deck_apply` 的 `set_brief` 记录 audience / goal / pageCount / style / constraints / assumptions。
2. **research**：先读用户给的原始资料（Word/Excel/PDF 用 `read_office_file` / `doc_search` / `doc_read`）。
   再用 `web_fetch` 与联网检索查同主题的事实数据、优秀案例结构与视觉参考；
   桌面端有内置浏览器时，先 `tool_search` 搜 `browser` 加载浏览器工具，用 `browser_navigate` 打开同类
   优秀演示/版式参考页，`browser_read action=screenshot savePath="deck-assets/ref-1.png"` 把参考版式存进工作区，
   并用 `add_research` 记录（kind=case/visual + source）。参考的是结构与视觉语言，不要照搬整份版权模板。
   需要现成图片/图标时用 `deck_assets`；也可以先在画布做流程图/示意图，`canvas_export` 得到 PNG 的 `path`
   再作为 `imagePath` 放进演示。把发现写进 `add_research`（kind=fact|case|visual|lesson，带 source）；
   不要只凭模型记忆写完全部内容。确实不需要外部研究时，显式 `skip_stage` 并说明原因。
3. **plan**：用 `set_outline` 写逐页大纲（items：layout、title、point），再调用 `approve_outline`——
   它会弹出确认卡请用户确认大纲；未记录 research 时会被拒绝。用户选择调整时改 set_outline 再重新确认。
4. **build**：大纲未批准前，`add_slide` / `add_template_page` / `add_image` / `add_icon` 等制作操作会被拒绝。
   批准后逐页 `add_slide`，每次一页。
5. **review**：`deck_read({ visual: true, slides: [...] })` 看渲染图并修复。
   每次修改后都必须重新渲染；**导出要求最后一次修改之后渲染过**，否则 `deck_export` 会被拦。
6. **export**：`deck_export` 通过预检与工作流检查后导出。

快速小任务可用 `set_mode` mode=fast，或用 `skip_stage` 显式跳过阶段（写明原因）；不要默默省略步骤。

## 经验复用

`deck_create` / `deck_read` 若返回 `experienceMemories`，先参考其中的过往经验（与本次要求冲突时以本次为准）。
开始前用 `search_memories` 查用户过往演示的偏好与反馈；用户提出风格、结构或文案方面的纠正时，
先用 `deck_apply` 的 `add_lesson` 记入当前文档 runbook，并提醒用户可在任务与决策中心确认存入长期记忆；
需要立即生效的偏好再用 `remember_memory` 记一条（简短、具体、可执行）。

## 工具与顺序

演示工具按需加载：先调用 `tool_search`（查询 `deck`）把这一组加载出来；需要向用户提问时再 `tool_search` 查询 `ask_user 提问` 加载提问工具。同一会话加载一次后持续可用。

1. `deck_create(title?, subtitle?, themeId?, aspect?, templateId?)` 建文档，面板会自动打开。
   - `themeId`：`midnight`（深空青）/ `paper`（暖纸）/ `forest`（苔原）/ `clay`（陶土）/ `ink`（墨白）
   - `aspect`：`16:9`（默认）或 `4:3`
   - `templateId`：内置模板包 ID，见下方「用模板起步」
2. `deck_apply({ operations: [ { op: "add_slide", ... } ] })` 逐页添加。
   **一次只加一页**：用户能实时看到页面出现，中途可以喊停、改方向或直接编辑。
3. 要改已有内容：先 `deck_read` 拿 `slideId` 与 `elementId`，再 `deck_apply` 修改。
4. 全部完成后 `deck_export` 导出原生可编辑 .pptx。
5. 用户已有 PPT 要改：`deck_import({ filePath })` 导入为可编辑文档。

## 视觉审阅（生成后必做）

排版不是算对坐标就算完成。导出前用 `deck_read({ visual: true, slides: [1,2,3] })` 把页面渲染成图，
逐页看：文字有没有溢出/截断、元素有没有遮挡、留白是否失衡、图片主体有没有被裁掉、标题层级是否一眼能读。
每次最多返回 4 页，按 1–4、5–8 分批看完；发现问题用 `deck_apply` 改，改完重新渲染复查。
`designReview` 只是几何与文案体检，不能代替看图。

## 图标与图片素材

- 图标：`deck_assets({ kind: "icon", query: "增长" })` 用中文或英文关键词搜内置 lucide 图标，返回 `name`；
  再用 `deck_apply` 的 `add_icon`（`slideId`、`icon`、`x`、`y`、`size`、`color`）插入。图标只做视觉锚点，不要每页堆。
- 图片：`deck_assets({ kind: "image", query: "team meeting" })` 搜 Wikimedia Commons 开放图片，
  自动下载到工作区 `deck-assets/`，返回 `imagePath`、标题、作者与许可；把 `imagePath` 传给
  `add_slide` 的 `image`、`set_image` 或 `add_image`。使用候选人像/作品时保留作者与许可信息（放备注或图注）。

## 先定大纲

超过 5 页的演示，不要直接开始堆页面。先用一条消息给用户逐页大纲：每页一行，
写清「页型（封面/目录/章节/论点/数据/流程/收尾）+ 一句话结论」，例如：

```
1 封面：Q3 经营复盘
2 目录：收入、渠道、交付三块
3 论点：复购贡献增长 12%，是收入的主要来源
4 数据：渠道成本下降 4%，但新客转化持平
5 流程：下一步按「试点—复盘—推广」三步走
6 收尾：Q4 目标与负责人
```

用户确认或改完方向后再逐页 `deck_apply`。这比生成完再返工便宜，也避免整份结构跑偏。

## 用模板起步

正式材料（对外汇报、方案评审、客户提案、路演）先 `deck_templates` 看可用模板，
挑一套把 `id` 传给 `deck_create` 的 `templateId`，得到的是**整份排好版式的文档**，
之后照常用 `deck_apply` 逐页填内容。

只做一页、或给已有演示插入一页版式时，不要从空白 `title-bullets` 硬凑：先 `deck_templates`
选模板包与页索引（`pages[].index`，从 0 起），再用 `deck_apply` 的 `add_template_page`
（传 `templateId`、`pageIndex`、`title`、`subtitle`、`bullets`、`notes` 等）插入，模板槽位会自动装填。
`deck_templates` 的每套包都带封面、标题与正文、双栏/三卡、指标、图表与表格等版式；
正式/对外单页优先选模板页（封面、三卡、指标看板、图文分栏等），日常简单要点可直接用
卡式 `title-bullets`。

| 模板 | 比例 | 页数 | 适合 |
| --- | --- | --- | --- |
| `report_core` | 16:9 | 13 | 周报、复盘、评审；自带页眉页脚与页码 |
| `presentation_core` | 16:9 | 20 | 通用提案与宣讲；含封面、目录、对比、KPI、流程、图表、表格 |
| `presentation_core_43` | 4:3 | 16 | 投影仪、课堂、学术汇报 |

要点：

- 模板页的元素是普通可编辑元素，改文字/颜色/位置与手绘页完全一样。
- 模板颜色是语义 token，`set_theme` 换主题时整份自动跟着换，不必逐元素改色。
- 传了 `templateId` 时 `aspect` 与 `themeId` 缺省跟随模板；显式传值可覆盖。
- 模板铺开的页数是「骨架」，不是最终篇幅：多余的页用 `remove_slide` 删，
  不够就 `add_slide` 补，**不要为了凑页数硬填内容**。
- 用户自己导入的 PPTX 想复用版式，可在演示面板「模板」里「导入自己的 PPTX 为模板」。

## 版式与字段

`add_slide` 的 `layout`：

| layout | 用途 | 常用字段 |
| --- | --- | --- |
| `cover` | 封面 | title、subtitle |
| `section` | 章节过渡 | title、subtitle |
| `agenda` | 目录（大号序号 + 条目） | title、bullets[]（3–7 条） |
| `title-bullets` | 卡片式要点（带序号徽标，超过 4 条自动双列） | title、subtitle、bullets[] |
| `two-column` | 双卡片对照 | title、subtitle、bullets[]（自动左右分栏） |
| `steps` | 横向流程（圆点序号 + 连接线） | title、bullets[]（2–5 步） |
| `stats` | 关键数字卡片（最多 4 张；`kpi`/`metrics` 同义） | title、subtitle、stats: [{ value, label }] |
| `quote` | 引用页 | quote、attribution |
| `table` | 数据表 | title、table: { rows: [[...]], headerRow } |
| `chart` | 图表 | title、chart: { chartType: bar/line/pie, labels[], series: [{ name, values }] } |
| `closing` | 结尾 | title、subtitle |
| `blank` | 空白页 | 自行摆元素 |

每页还可以带 `notes`（演讲者备注，用户看得到）。

## deck_apply 操作速查

一次调用传 `operations` 数组，按顺序原子执行，只留一条撤销记录。

- `add_slide(layout,title,subtitle,bullets,notes,table,chart,quote,attribution,image,stats,afterSlideId,index)`
- `add_template_page(templateId,pageIndex,title?,subtitle?,bullets?,notes?,afterSlideId?,index?)`：按模板包的单页版式插入一页并填充文本槽位
- `update_slide(slideId, title?,subtitle?,bullets?,notes?,background?,layout?,image?)`
- `set_image(slideId, image={imagePath,alt?,caption?,fit?}, layout?, elementId?)`：给纯文字页插图会自动套图文版式并保留标题与要点；`image:null` 清除图片
- `remove_slide(slideId)`、`move_slide(slideId,toIndex)`、`duplicate_slide(slideId)`、`select_slide(slideId)`
- `set_theme(themeId=midnight|paper|forest|clay|ink)`、`set_title(title,subtitle?)`
- `add_element(slideId, element={type,x,y,width,height,...})`、`update_element(slideId,elementId,patch)`、`remove_element(slideId,elementId)`
- `add_icon(slideId, icon, x, y, size?, color?)`：插入内置 lucide 图标（先用 `deck_assets kind=icon` 搜 name）
- `add_image(slideId, imagePath, x,y,width,height,alt,fit)`、`add_table(slideId, rows, x,y,width,height,headerRow)`
- 工作流：`set_brief(...)`、`add_research(findings[])`、`set_outline(items[])`、`approve_outline`、`skip_stage(stages[],reason)`、`set_mode(mode)`、`add_lesson(lesson)`

图片用工作区内的文件路径；`fit=cover|contain`。文字改长时字号会自动收进文本框，不必手动改 `fontSize`。
元素字段与 `add_element` 相同：`text`/`shape`/`image`/`table`/`chart`；颜色一律 `#RRGGBB`。
导出前工作台会自动预检：文字溢出自动收字号，出界/重叠/对比度不足/图表标签截断会提示或拦下。

## 文案纪律

- 标题不超过 14 字且结尾不带标点；每页不超过 3 条要点，每条不超过 22 字；一页只讲一个论点。
- **标题写结论，不写栏目名**：不要「三季度经营分析」，要「复购贡献增长 12%」。标题里应有数字、判断或动作；
  以「分析/概述/情况/方案/总结」收尾的标题会被 designReview 标成 `COPY_TOPIC_TITLE`。
- 不用「赋能/闭环/抓手/全面提升」这类套话，不用破折号排比；数字后面要跟来源。
- 不用 AI 模板腔：「在当今…时代」「随着…的发展」「综上所述」「值得注意的是」「不是…而是…」「让我们…」。
- 超出预算会随结果返回「文案提醒」，按提醒改完再继续。

## 审美与去 AI 味

目标是像设计师做的稿，不是把文字放进默认版式。每次生成或修改后，用 `deck_read` /
`deck_apply` 结果里的 `designReview` 自查：`high`（阻断）必须修，`medium` 尽量修，
`tip` 按内容判断。导出前预检有阻断会失败并返回原因，修完再重试。

- 先定风格再铺内容：正式/对外材料先用 `deck_templates` 选模板页或 `templateId`；
  内部快稿才用默认版式，并混用 `stats`、`chart`、`table`、图文版式，别整份都是文字卡片。
- 每 2–3 页换一次版式：不要连续 3 页同一 `layout`。封面 + 章节页 + 内容页 + 关键数字/图表 + 结尾，
  节奏有张有弛。
- 一页一个视觉锚点：大数字用 `stats`（例如「128% / 同比增速」），趋势用 `chart`，
  明细用 `table`，有实拍/截图用 `image-right` / `image-left` / `image-cover`，别把图片当装饰硬塞，
  也别只有文字卡片。
- 结构要成篇：正式材料用 `agenda` 先给路线图；长演示每 6–8 页用 `section` 分章；
  流程/阶段/落地路径用 `steps`，不要用要点列表冒充流程；最后一页用 `closing` 收住。
- 一页只讲一个结论：标题是结论，副标题给范围或口径，正文最多 3 条、每条 ≤22 字；细节放进 `notes`。
- 数据说话：能量化的都写具体数字并注明来源；没有可靠数字就不编造。
- 删掉套话、对仗、感叹号堆叠、emoji 装饰与空泛形容；句子短、动词实、读起来像人写的。
- 内容不必填满：留白是版式的一部分，但内容也不要全挤在顶部（designReview 会提示）。
- 文本框已预留 3% 宽度余量，防止 PowerPoint 字体替换后多折一行；不要为了塞字把字号压到 14px 以下。

## 坐标与元素

画布逻辑尺寸：`16:9` 是 1280×720，`4:3` 是 1280×960，左上角为 0,0。
默认版式已经排好元素，**不要为了加内容重算坐标**；只有 `blank` 页或要精确覆盖时才手写坐标。

`add_element` 的 `element.type`：

- `text`：`text`、`fontSize`、`fontWeight`(400/500/600/700)、`fontFamily`(sans/serif/mono)、`color`、`align`(left/center/right)、`valign`(top/middle/bottom)、`lineHeight`、`fill`
- `shape`：`shape`(rect/roundRect/ellipse/line)、`fill`、`stroke`、`strokeWidth`
- `image`：`imagePath`（本地绝对路径，会自动转成内嵌图）或 `src`(data URL)、`alt`、`fit`(cover/contain)
- `table`：`rows`、`fontSize`、`headerFill`、`headerRow`
- `chart`：`chartType`、`labels`、`series`、`showLegend`

颜色一律 `#RRGGBB`。

## 逐页生成的分工

- 一页一次 `deck_apply`：标题先定、正文后补都可以，用户看得见进度。
- 不要把所有页塞进一次调用：那样面板只在最后一次性刷新，用户全程看不到东西。
- 页数按用户要求；没说就 6–10 页，封面 + 章节 + 3–6 页正文 + 结尾。

## 冲突与边界

- 编辑已有页面/元素时传上次返回的 `revision` 作 `baseRevision`；版本不一致会报错，
  说明用户在这期间改过东西——重新 `deck_read` 后再改，**不要盲目重试**。
- 单页最多 80 个元素、整份最多 80 页；超出会被拒绝。
- 用户正在手动改的元素不要覆盖：改之前先 `deck_read` 看当前内容。
- 图片单张上限 5 MB，只接受 png/jpg/jpeg/webp/gif。

## 不要做的事

- 不要只输出 Markdown 大纲就结束。
- 不要用 `write_office_file` 生成固定模板 PPT 代替演示面板。
- 不要把幻灯片做成图片或截图：元素必须保持可编辑。
- 不要在聊天里贴整份 PPTX 的 XML。
- 不要在没看 `deck_templates` 的情况下自己编造 `templateId`。
