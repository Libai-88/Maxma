---
name: canvas
description: 用户要做海报、封面、配图、视觉稿、排版图时必读：画布是矢量画板，先读再一次性批量构图，最后导出看图确认。
---

# 设计画布

右侧工作台有一块矢量画板，可以放文字、形状、图片，导出 PNG。**它画出来就是交付物**，
不是示意图——用户要一张能用的图时，交付图片而不是描述图片。

## 工作流（默认引导模式）

新建画布项目自带 `runbook` 状态，`canvas_read` / `canvas_apply` 返回当前阶段与 `blockers`。
按「对齐 → 研究 → 方案 → 制作 → 导出看图」推进。统一工作协议（完整规则与 `failureKind` 表见技能 `maxma-runtime`）：读目标与画布状态 → 查会话材料/对象 → 判断资料 → 缺口才研究并记 `researchId`/`materialIds` → `capability_get` 查能力可用性与文档 → 最小方案 → 修改 → 核对 revision 与成功回执 → 导出看图审阅 → 只在成功回执后报告完成。工具失败先按 `failureKind` 处理。

1. **brief**：先看用户给的资料与用途；缺关键信息时 `tool_search` 查 `ask_user 提问` 加载提问工具，
   用选择题对齐尺寸/受众/风格/文案，再 `canvas_apply` 的 `set_brief` 记录。
2. **research**（默认要做）：先调用 `material_research({ task, needs, include_images: true? })` 检查当前会话材料；文字用 `material_get` 读取，图片直接用返回的 `materialId`。只有资料缺口时才联网，网页摘录、图片、标题和来源 URL 会自动保存到本会话材料库，研究结果会自动写入画布 runbook；`canvas_read` 的 `runbook.researchMaterialIds` 会列出可复用材料。公网配图缺口优先交给 `material_research`（文字已齐时传 `needs: []`、`include_images: true` 和 `image_query` 英文关键词）入库拿 `materialId`；需要额外网页参考时再用 `web_fetch`，必要时用 `browser_read action=screenshot saveMaterial=true` 存截图材料。
   没有研究记录时 `set_outline` 会被拒绝：来源要写本会话真的抓过的 URL、工作区文件路径，或写明“用户提供”，
   系统会拿本会话的来源账本核对。确实不需要外部参考时用 `skip_stage stages=["research"]`——那会弹确认卡请用户决定。
3. **plan**：用 `set_outline` 写构图方案（items：标题/要点/layout），再 `approve_outline`——会弹卡让用户确认；
   未确认前 `add_text/add_shape/add_image/update/remove` 会被拒绝。用户要改则改 set_outline 再确认。
4. **build**：按方案一次 `canvas_apply` 批量构图（图片直接用 `add_image` 的 `materialId`；`material_add` 或 `material_research` 存一次，画布与演示都能引用；只有本地文件才传 `imagePath`，不要重新下载同一图片）。
5. **review**：`canvas_export` 返回 PNG 看图确认，再交付。

跳过阶段与切快速模式都要用户点确认：`skip_stage`（research/plan/review）与 `set_mode` mode=fast
会弹确认卡，用户不点就按引导模式继续。被拒绝时不要重试同一句，回到该阶段把它做完。

`canvas_read` 会自动带入工作流经验、版式偏好和内容口径；若返回 `experienceMemories`，先参考其中的过往经验（与本次要求冲突时以本次为准），不必重复调用 `search_memories`。
用户提出风格纠正时，先用 `canvas_apply` 的 `add_lesson` 记入当前 runbook，再在任务与决策中心点击“确认存入”；
需要立即生效的偏好再用 `remember_memory` 记一条（分类可用“版式偏好”或“内容口径”）。

## 三个工具

画布工具按需加载：先调用 `tool_search`（查询 `canvas`）把这一组加载出来，同一会话加载一次后持续可用。

| 工具 | 用途 |
| --- | --- |
| `canvas_read` | 读画板尺寸/背景、元素 id 与属性、当前选中项。改之前先读，不要凭聊天里的描述猜坐标。 |
| `canvas_apply` | 一次最多 60 个操作，按顺序原子执行，整批只留一条撤销记录。 |
| `canvas_export` | 按画板尺寸导出 PNG，默认落在工作区 `canvas-exports/` 并把图返回给你看。 |

完整构图放进**同一次** `canvas_apply`，不要一个元素调一次——那样用户要按二十次撤销。

## 坐标与画板

坐标以画板左上角为 `0,0`，单位像素。画板不会自动裁切：超出边界的元素直接看不见。

| 预设 | 尺寸 | 用途 |
| --- | --- | --- |
| 社媒方图 | 1080×1080 | 帖子与封面 |
| 竖版故事 | 1080×1350 | 小红书、Story |
| 横版封面 | 1920×1080 | 视频与文章头图 |
| A4 海报 | 1240×1754 | 打印海报 |
| 手机界面 | 390×844 | 页面草图 |
| 网页首屏 | 1440×1024 | 站点主视觉 |

