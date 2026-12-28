---
name: deck
description: 在工作台「演示」面板里制作演示文稿：逐页生成、结构化修改、导入导出 PPTX。
---

# 工作台演示文稿

用户要做 PPT、汇报材料、路演或复盘演示时，交付物是右侧「演示」面板里的可编辑文档，
不是聊天里的大纲，也不是工作区里的 .pptx 文件。先读本技能，再动手。

## 工作流（默认引导模式）

从零生成一份演示时，先使用会话材料，有事实或视觉证据缺口再按权限检索。用 `tool_search` 加载 `deck_compose` 和 `deck_compose_finish`，先提交受众、目的和逐页结论，收到检查后在本回合保存。需要返修时用 `replacements` 指定页码和新内容。工作台负责版式、色彩和图表选型。没有可核对数据时用文字或流程页。保存遵循会话的写入权限。

学校、机构或产品宣传成稿用 `deck_compose profile=promotion`。在 `coverage` 确定至少两个不同的传播主题，各主题用正文页的 `design.topic` 和可见文案承担。大学宣传兼顾办学辨识度与校园或参访，办学特色页至少给出一条学校来源可核验的具体学科、人才培养或科研事实。封面用 `poster`，真实现场用 `editorial`，三个并列阶段或平行要点用 `milestones`（每条要点为「短标题｜说明」），收尾用 `statement` 并给出行动。先查已有材料，缺图再用 `deck_assets` 找清晰、相关、可署名的真实图片。照片页的 `design.subject` 须逐字出现在该页文案和图片材料标题或摘要里。每张照片只用一次，缺少相关图片时用有证据的文字或步骤。图片署名放图注。封面第一条要点是副标题。用 `deck_compose_finish` 修复阻断，保存后用 `deck_export` 交付原生文件。

大学封面按校名加校门、广场、图书馆或校园全景检索，采用材料标题或摘要明确标出景物的照片。办学正文将一个具体学科、培养项目或科研机构名称原样写进标题或要点，并为该页提供含该文字的 `evidence.excerpt` 正文摘录或对应的 `evidence.source`。

需要从幻灯片打开原文时，先用 `material_evidence` 读取并保存本地证据。把保存返回的结论 `id` 和对应的 `referenceIds` 放进 `deck_compose` 的 `source: {claimId, referenceId}`。逐页结论在 `evidence` 声明实际用到的出处。可核验的单系列图表在 `points` 为每个数据点声明一个 XLSX 单元格出处，行标识对应标签，列标题含指标和单位（例如「已确认订单（单）」）。

要回答「距门槛还有多远」，在对比页的 `gap` 指明实际值标签、门槛与对应出处，差值由工作台计算。要用几条证据支撑一个决策，用 `conclusion-evidence` 和一个明确的结论标题，在 `evidence` 绑定该页采用的出处。

下文的分步工作流用于用 `deck_create` 和 `deck_apply` 手动搭建或维护的演示。批量生成沿用上一段的两步工具，已有演示的选区修改使用 `deck_apply`。分步文稿自带工作流状态 `runbook`，`deck_read` / `deck_apply` 返回当前阶段与 `blockers`。
按「对齐 → 研究 → 大纲 → 制作 → 视觉审阅 → 导出」推进，不要跳步。统一工作协议（完整规则与 `failureKind` 表见技能 `maxma-runtime`）：读目标与产物状态 → 查会话材料/对象 → 判断资料 → 缺口才研究并记 `researchId`/`materialIds` → `capability_get` 查能力可用性与文档 → 最小计划 → 修改 → 核对 revision 与成功回执 → 审阅 → 只在成功回执后报告完成。失败先看返回 JSON 的 `failureKind`，`needs_confirmation` 不要盲重试，浏览器显示 `requires_desktop` 时不要调用。

1. **brief**：读用户给的资料；缺关键信息时用 `ask_user` 问 1–3 个选择题（受众、使用场景、页数、风格），
   再用 `deck_apply` 的 `set_brief` 记录 audience / goal / pageCount / style / constraints / assumptions。
