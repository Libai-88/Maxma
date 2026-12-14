# R15 验收报告：断线收敛、降级留痕、错误回执

日期：2026-12-14 · 分支 `feat/pi-tool-discovery` · 方案：[PLAN.md](./PLAN.md)
环境：本机 8001（`v2.8.12` / engine `1.10.0`）· 内置浏览器

## 结论

| 项 | 结论 | 证据 |
| --- | --- | --- |
| W1 停止收敛看门狗 | **真机通过** | 点 Stop 后 **1.2s** 收敛，气泡显示「已停止」并保留已流出半句；`cancelled: true` 落盘 |
| W1 1013 关闭记诊断 | 完成 | `server.ts` `recordWsDrop()`，两处 1013 前调用 |
| W2 降级卡（done + error 双路补发） | **真机通过** | 刷新后 `[data-slot="model-fallback"]` 仍在，文案见下 |
| W3 错误人话回执 + 写进轮次 | **真机通过** | 429 文案 + trace + 重试/换渠道/复制，刷新后仍在 |
| W4 广播无订阅者可诊断 | 完成，未触发 | 本轮广播都有连接，`[ws]` WARN 未出现（符合预期） |
| W5 `/cowork` 骨架高度定性 | **未完成** | 内置浏览器视口 `0×0`；Playwright 配置指向的 Chrome 不存在，按"不额外下载"要求未安装 |
| STREAM-RECONCILE 对账器（新增） | 代码就位，未真机触发 | 本轮终态帧及时到达，走的是正常 error 路径 |

## 真机证据

触发链路：选中 `magpie::loomy/spark-x2.6`（3425 未监听）→ 开轮即降级 → `opencode-zen/mimo-v2.6-flash-free` → 429 `FreeUsageLimitError` → 四个兜底候选全失败 → 回放终态帧。

最后一轮气泡的实际文本（`R15-F`，刷新后读取）：

```
你
R15-F 验收：请只回复 OK
已切换到
Maxma 免费模型
mimo-v2.6-flash-free
改用这条渠道
原因
原渠道 Magpie 网关/ loomy/spark-x2.6没有响应；本次回复改由上面的渠道生成。
内置免费通道的上游额度已用完（免费额度全端共享，与你无关）。可稍后重试，或在「模型设置」中改用其他模型；上游提示免费额度也可在 opencode.ai 使用。
Maxma
（这一轮处理未生成文字回复，请查看工具执行结果或重新提问。）
mimo-v2.6-flash-free ↑0 ↓0 11ms
```

- 错误条：`role="alert"` 存在，按钮为 重试 / 换渠道 / 复制错误原因（`aria-label="复制错误原因"`）/ 关闭。
- 落盘：`localStorage.maxma_turns_<sid>` 末轮 `events = ["model_fallback","turn_error"]`，`finalAnswer = "（发生错误，回复未完成）"`。
- 刷新一次后上述两条留痕仍在（`RECONCILE-KEEP-001` 生效）。

停止收敛（`spark-direct::spark-x2.6` 正常模型，800 字任务中途点 Stop）：

```
点 Stop → 1242ms 后 streaming=false、Stop 按钮消失
气泡：Thinking… / Maxma 已停止 / 长江是从雪山里走出来的…（已流出半句保留）
落盘：cancelled = true
```

停止轮的 `finalAnswer` 在本地快照里为空（取消时没有最终 answer 帧），但刷新后正文由 pi transcript 回填，内容不丢。

## 三条纠错（原方案不成立的地方）

1. **只靠 `done` 补降级摘要是错的**：降级后仍失败时 `done` 不会来，`error` 才是终态。改为两条终态都带 `model_fallback`。
2. **失败轮没落盘**：`error` 分支只 `push` 不 `flush`，刷新后降级卡与错误原因全丢。补 `ERR-PERSIST-001`。
3. **历史校准把本地留痕冲掉**：pi transcript 只有正文，校准 `splice` 重建会连系统事件一起删。补 `RECONCILE-KEEP-001`（按 `userMessage` 顺序配对，只搬 `model_fallback` / `turn_error`）。

这三条叠在一起，才是 R14"降级提示看不见"的完整解释——不是卡没渲染，是**卡在刷新/失败路径上被丢了**。

## 回归

- `web`：`tsc --noEmit` 通过；`bun test` **378 pass / 50 文件 / 1659 expect**；`bun run build` 通过（~19s）。
- `bun-backend`：`tsc --noEmit` 无输出；`bun test` **657 pass / 98 文件**。
- 体量棘轮：0 个文件 > 800 行。
- 修了既有红测：`permission-mode-contract` 的"档位清单单源"仍在盯 R13 拆分前的 `bridge-pi.ts`，改为盯 `bridge/{create-session,session-rpc,settings-permission}.ts`。

