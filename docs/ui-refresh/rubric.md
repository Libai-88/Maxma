# Night Desk 验收 Rubric

这是 `human_plan.md` 的可执行验收面。每条都指向真实证据；没有证据的项不算通过。

## 阶段闸门

| 阶段 | 通过条件 | 状态 | 证据 |
| --- | --- | --- | --- |
| P0 方向 | 829/1280/1440 深/浅基线；真实内容三方向；A 稿被选中；字体冻结；无生产改动 | 通过 | `baseline/`、`p0/`、`p0-direction.md` |
| P1 设计系统 | 字号阶、4/6/12 圆角、Ink/Paper/Glass、字体、原语；四守卫与构建通过 | 通过 | `night-desk.css`、`index.css`、`ui/*`、`audit/lint-*-p4.log` |
| P2 核心界面 | 壳/侧栏/对话/任务工作区/卷宗/凭证/弹窗表单；829 无横向滚动；0 任务头胶囊；0 嵌套 `bg-card` | 通过 | `after/final/829-*-cowork.png`、`1440-*-passport.png`、live audit |
| P3 长尾 | 外观/设置/审批/活动/Onboarding/工作台/扩展/插件/指标/内存；0 Sparkles、0 emoji 结构图标 | 通过 | 1440 深/浅长尾截图、`live-audit-*` |
| P4 收口 | 最终矩阵、Tell 复审、对比度/键盘/缩放/减弱动效与透明度/性能、文档、回归、便携包 | 通过 | `audit/screenshot-matrix.json`、`audit/*.json`、`audit/*-report.md`、`portable-smoke-p4.log` |

## P4 细项

| 验收项 | 目标 | 状态 | 证据 |
| --- | --- | --- | --- |
| 截图矩阵 | 1440/1280/829 × 深/浅；核心 + 长尾；无横向溢出 | 通过（106 张，0 溢出；主题 53+53） | `after/final/`、`audit/screenshot-matrix.json`、`matrix-report.md` |
| Tell 复审 | 强 Tell 0；弱 Tell 0–2 且逐条解释；score 只作下限 | 通过（10/10 为 0.0 / 0 fired） | `live-tells-dark.json`、`live-tells-light.json`、`tells-27-disposition.md` |
| 对比度 | 正文/小字 ≥4.5:1；大字 ≥3:1；焦点 ≥3:1 | 通过（16 组 + 30 组，0 失败） | `contrast.json`、`contrast-all-themes.json`、`contrast-report.md` |
| 键盘 | 侧栏、composer、任务操作、凭证、弹窗均有可见焦点；Tab 顺序不被视觉改造打断 | 通过（84/84） | `audit/keyboard-transcript.json` / `.md` |
| 200% 缩放 | 主操作不裁切、元信息不重叠、无横向溢出 | 通过（720×450 @2×） | `audit/zoom-200-dark.png`、`zoom-200-light.png`、`audit/zoom-report.md` |
| reduced motion | 非必要动画停止，状态仍可辨 | 通过（0 动画 / 0 过渡） | `audit/reduced-motion.json`、`reduced-motion-dark.png` |
| reduced transparency | 玻璃退回不透明纸/墨，层级不丢 | 通过（dialog + overlay 均无 blur） | `audit/reduced-transparency.json`、`reduced-transparency-dark.png` |
| 性能 | 页面级 backdrop 0；字体 payload 有记录；初渲染/路由切换无 >10% 回归 | 通过（cold -8.2%、路由 -7.9%、blur 9→0） | `audit/performance.json`、`performance-report.md` |
| 文档 | 品牌 v3、UI Refresh README、rubric、27 条处置、对比度报告、决策/字体 | 通过 | `docs/brand-guidelines.md`、`docs/ui-refresh/*`、`artifacts/ui-refresh/notes/` |
| 回归 | typecheck、115 测试、四守卫、build 全通过 | 通过 | `audit/typecheck-p4-final.log`、`test-p4-final.log`、`lint-*-p4-final.log`、`build-p4-final.log` |
| 便携包 | Web dist 进入桌面便携包；真实启动与核心 API 冒烟 | 通过（244.1 MB；PASS） | `audit/portable-build-p4.log`、`portable-smoke-p4.log` |
| 负例 | 字号/颜色/间距守卫注入后必须失败，清理后恢复 | 通过（3 条 exit 1→0） | `audit/negative-checks.md`、`audit/negative-*.log` |

## 硬指标实测

| 指标 | 目标 | 实测 | 证据 |
| --- | --- | --- | --- |
| 未定义 `text-micro` | 0 | 0 | `check-type-scale` |
| `text-[10px]` | 0 | 0 | `check-type-scale` |
| `rounded-full border` 非 allowlist | ≤12；仅头像/点/开关/圆形图标 | 5（全部 allowlist） | `live-audit-cowork-dark.json` |
| 任务核心嵌套 `bg-card` | 0 | 0 | live audit `nestedCards=0` |
| 任务头状态胶囊 | 0 | 0 | live audit、截图 |
| 页面级 `backdrop-filter` | 0；仅浮层 | 0 | live audit `glass=0` |
| 圆角 | 4 纸面 / 6 控件 / 12 浮层；无 14/16 卡 | 通过；页面可见 4/6/999（点） | live audit `radii` |
| 字号 | 11/12/13/14/16/20/28/40 | `/cowork` 11/12/13/14/16/20/28 | `live-audit-cowork-dark.json` |
| 正文行宽 | 45–75 字符 | 68ch（聊天）/ 62ch（任务目标） | CSS + 截图 |
| 紫色 / 蓝紫渐变 | 0 | 0 / `[]` | live audit |
| 循环 shimmer / 高光扫过 | 0 | 0 | `check-type-scale`、CSS |
| 对比度 | 小字 ≥4.5；大字 ≥3 | 默认 16 组最低 4.56；五主题 30 组最低 4.56，0 失败 | `contrast*.json` |

## 功能不变量

视觉改造不得改：

- 路由、feature gate、active-page 判定。
- 任务创建/启动/暂停/恢复/批准/拒绝/导出/凭证核验。
- 聊天发送/停止/排队/附件/IME/模型选择/会话切换。
- 项目切换/筛选/tab/产物下载/删除/权限拒绝。
- 主题切换与 `maxma.theme` 持久化。
- ARIA 标签/角色、键盘路径、test hook。

这些不在 UI 截图里“看起来对”就算通过；以 `bun test`、真实点击记录和现有组件契约测试为准。

## 证据边界

- Workbench pane 的窗口内状态需要 Electron 壳；Web 路由不能单独覆盖所有 pane 组合。组件层已按同一材质改造，桌面壳最终截图列在已知边界，不冒充已覆盖。
- `/providers` 冷启动探测约 6.5s；截图/Tell 都等 9s 的真实数据态，不用 skeleton 分数。
- 凭证只在任务有产物时渲染；使用「M4 免费路由首任务」完成态。
- 五套主题均保留；正典是 Flexoki。阅读皮肤的低对比修复只动 token/标签色，不改功能。

## 结论口径

“通过”= 目标 + 证据 + 可复跑命令三者同时成立。文档只总结事实；不把计划、意图或截图占位当结果。
