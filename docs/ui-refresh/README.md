# Maxma UI Refresh · Night Desk

这套改造把 Maxma 从「默认组件 + 玻璃卡片」改成一张有作者意图的夜色工作台。
它不改功能、API、数据模型或路由：改的是材质、排版、密度、页面解剖和状态表达。

## 先读什么

1. `docs/brand-guidelines.md` v3.0 —— 唯一品牌事实源，含 Ink/Paper/Glass 三层、字体、颜色、状态、可访问性。
2. `docs/ui-refresh/p0-direction.md` —— A/B/C 三方向与字体冻结的决策记录。
3. `docs/ui-refresh/rubric.md` —— P0–P4 验收清单与证据索引。
4. `artifacts/ui-refresh/audit/tells-27-disposition.md` —— 27 条 AI-Tell 的逐条处置。
5. `artifacts/ui-refresh/audit/contrast-report.md` —— 对比度实测与修复说明。
6. `artifacts/ui-refresh/audit/zoom-report.md` / `performance-report.md` —— 200% 缩放、减弱动效/透明度与前后性能。
7. `artifacts/ui-refresh/audit/matrix-report.md` —— 106 张矩阵、0 溢出、主题漂移修正与凭证补拍。
8. `artifacts/ui-refresh/notes/decisions.md` / `fonts.md` —— 方向取舍与字体载荷。

## 方向

**Night Desk：墨做骨架，纸做内容，玻璃只给浮层。**

- Ink：不透明页底、232px 侧栏、顶栏、工具条。
- Paper：任务卷宗、表单、列表、聊天阅读面；平纸、1px 线、无阴影。
- Glass：Dialog / Popover / Dropdown / Command / 浮动工具条；18px 模糊，只此一处。
- 字体：Newsreader + Noto Serif SC（标题），Geist + Noto Sans SC（正文），Geist Mono（数据）。
- 色彩：Flexoki 是正典；Everforest / Kanagawa / Primrose / Sakura 是折叠的阅读皮肤。
- 形态：4px 纸面 / 6px 控件 / 12px 浮层；999px 只给圆点、头像、开关。
- 状态：语义圆点 + 前景色文字，不用彩色胶囊。

否决稿：B Paper Editorial 的整站暖纸会牺牲工作台密度，朱砂动作与失败语义冲突；C Instrument 的酸性黄绿和 11px 等宽中文不适合长阅读。A 稿进入生产。

## 阶段与状态

| 阶段 | 范围 | 状态 | 主要证据 |
| --- | --- | --- | --- |
| P0 | 基线截图、真实内容风格稿、方向与字体冻结 | 完成 | `baseline/`、`p0/`、`p0-direction.md` |
| P1 | 设计系统、材质、原语、字号/圆角/语义色、字体 | 完成 | `night-desk.css`、`index.css`、`ui/*`、守卫日志 |
| P2 | 壳/侧栏、对话、任务工作区、卷宗、凭证、弹窗表单 | 完成 | `cowork`、`chat`、`passport` 截图；0 胶囊 / 0 嵌套卡 |
| P3 | 外观/设置、审批、活动、Onboarding、工作台、扩展、图标 | 完成 | 1440 长尾截图；`SettingsView`/`Extensions`/`Metrics` 收口 |
| P4 | 截图矩阵、Tell 复审、对比度/键盘/缩放/性能、文档、回归 | 完成 | `after/final/`、`audit/*`、`typecheck/test/build` 日志 |

任务状态：P0–P4 已完成；最终构建、115 测试、四守卫、Tell/对比度/键盘/缩放/减弱媒体/性能/便携包冒烟均已复跑。代码未提交 git，改动全部在工作树。

## 关键实现

