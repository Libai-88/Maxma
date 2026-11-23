# 最终截图矩阵

脚本：`D:\Temp\maxma-matrix.mjs`；原始记录：`screenshot-matrix.json`；目录：`after/final/`。

## 覆盖

| 视口 | 主题 | 路由数 | 截图 |
| --- | --- | ---: | ---: |
| 1440×900 | flexoki-dark | 25 | 25 |
| 1440×900 | flexoki-light | 25 | 25 |
| 1280×900 | flexoki-dark | 3 | 3 |
| 1280×900 | flexoki-light | 3 | 3 |
| 829×870 | flexoki-dark | 25 | 25 |
| 829×870 | flexoki-light | 25 | 25 |
| **矩阵合计** | | | **106** |

25 条路由：chat、cowork、appearance、providers、help、metrics、settings、privacy、activity、capabilities、extensions、extensions-mcp、plugins、plugin-codearts、jethub、memory、user、soul、rules、news、evolution、collab、feature-unavailable、maxma-blocker、notfound。1280 只取 chat/cowork/appearance 三个代表页。

另拍 6 张凭证：829/897/1440 × 深/浅，统一 `672×729`，全部在视口内，无裁切。

## 硬结果

| 检查 | 结果 |
| --- | --- |
| 记录数 | 106 |
| 文件缺失 | 0 |
| 小于 10KB 的空/黑图 | 0 |
| `overflow=true` | 0 |
| `scrollWidth - innerWidth` 最大值 | 0 |
| `bodyWidth - innerWidth` 最大值 | 0 |
| 主题漂移 | 0（每条记录的 `theme` 必须等于文件名主题，否则脚本抛错） |
| 路由 | 25 个真实 path/query，包含空态、失败态、blocker、notfound |

脚本在每条路由前重设 `maxma.theme`，避免多个 CDP 目标共享 profile 时互相抢主题；这也是上一轮矩阵出现 1440 深色 43 张、浅色 7 张的原因，已修正并重跑。修正后 1440/829 均为 25+25。

## 人工抽样

- `1440-flexoki-light-appearance.png`：CanonPreview 用 `data-theme` 子树里的 raw token（纸/墨/品牌），「当前使用」是前景词 + 勾，不是紫色/品牌色小字。
- `829-flexoki-dark-providers.png`：硬件三行、`03` 数字章、真实健康圆点；无横向滚动。
- `829-flexoki-light-cowork.png`：项目 index 收起，任务列表 + 详情上下堆叠；详情 337px 仍可读。
- `829-flexoki-light-passport.png`：凭证 672px 宽、6 行账本、底部 5 个操作不裁。
- `1440-flexoki-dark-*`：25 条长尾页无旧版四边框大卡/玻璃壳残留。

## 主题持久化

矩阵修正过程中额外验证：设置 `flexoki-light` 后依次打开 `/appearance → /settings → /privacy → /news → /evolution`，五页的 `localStorage` 键、`data-theme` 和 body 背景都保持浅色（`rgb(255,252,240)`），无路由重置。结果记录在复跑输出，不单独作为截图矩阵行。

## 边界

- 矩阵覆盖 Web 路由的静态稳定态；loading skeleton、dialog 打开过程、Electron Workbench pane 的窗口内组合不逐帧覆盖。凭证弹窗单独补拍。
- 1280 只验三个代表页，因为该断点是两栏卷宗的最小宽度；829 与 1440 已覆盖全路由。
- 空态/失败态截图是真实后端数据，不是 mock；`/providers` 等 9s 冷启动，不把 skeleton 当最终页。