2. **research**（默认要做）：先调用 `material_research({ task, needs, include_images? })` 检查当前会话材料；用 `material_get` 读取命中的文字材料，图片材料直接用返回的 `materialId`。文字已齐、只补公网图片时传 `needs: []`、`include_images: true` 和 `image_query`（英文关键词），不要把图片描述写进 `needs`；只有资料缺口时，`material_research` 才联网检索，并把可复用摘录、图片、标题和来源 URL 自动存入本会话材料库。研究结果会自动写入演示 runbook，`deck_read` 的 `runbook.researchMaterialIds` 会列出可复用材料。
   再读用户给的原始资料（Word/Excel/PDF 用 `read_office_file` / `doc_search` / `doc_read`），必要时用 `web_fetch` 补充已知来源；
   桌面端有内置浏览器时，先 `tool_search` 搜 `browser` 加载浏览器工具，用 `browser_navigate` 打开同类
   优秀演示/版式参考页，`browser_read action=screenshot savePath="deck-assets/ref-1.png"` 把参考版式存进工作区，
   并用 `add_research` 记录（kind=case/visual + source）。参考的是结构与视觉语言，不要照搬整份版权模板。
   需要公网图片时优先用 `material_research`（`include_images: true`）入材料库并拿 `materialId`；只有需要工作区图片文件时才用 `deck_assets`。图标用 `deck_assets`；也可以先在画布做流程图/示意图，`canvas_export` 得到 PNG 的 `path`
   再作为 `imagePath` 放进演示。把发现写进 `add_research`（kind=fact|case|visual|lesson，带 source）；
   不要只凭模型记忆写完全部内容。
   没有研究记录时 `set_outline` 会被拒绝；`source` 必须是本会话抓过的 URL、工作区文件，或写明“用户提供”
   （系统拿来源账本核对，编的链接过不了）。确实不做外部研究时用 `skip_stage stages=["research"]`——
   那会弹确认卡请用户决定，用户不点就先把研究做完。
3. **plan**：用 `set_outline` 写逐页大纲（items：layout、title、point），再调用 `approve_outline`——
   它会弹出确认卡请用户确认大纲；未记录 research 时会被拒绝。用户选择调整时改 set_outline 再重新确认。
4. **build**：大纲未批准前，`add_slide` / `add_template_page` / `add_image` / `add_icon` 等制作操作会被拒绝。研究返回的图片必须在 `image`、`add_image` 或 `set_image` 中直接传 `materialId`；不要重新联网下载同一图片或改用工作区临时路径。
   批准后逐页 `add_slide`，每次一页。
5. **review**：`deck_read({ visual: true, slides: [...] })` 看渲染图并修复。
   每次修改后都必须重新渲染；**导出要求最后一次修改之后渲染过**，否则 `deck_export` 会被拦。
6. **export**：`deck_export` 通过预检与工作流检查后导出。

跳过阶段与切快速模式都要用户点确认：`skip_stage`（research/plan/review）与 `set_mode` mode=fast
会弹确认卡，用户不点就按引导模式继续。被拒绝时不要重试同一句，回到该阶段把它做完。

## 经验复用

`deck_create` 会自动带入工作流经验、版式偏好和内容口径；`deck_read({visual:true})` 在视觉复查前会再带入一次版式相关先验。
若返回 `experienceMemories`，先参考其中的过往经验（与本次要求冲突时以本次为准），不必重复调用 `search_memories`。
用户提出风格、结构或文案方面的纠正时，先用 `deck_apply` 的 `add_lesson` 记入当前文档 runbook，
再在任务与决策中心点击“确认存入”；需要立即生效的偏好再用 `remember_memory` 记一条（分类可用“版式偏好”或“内容口径”）。

## 工具与顺序

演示工具按需加载：先调用 `tool_search`（查询 `deck`）把这一组加载出来；需要向用户提问时再 `tool_search` 查询 `ask_user 提问` 加载提问工具。同一会话加载一次后持续可用。

1. `deck_create(title?, subtitle?, themeId?, aspect?, templateId?)` 建文档，面板会自动打开。
   - `themeId`：`midnight`（深空青）/ `paper`（暖纸）/ `forest`（苔原）/ `clay`（陶土）/ `ink`（墨白）
   - `aspect`：`16:9`（默认）或 `4:3`
   - `templateId`：内置模板包 ID，见下方「版式模板（排版工具，不是内容来源）」
2. `deck_apply({ operations: [ { op: "add_slide", ... }, ... ] })` 加页面。
   **一次调用带 3–5 页**：面板会把这一批逐页亮出来（每页单独一次渲染），用户照样看得见进度，
   但模型只需一次往返。不要一次塞十几页——那会让中途改方向变得困难；也不要每页一次调用——
   那是在为已经能分批显示的东西反复付往返。
3. 要改已有内容：先 `deck_read` 拿 `slideId` 与 `elementId`，再 `deck_apply` 修改。
   `deck_read` 默认只给每页索引；要元素明细用 `detail: "ids"`（id 与文字）或 `"full"`（含坐标尺寸），
   并用 `slides` 只读要动的那几页——一次读全份是最贵的读法。
