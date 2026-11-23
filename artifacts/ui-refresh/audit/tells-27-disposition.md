# 27 条 AI-Design Tell · 逐条处置

外部 harness：`ai-design-tells==0.4.0`，真实页面，Playwright Chromium 159，视口 1440×900。
最新结果：`/`、`/cowork`、`/appearance`、`/help`、`/providers` × `flexoki-dark` / `flexoki-light`，
全部 **score 0.0 / fired 0 / grade A, reads as human-crafted**。
最终复跑 2026-11-23（最终构建，5 条路由 × 深/浅，共 10 次）：全部仍为 0.0 / 0 fired。
原始输出：`live-tells-dark.json`、`live-tells-light.json`；taxonomy：`tells-27.json`。

“未触发”不是目的。下面记录每一条为什么在这个产品里不成立，以及防止回潮的守卫。

| ID | Tell | 处置 | 证据 / 守卫 |
| --- | --- | --- | --- |
| A1 | Indigo/violet 默认调色板 | 不成立 | 页面 computed purple 使用 = 0；品牌青、Flexoki 暖灰；`check-hardcoded-colors` 0 |
| A2 | 蓝→紫 hero 渐变 | 不成立 | 页面 gradients = `[]`；`night-desk.css` 禁止页面背景图/渐变 |
| A3 | 默认色阶，无语义 token | 不成立 | 颜色全部走 `--background/--foreground/--primary/--success/--destructive`；硬编码颜色守卫 0 |
| A4 | 多色胶囊徽章膨胀 | 不成立 | 任务头 0 胶囊；状态改为圆点 + 前景词；`rounded-full border` 仅 5 处 allowlist |
| B1 | Inter/Roboto/系统默认字体 | 不成立 | 标题 Newsreader + Noto Serif SC；正文 Geist + Noto Sans SC；数据 Geist Mono；三套字体已冻结 |
| B2 | 无字号尺度 | 不成立 | 实时 `/cowork` 仅 11/12/13/14/16/20/28；`text-[10px]` = 0，`text-micro` 已定义 |
| B3 | Display 无 optical tracking | 不成立 | `.nd-title` / `.nd-title-sm` 拉丁 `-0.02em` / `-0.012em`；中文不加字距 |
| B4 | 10px 以下微字 | 不成立 | 最小字号 11px；`check-type-scale` 存量 0 |
| C1 | Hero + 三功能卡模板 | 不成立 | 欢迎屏是左对齐标题 + 2×2 编号建议；无“三张功能卡” |
| C2 | 全居中构图 | 不成立 | 实时 centered fraction = 0；页面左对齐账本/卷宗 |
| C3 | 全站同一圆角 | 不成立 | 实时页面可见 3 种圆角：4px 纸面/数字章、6px 控件、999px 圆点；`rounded-full border` 仅 5 处 allowlist |
| C4 | Emoji 当结构图标 | 不成立 | 页面 emoji = 0；图标统一 `lucide-react`；HelpView emoji 已替换 |
| D1 | 所有卡 24px 内边距 | 不成立 | 间距尺 4/8/12/16/24/32/48/64；纸面 20–24、行 10–14、按钮自有高度；`check-spacing` 126 TSX 通过 |
| D2 | 节拍完全一致的 section | 不成立 | 分节用 1px 线 + 32–40px 间距，卷宗/账本/表格节奏不同；无统一卡高 |
| E1 | 通用 diffuse shadow | 不成立 | diffuse 默认阴影 = 0；仅按钮 1px 自色 inset 边与浮层单层阴影 |
| E2 | 整站 glassmorphism | 不成立 | 页面级 `backdrop-filter` = 0；实时 `glass` = 0；只有 `.nd-float` / dialog / popover / dropdown / command |
| E3 | 无线、无 focus-visible | 不成立 | 页面 1px 发丝线为主要分隔；实时 `:focus-visible` 规则 3 条，2px 品牌线 |
| E4 | 卡中卡 | 不成立 | 任务核心 nestedCards = 0；凭证弹窗已去嵌套卡，改 6 行账本 |
| F1 | 所有内容统一 fade-in | 不成立 | 无 section fade-up；动效只做 120/180/240ms 的状态反馈；截图脚本强制动画仅用于取证 |
| F2 | 缺 hover/pressed 微状态 | 不成立 | 按钮/行/链接/输入均有 hover、active、focus；`--nd-ease` 统一过渡 |
| F3 | 无缓动硬切 | 不成立 | 颜色 120ms / 小位移 180ms / 浮层 240ms；`cubic-bezier(.2,0,0,1)` |
| G1 | 空泛 hero 文案 | 不成立 | 首屏是「今天想弄清楚什么？」；任务/凭证用真实对象名与编号 |
| G2 | 仅有通用 CTA | 不成立 | 「新建任务」「批准计划」「查看凭证」「下载 JSON」；动词指向具体结果 |
| G3 | Lorem / 占位文案 | 不成立 | 页面使用真实任务、真实路径、真实指纹；空态写清下一步 |
| H1 | Sparkle 魔法图标 | 不成立 | TSX `Sparkles` = 0；语义图标 `FileText` / `ShieldCheck` / `Fingerprint` 等 |
| H2 | “AI-powered” / 模型名当卖点 | 不成立 | 产品文案说本地边界、模型路由、凭证，不写“AI 赋能”；模型名只出现在真实配置 |
| H3 | Generate→Preview→Insert 两步套路 | 不成立 | 核心流是任务→计划审批→执行→产物→验收；没有“生成后插进编辑器”的装饰流程 |

## 复跑

```powershell
cd D:\Maxma\MaxmaHere
& D:\Temp\tellenv\Scripts\python.exe scripts\audit-maxma-tells.py `
  --base http://127.0.0.1:8000 --theme flexoki-dark `
  --routes / /cowork /appearance /help /providers `
  --out artifacts/ui-refresh/audit/live-tells-dark.json
```

注意：`/providers` 的路由探测冷启动约 6.5s，脚本已固定等 9s 再测；不要用 loading skeleton 的分数。
