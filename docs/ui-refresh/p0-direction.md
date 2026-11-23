# P0 方向闸门 · 三张真实内容风格稿

日期：2026-11-23  
内容：真实任务 `5 篇 PDF 热导率汇总`（任务列表、元信息、路由、步骤、日志全部来自现有界面）  
画布：1440×900；三张均为静态风格稿，不进入生产代码  
文件：`artifacts/ui-refresh/p0/styleframes.html`（同一个 DOM，`?v=a|b|c` 切换材质与字体）

## 1. 三张稿

| 稿 | 名称 | 材质 | 字体搭配 | 图像 |
| --- | --- | --- | --- | --- |
| A | Night Desk / 夜色工作台 | 墨色骨架 + 纸张内容面 + 单一青色动作 | Newsreader + Noto Serif SC；Geist + Noto Sans SC；Geist Mono | `A-night-desk.png` |
| B | Paper Editorial / 纸墨编辑 | 整页暖纸 + 黑色细线 + 朱砂色动作 | Newsreader + Noto Serif SC 同时承担标题和正文；Geist Mono 数据 | `B-paper-editorial.png` |
| C | Instrument / 精密仪表 | 石墨底 + 表格网格 + 酸性黄绿动作 | Smiley Sans + Noto Sans SC；Geist Mono 数据 | `C-instrument.png` |

## 2. 判断

**采用 A · Night Desk。** 理由是可验证的结构，不是偏好：

1. 任务页一天里被打开几十次，墨色骨架压低侧栏和任务索引的亮度，纸张只给正在读的案卷。视线顺序稳定：导航 → 队列 → 案卷。
2. 衬线只出现在标题、护照封面和少数小节标题；正文仍是 13/14px 无衬线。中文长段落不会因为衬线而变慢。
3. 青色只用于当前行、主操作和焦点，状态用「点 + 词」，失败红与完成绿各只占一处。颜色数量与含义一一对应。
4. 同一套结构可以承载 829px：侧栏、项目索引和任务队列依次收起，案卷保持单列，不需要为窄屏另做一套视觉。

**B 不采用为整站默认。** B 的编辑感更强，但整页暖纸会让任务队列、日志与表单失去「工作台」的密度；朱砂色同时承担动作和失败，语义会打架。保留它的两个做法：案卷的页边编号、护照/收据的纸面处理。

**C 不采用。** C 证明了 Smiley Sans 的识别度，也证明了它不适合 UI：倾斜字身让中文标题在 44px 时出现视觉跳动，11px 的等宽中文在日志里可读性明显下降。字体项目自己的说明也把它限定在海报、标题和字幕。作为 P0 对照保留，不作为默认。

## 3. 冻结的字体结论

- 展示：`Newsreader Variable` → `Noto Serif SC` → `Songti SC` → serif
- 正文：`Geist Variable` → `Noto Sans SC` → `PingFang SC` → `Microsoft YaHei`
- 数据：`Geist Mono Variable` → `Noto Sans Mono` → ui-monospace

三点实测：

- Newsreader 的拉丁标题在 38–47px 保持骨架，中文回落到 Noto Serif SC 后字重接近，不需要为中文单独提字重。
- 用 Noto Sans SC 替代系统中文回落后，Windows 与 macOS 的行高一致；这是跨端一致性的必要条件，不是装饰。
- Smiley Sans 只在风格稿 C 使用，不进入 `web` 依赖，不进入打包体积。

## 4. 冻结的材质结论

- 应用骨架：Ink（`--nd-paper-sunken` 以下的页面底色），232px 侧栏，1px 右细线，无阴影。
- 内容表面：Paper（`--nd-paper`），1px 细线，4px 切角，无阴影。任务案卷、表单、清单、阅读面都用它。
- 浮层：Glass（`blur(18px) saturate(115%)`），只给 dialog、popover、菜单、命令面板和两个可拖动审阅窗；12px 圆角。
- 控件：Paper + 上下细线，2px 圆角；主操作是实心品牌色，不再带玻璃高光和彩色投影。
- 状态：6px 点 + 12px 词。没有彩色胶囊、没有状态底色。
- 数字：`font-variant-numeric: tabular-nums`；路径、时间、计数、哈希一律 mono。

P0 A 稿的纸张与墨底只差一档，真实页面需要再提一档对比度。P1 的 token 已把 `--nd-paper` 调到背景 92% + 前景 8%，并保持 `--nd-paper-raised` 为 87% + 13%。

## 5. 判定

- 方向：A Night Desk。
- 字体：Newsreader + Noto Serif SC / Geist + Noto Sans SC / Geist Mono。
- 被否决：B 整站化、C 默认化。
- 进入 P1 的 token 草案：`web/src/night-desk.css` + `web/src/index.css`。
- 未进入生产代码：`styleframes.html`、三张 PNG。