换预设用 `preset("A4 海报")`；自定义用 `artboard(width,height,background,gradient)`。

## 操作清单

`rename(name)`、`preset(preset)`、`artboard(...)`、
`add_text(text,x,y,width,height,fontSize,fontWeight,fontFamily,color,align,lineHeight,letterSpacing,rotation,opacity)`、
`add_shape(shape=rect|ellipse|line,x,y,width,height,fill,stroke,strokeWidth,radius,gradient,shadow)`、
`add_image(materialId或imagePath,x,y,width,height,fit=cover|contain,radius,shadow)`、
`update(id,patch)`、`remove(id)`、`duplicate(id)`、`reorder(id,direction=up|down)`、`select(id|null)`、`clear()`；
工作流操作：`set_brief(...)`、`add_research(findings[])`、`set_outline(items[])`、`approve_outline`、`skip_stage(stages[],reason)`、`set_mode(mode)`、`add_lesson(lesson)`。

`add_image` 传 `materialId`（会话材料图片，首选）或本地图片**绝对路径** `imagePath`。手头没有图片时用形状加渐变造背景，不要留一个写着“图片”的占位框。

字体族只有 `sans` / `serif` / `mono` 三种，字重 `400|500|600|700`。

## 渐变与投影

这两项决定图有没有层次；纯色平铺堆出来就是草稿。

```json
{"type":"linear","angle":180,"from":"#2F5D7C","to":"#16181D"}
{"color":"#0F172A","blur":48,"offsetX":0,"offsetY":24,"opacity":0.35}
```

`angle` 按 CSS 约定：`180` 从上到下，`0` 从下往上，`90` 从左到右。
渐变只作用于形状与画板底色（图片不支持渐变），投影形状与图片都支持。
深色卡片配深色投影、浅色卡片配淡投影——投影是“浮起来”，不是描一圈黑边。

## 分组与多选

同一批元素要一起挪、一起缩放时用 `group` 成组，之后它们共享一个 `groupId`：

```json
{"op":"group","ids":["id1","id2","id3"]}
{"op":"ungroup","ids":["id1"]}
{"op":"select","ids":["id1","id2"]}
```

**什么时候该成组**：卡片配它的文字、图标配背景块、一组按钮——用户之后会整体移动的东西。
**什么时候别成组**：元素之间只是碰巧靠得近，或者之后要单独改其中一个（解组会让用户多一步）。

成组不改变坐标：成员各自保留自己的 x/y/w/h，组只是「一起操作」的标签。所以成组后
**不要**把一个成员的坐标写得离其他成员很远——那不算错误，但用户拖起来会散架。

组里单个元素的微调，用户会在图层面板单击它；你改图时按 id 改，不要为了「改一个」先解组。

## 对齐与分布

多选之后可以按两种参考系对齐：

- `align(target, ids?)` 对齐到**选区包围盒**——`left` 让所有元素左边缘对齐到选区的左边缘，
  不是画板左边缘。这正是「这排图标左对齐」的意思。
- `distribute(axis, ids?)` 等距分布：**首尾不动**，中间元素按边距均分。少于 3 个元素没有
  可分布的中间项，会直接报错。

两者都可以不传 `ids`，默认用当前选区——所以先 `select` 再调用，或者一次把 `ids` 写全。
做一排等宽的卡片时，写 3 个精确坐标比调用 `distribute` 更省事；元素宽窄不一时用
`distribute` 得到的是边距均匀而不是中心点均匀，后者才是人眼想要的。

## 排版纪律

1. **先定边距**：四边留画板宽度的 6%–10%，标题贴边是最常见的“不像设计”。
2. **字号分级**：主标题约为画板宽度的 8%–10%，副标题 4%–5%，正文 2.5%–3%。
   1080 方图主标题 72–96px，A4 海报 96–120px。
3. **文字框给足宽度**：`add_text` 的 `width` 决定换行位置，给窄了会挤成三四行。
4. **配色克制**：一张图最多一个强调色，其余用中性色；不要用紫色系。
5. **层次靠明度差**，不要靠五种颜色互相区分。
6. **层级顺序**：先加背景块，后加前景；元素顺序即层级，用 `reorder` 调。

## 停止条件

- **导出前不要宣布完成**：`canvas_export` 看图确认文字没被裁、没重叠、没压边，再说“做好了”。
- 只差微调时用 `update(id,patch)` 改，不要 `clear()` 重画——重画会丢掉用户手动调过的位置。
- 用户只要思路、要流程图、要数据图表时不要用画布：流程用 mermaid，数据图表用生成式界面。