- `web/src/night-desk.css`：材质、`.nd-*` 结构类、状态、链接、计数章、焦点。
- `web/src/index.css`：字体导入、字号阶、密度、滚动与离屏轮次。
- `web/src/solid-glass.css` + `theme-palettes.css`：语义 token、五套主题；Night Desk 在它们之上混纸，不写死灰。
- `web/src/components/ui/*`：Button / Input / Textarea / Select / Badge / Panel / Card 等去玻璃、去胶囊、4/6px。
- `web/src/components/cowork/*`：卷宗、任务行、凭证账本、项目 rail、审批中心。
- `web/src/views/AppearanceView.tsx`：材料样本册 + 密度分段 + 折叠阅读皮肤。
- 长尾页：Providers、Metrics、Extensions、Memory、Settings、JetHub 等统一账本化。

## 怎么复现

```powershell
cd D:\Maxma\MaxmaHere\web
bun run typecheck
bun test
node scripts/check-spacing.mjs
node scripts/check-hardcoded-colors.mjs
node scripts/check-type-scale.mjs
bun run build
```

真实页面审计（需要 Edge CDP 9222 与 8000 后端）：

```powershell
bun D:\Temp\maxma-contrast.mjs D:\Maxma\MaxmaHere\artifacts\ui-refresh\audit\contrast.json
bun D:\Temp\maxma-matrix.mjs D:\Maxma\MaxmaHere\artifacts\ui-refresh\after\final D:\Maxma\MaxmaHere\artifacts\ui-refresh\audit\screenshot-matrix.json
bun D:\Temp\maxma-keyboard.mjs
bun D:\Temp\maxma-a11y-media.mjs
bun D:\Temp\maxma-perf.mjs
& D:\Temp\tellenv\Scripts\python.exe scripts\audit-maxma-tells.py --base http://127.0.0.1:8000 --theme flexoki-dark --routes / /cowork /appearance /help /providers --out artifacts/ui-refresh/audit/live-tells-dark.json
& D:\Temp\tellenv\Scripts\python.exe scripts\audit-maxma-tells.py --base http://127.0.0.1:8000 --theme flexoki-light --routes / /cowork /appearance /help /providers --out artifacts/ui-refresh/audit/live-tells-light.json
```

`D:\Temp` 下的脚本是验收工具，不是仓库依赖；`tellenv` 固定用 Playwright Chromium，不用系统 Chrome。

## 证据目录

```text
artifacts/ui-refresh/
├── baseline/       # 旧 UI：829/1280/1440 深/浅任务页、对话/外观、凭证弹窗
├── p0/             # 三方向风格稿、字体
├── after/          # 过程截图
├── after/final/    # 最终矩阵 1440/1280/829 × 深/浅 + 897 凭证
├── audit/          # contrast、tells、键盘、缩放、性能、守卫日志、矩阵索引
└── notes/          # 方向决策与字体比较
```

最终截图命名：`<宽>-<theme>-<slug>.png`，例如 `1440-flexoki-dark-cowork.png`。`screenshot-matrix.json` 记录每条截图的真实路由、主题、视口、scrollWidth、bodyWidth 与溢出判断；每条记录的主题必须等于文件名主题，发现 drift 直接失败。

## 已知边界

- Workbench panes 与桌面壳的窗口内状态需要 Electron 运行时；Web 路由不能单独复现全部 pane 组合。组件层已按同一材质改造，桌面壳内的最终截图不在本矩阵内。
- `/providers` 的 `/api/models/routing` 冷启动约 6.5s；截图和 Tell 审计都等待 9s 后测真实数据态，不把 loading skeleton 当最终页。
- 交付凭证只在任务有产物时渲染；截图使用「M4 免费路由首任务」完成态。
- 五套阅读皮肤保留；正典是 Flexoki。若未来要收敛主题，先改 `/appearance` 与 token 契约，不要直接删功能。

## 不变量

- 不改功能、API、数据、路由。
- 保留键盘路径、ARIA 标签/角色、test hook。
- 不引入紫色或蓝紫渐变。
- 页面级 `backdrop-filter` 为 0，玻璃只在浮层。
- 829px 无横向溢出；深/浅双态都验。
- 正文 68ch，最低字号 11px，圆角 4/6/12。