## 未闭环（在下一轮做）

- STREAM-RECONCILE：需要有"终态事件丢失"的回合才会触发。本轮三次真实失败都把 `error` 送到了，对账器没被叫醒。要验证得人为在流式中掐断 WS 帧。
- W5：内置浏览器 `createBrowserTab` 拿到的视口是 `0×0`（`BUA page viewport is unavailable for screenshot capture`），只能做 DOM 断言，做不了高度与视觉验收；Playwright MCP 指向的 `C:\Users\Libai\AppData\Local\Google\Chrome\Application\chrome.exe` 不存在，按"不额外下载资源"的要求没有安装 Chromium。下一轮要么修 BUA 视口，要么用本机已装的浏览器另配一个 target。

## 复现步骤

1. `bun-backend` 起 8001（`MAXMA_BUN_PORT=8001 bun run src/server.ts`）。
2. `web` `bun run build`，打开 `http://127.0.0.1:8001/`。
3. 模型选「Magpie 网关 / loomy/spark-x2.6」（3425 未起即降级）。
4. 发任意消息，等 10–20s。

预期：出现降级卡 + 429 人话错误条，不卡在"正在生成"；刷新后两者仍在。

---

## 补验（视口恢复后）

内置浏览器视口在页面正常渲染后自己恢复到 **829×870**（之前拿到的 `0×0` 是标签刚建、还没完成首帧的瞬时值）。但**截图通道不可靠**：插入一个 `position: fixed` 的红色探针能被截到，而主区内容一片白；同一时刻 `document.elementFromPoint(448,140)` 命中的是正文 `DIV`，`article` 的 `getBoundingClientRect()` 也正常（top 100 / h 246），`opacity`、`visibility`、`transform` 全正常。

结论：**视觉验收改用 DOM 判据**（文本、几何、计算样式），截图只作参考。

### W5 定性：`/cowork` 骨架不可见——不成立

- `/cowork` 页面里**根本没有 `.density-page` 宿主**（`document.querySelector('.density-page') === null`）。
- 页面本体 `main` 高 870（等于视口高），内容完整（「全部任务 / 任务队列 / 新建第一条任务」）。
- `.density-page` 只用于路由骨架与新闻页；`RouteSkeleton` 自身有眉标、标题、4 行骨架条，不是"高度 0"。

原假设（"骨架宿主高度 0 导致不可见"）是拿错元素了，无需修改。

### 新发现 P1：滚历史会整片空白（已修）

`.turn-virtual` 原本用 `content-visibility: auto` + `contain-intrinsic-size: auto 600px` 跳过屏外轮次。实测在这套两层容器里（滚动在外层 box，`role="log"` 自己不滚）Chromium 把**视口内的轮次也判定成离屏**：

```
改前：滚到顶部 → inView=2，每轮 innerText=''，高度停在估算值 600
改后：滚到顶部 → inView=3，innerText 正常（"收到图片请只回复 OK…"），高度 246
改后：滚到 45% → inView=6，空轮 0 个
```

改为 `contain: layout paint style`（保留隔离，不再跳过渲染）。这是"主区全白发、以为消息丢了"的直接原因，也解释了 R14 记录里"旧标签主区全白"。

### 新发现 P2：空回复占位和正文同权（已修）

`（这一轮处理未生成文字回复…）`、`（发生错误，回复未完成）`、`（连接中断，回复未完成）` 这些是系统写的，此前带 "Maxma" 署名、按正文大小渲染，读起来像模型真说了这句话。改为 `data-slot="turn-placeholder"` 的提示行：12px、次要色、不带署名，最后一轮附一个「重试」。判定集合集中在 `ChatWindow` 的 `EMPTY_ANSWER_PLACEHOLDERS`，其中对账器文案复用 `LOST_STREAM_PLACEHOLDER`，避免两处漂移。

### 对账器可测化

`shouldFinalizeLostStream({ isStreaming, quietMs, serverIsStreaming })` 抽到 `web/src/lib/streamReconcile.ts`，5 例单测钉住四个分支（收尾 / 服务端还在跑 / 安静不够 / 本地已收敛）。真机造"终态全丢"成本太高，这条用单测守。

### 回归（补验后）

- `web`：`tsc --noEmit` 通过；`bun test` **383 pass / 51 文件 / 1665 expect**；`bun run build` 通过。
- `bun-backend`：657 pass / 98 文件（本轮未改后端）。
- 体量棘轮：0 offender。