4. 全部完成后 `deck_export` 导出原生可编辑 .pptx。
5. 用户已有 PPT 要改：`deck_import({ filePath })` 导入为可编辑文档。

## 视觉审阅（生成后必做）

排版不是算对坐标就算完成。导出前用 `deck_read({ visual: true, slides: [1,2] })` 把页面渲染成图，
逐页看：文字有没有溢出/截断、元素有没有遮挡、留白是否失衡、图片主体有没有被裁掉、标题层级是否一眼能读。
每次最多返回 2 页（图片按 token 计价，页数越多越贵）：按 1–2、3–4 分批看完；
发现问题用 `deck_apply` 改，改完重新渲染复查。
`designReview` 只是几何与文案体检，不能代替看图。

## 交付判据（导出前会按它拦）

最后一道闸门是「数据有出处」：页面上带单位或量级的数据（`12%`、`4.2 亿`、`128` 这类），
必须能在 `add_research` 的 `finding` 里找到同一个数字。对不上时：

- `designReview` 报 `NUMBER_NEEDS_SOURCE`（`high`）并列出缺出处的数字；
- 事实页来源覆盖率低于一半报 `RESEARCH_LINK`（`high`）；
- 这两条 `high` 会让 `deck_export` 失败，理由写在返回里。

改法只有两条：**把对应数字的出处补进 `add_research`**（`finding` 里要写出同一个数字与结论），
或**删掉这个数字**。不要把它改成模糊说法（"大幅增长"）蒙过去——那是把编造留在交付物里。
`designReview.coverage` 给出 `factualPages` / `sourcedPages` / `researchCount` / `unsourcedNumbers`，
导出自查前先看一眼它。没有研究记录的稿子（用户确认跳过研究的快稿、快速模式）这两条只提醒不拦。

## 图标与图片素材

- 图标：`deck_assets({ kind: "icon", query: "增长" })` 用中文或英文关键词搜内置 lucide 图标，返回 `name`；
  再用 `deck_apply` 的 `add_icon`（`slideId`、`icon`、`x`、`y`、`size`、`color`）插入。图标只做视觉锚点，不要每页堆。
- 图片：`deck_assets({ kind: "image", query: "team meeting" })` 搜 Wikimedia Commons 开放图片，
  自动下载到工作区 `deck-assets/`，返回 `imagePath`、标题、作者与许可；把 `imagePath` 传给
  `add_slide` 的 `image`、`set_image` 或 `add_image`。使用候选人像/作品时保留作者与许可信息（放备注或图注）。
- 要跨面板复用或同一张图要用多次时，用 `material_add({ path | text, title, summary, source })` 存进本会话材料库，
  之后传 `materialId`（`image` 种子、`add_image`、`set_image` 都接受），不必反复解析路径；
  `material_list` 看清单、`material_get` 读文字材料正文（图片不回 base64）。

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

## 版式模板（排版工具，不是内容来源）

模板解决的是「版式怎么排」，不是「说什么」。先由研究结果决定观点与页型，再决定版式：
用户点名要成套风格，或版式本身有约定（周报页眉页脚、客户提案的封面与目录）时，
才把 `deck_templates` 的 `id` 传给 `deck_create` 的 `templateId`，得到一份排好版式的骨架文档，
之后照常用 `deck_apply` 逐页填内容。**不要因为「省事」或「比较快」就默认套模板**——
套模板填出来的稿子读起来就是填空，那正是要去掉的结果。

只做一页、或给已有演示插入一页版式时，不要从空白 `title-bullets` 硬凑：先 `deck_templates`
选模板包与页索引（`pages[].index`，从 0 起），再用 `deck_apply` 的 `add_template_page`
（传 `templateId`、`pageIndex`、`title`、`subtitle`、`bullets`、`notes` 等）插入，模板槽位会自动装填。
`deck_templates` 的每套包都带封面、标题与正文、双栏/三卡、指标、图表与表格等版式。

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

- 先定观点再定版式：观点来自研究结果；版式先按页型自己排（封面/论点/数据/流程/收尾），
  版式本身有约定或被用户点名时才用模板页或 `templateId`。混用 `stats`、`chart`、`table`、
  图文版式，别整份都是文字卡片。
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

## 分批的粒度

- 一次 `deck_apply` 带 3–5 页（面板逐页亮出来，用户看得见进度，模型只付一次往返）。
- 别把所有页塞进一次调用：中途用户想改方向时，前面的页已经错了。
- 标题先定、正文后补也可以——用户看得见进度，随时能喊停。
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
