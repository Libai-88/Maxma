---
name: canvas
description: 用户要做海报、封面、配图、视觉稿、排版图时必读：画布是矢量画板，先读再一次性批量构图，最后导出看图确认。
---

# 设计画布

右侧工作台有一块矢量画板，可以放文字、形状、图片，导出 PNG。**它画出来就是交付物**，
不是示意图——用户要一张能用的图时，交付图片而不是描述图片。

## 三个工具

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
`add_image(imagePath,x,y,width,height,fit=cover|contain,radius,shadow)`、
`update(id,patch)`、`remove(id)`、`duplicate(id)`、`reorder(id,direction=up|down)`、`select(id|null)`、`clear()`。

`add_image` 要**绝对路径**的本地图片。手头没有图片时用形状加渐变造背景，不要留一个写着“图片”的占位框。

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
