---
name: deck
description: 在工作台「演示」面板里制作演示文稿：逐页生成、结构化修改、导入导出 PPTX。
---

# 工作台演示文稿

用户要做 PPT、汇报材料、路演或复盘演示时，交付物是右侧「演示」面板里的可编辑文档，
不是聊天里的大纲，也不是工作区里的 .pptx 文件。先读本技能，再动手。

## 工具与顺序

演示工具按需加载：先调用 `tool_search`（查询 `deck`）把这一组加载出来，同一会话加载一次后持续可用。

1. `deck_create(title?, subtitle?, themeId?, aspect?, templateId?)` 建文档，面板会自动打开。
   - `themeId`：`midnight`（深空青）/ `paper`（暖纸）/ `forest`（苔原）/ `clay`（陶土）/ `ink`（墨白）
   - `aspect`：`16:9`（默认）或 `4:3`
   - `templateId`：内置模板包 ID，见下方「用模板起步」
2. `deck_apply({ operations: [ { op: "add_slide", ... } ] })` 逐页添加。
   **一次只加一页**：用户能实时看到页面出现，中途可以喊停、改方向或直接编辑。
3. 要改已有内容：先 `deck_read` 拿 `slideId` 与 `elementId`，再 `deck_apply` 修改。
4. 全部完成后 `deck_export` 导出原生可编辑 .pptx。
5. 用户已有 PPT 要改：`deck_import({ filePath })` 导入为可编辑文档。

## 用模板起步

正式材料（对外汇报、方案评审、客户提案、路演）先 `deck_templates` 看可用模板，
挑一套把 `id` 传给 `deck_create` 的 `templateId`，得到的是**整份排好版式的文档**，
之后照常用 `deck_apply` 逐页填内容。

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
| `title-bullets` | 要点页 | title、bullets[] |
| `two-column` | 两栏对比 | title、bullets[]（自动左右分栏） |
| `quote` | 引用页 | quote、attribution |
| `table` | 数据表 | title、table: { rows: [[...]], headerRow } |
| `chart` | 图表 | title、chart: { chartType: bar/line/pie, labels[], series: [{ name, values }] } |
| `closing` | 结尾 | title、subtitle |
| `blank` | 空白页 | 自行摆元素 |

每页还可以带 `notes`（演讲者备注，用户看得到）。

## deck_apply 操作速查

一次调用传 `operations` 数组，按顺序原子执行，只留一条撤销记录。

- `add_slide(layout,title,subtitle,bullets,notes,table,chart,quote,attribution,image,afterSlideId,index)`
- `update_slide(slideId, title?,subtitle?,bullets?,notes?,background?,layout?,image?)`
- `set_image(slideId, image={imagePath,alt?,caption?,fit?}, layout?, elementId?)`：给纯文字页插图会自动套图文版式并保留标题与要点；`image:null` 清除图片
- `remove_slide(slideId)`、`move_slide(slideId,toIndex)`、`duplicate_slide(slideId)`、`select_slide(slideId)`
- `set_theme(themeId=midnight|paper|forest|clay|ink)`、`set_title(title,subtitle?)`
- `add_element(slideId, element={type,x,y,width,height,...})`、`update_element(slideId,elementId,patch)`、`remove_element(slideId,elementId)`
- `add_image(slideId, imagePath, x,y,width,height,alt,fit)`、`add_table(slideId, rows, x,y,width,height,headerRow)`

图片用工作区内的文件路径；`fit=cover|contain`。文字改长时字号会自动收进文本框，不必手动改 `fontSize`。
元素字段与 `add_element` 相同：`text`/`shape`/`image`/`table`/`chart`；颜色一律 `#RRGGBB`。
导出前工作台会自动预检：文字溢出自动收字号，出界/重叠/对比度不足/图表标签截断会提示或拦下。

## 文案纪律

- 标题不超过 14 字且结尾不带标点；每页不超过 3 条要点，每条不超过 22 字；一页只讲一个论点。
- 不用「赋能/闭环/抓手/全面提升」这类套话，不用破折号排比；数字后面要跟来源。
- 超出预算会随结果返回「文案提醒」，按提醒改完再继续。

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
