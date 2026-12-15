# R16 UI/UX 巡检：输入区挤爆、跳到最新无提示、假用量

日期：2026-12-14　分支：`feat/pi-tool-discovery`
真机：内置浏览器 829×870（视口固定，窄宽度用容器强制宽度模拟）

## L1 输入区底排窄宽度会溢出，提示文字先被压成一条缝

**观测**：`[data-slot=composer-footer]` 原为 `flex` + `flex-wrap: nowrap`，无溢出策略。
真机 565px 宽下五个子项合计约 404px，`overflowBy 0`。强制收窄后：

| 容器宽 | 改前溢出轨 | 「输入 / 唤起命令」实际宽 |
|---|---|---|
| 420 | 0 | 84 |
| 360 | 0 | 40（文本折行） |
| 300 | **+23px** | **12（压成缝）** |

即 320px 附近整排会越过父容器右边界，而最先被牺牲的是只作提示的右侧文字。

**改**：
- `ComposerFooter` → `flex flex-wrap items-center gap-x-1 gap-y-1`，`ComposerFooterEnd` 加 `shrink-0`：放不下就整块换行，不再压扁。
- `输入 / 唤起命令` 改为 `hidden sm:inline`：窄屏直接让位。

**复测**（同一强制收窄法，构建后）：

| 容器宽 | footer 高 | 溢出 | 行数 |
|---|---|---|---|
| 560 | 24 | 0 | 1 |
| 420 | 24 | 0 | 1 |
| 360 | 45 | 0 | 2 |
| 300 | 52 | 0 | 2 |

## L2 「跳到最新」只有箭头，用户不知道下面有没有新内容

**观测**：按钮存在（32×32，`aria-label="跳到最新"`，距视口底 113px，正好在输入区上方），但流式期间用户上滚看历史时，它和"只是位置变了"长得一样。

**改**：离开底部那一刻记 `leftAtRef = merged.length`；`merged.length > leftAtRef || isStreaming` 时按钮右上角点一颗 `--brand` 圆点，`aria-label` 变「跳到最新（有新内容）」，同时加入场动画（`animate-in fade-in slide-in-from-bottom-1 duration-150`）。

**真机验收**（`spark-direct/spark-x2.6` 真实发问 → 流式中途上滚）：
- `aria-label = 跳到最新（有新内容）`、`data-unseen="true"`、圆点存在，色值 `rgb(144,157,93)`（当前主题 brand）
- 点回底部：`btnGone: true`、`gapToBottom: 0`，跟随恢复

## L3 未上报 usage 的渠道被写成「↑0 ↓0」

**观测**：`spark-direct` 只回耗时，不回 token。旧渲染把 `0` 当有效值 → 每轮脚注都是 `↑0 ↓0 11ms`，读起来像"模型没读我的字"。

**改**：`TurnUsageLine` 里 `tokensReported = (in ?? 0) > 0 || (out ?? 0) > 0`，为假时整项略去，`title` 补「该渠道未上报 token 用量」。历史里已落盘的 0/0 轮次同样不再显示假 0。

**验收**：刷新后全页 `↑0 ↓0` 计数 = 0；新一轮显示 `spark-x2.6 | ↑40 ↓148 | 缓存读 21.2K | 9.6s`。

## 回归

- `web`：typecheck 通过，`383 pass / 0 fail / 51 files`，build 19.15s
- 截图仍不可信（主区白、探针可见），全部结论以 DOM 读数为准

## 未做

- 侧栏宽度过渡已存在（`width 0.2s`），无需改
- `content-visibility` 相关问题已在 R15 收敛，本轮未再触碰

---

# 第二批：代码块与工具步骤（P1–P4）

## 取样（先造实例，再改）

- 真实工具轮：`spark-direct/spark-x2.6` 发"依次做三件事"，触发 `ls` / `read` / `bash` 三次调用，拿到 `执行了 3 步` 的 `step-group`（153px，三行 41/41/40）
- 长命令：让模型原样照抄一条 120 字符的 `echo ... && echo ...`，得到被截断的步骤行
- 长代码块：让模型输出一行约 300 字符无空格字符串，`pre` 宽 511、`scrollWidth 774`、`overflowBy 264`、`scrollbar-width: auto`

## P1 代码块横向滚动条

`markdown.css` 的 `.markdown-body pre` 只有 `overflow-x: auto`，没有细滚动条声明；全站其它滚动区都有 `scrollbar-thin`，只有正文代码块漏了。Windows 上是 17px 系统灰条，覆盖式滚动条下又完全看不见。

改：`scrollbar-width: thin` + `scrollbar-color`，并补 `::-webkit-scrollbar { height: 6px }` 与半透明 thumb，hover 时加深。

**验收**：改前 `scrollbarWidth: auto`，改后 `thin`；长代码块仍 `scrollWidth 2135 / clientWidth 510`，横向可滚，只是条更细、更贴主题。

## P2 嵌套步骤的双竖线

`step-list` 是 `border-l-2 --nd-rule-strong` + `pl-3`，`step-row[nested]` 又自己画 `border-l border-border/70`，两条线在 12px 间距内并排、颜色还不一样。

改：嵌套行去掉自绘边框，只留缩进。

**限制**：真机造不出 `nested`（它只由 codemode 类工具的 `ctx.executeTool()` 产生，当前 27 个原生工具无此调用链）。这条**只有源码判定**，未做真机视觉复核，已在"未闭环"记录。

## P3 步骤标签截断后无处置喙

`stepLabel()` 里 `cmd.slice(0, 60)` 是硬切，没有省略号，`StepRow` 也不带 `title`。真机第 4 行长这样：`运行 ls -la package.json 2>/dev/null && echo "---EXISTS---" || ec`——句子断在半截。

改：截断处补 `…`；`stepLabel` 改为返回 `{label, hint}`，`Step` 新增可选 `hint`，`StepRow` 按钮挂 `title={step.hint}`。

**验收**（真机长命令轮）：
```
text  = 运行 echo aaaaaaaa…（60 字符 + …）
title = echo aaaaaaaaaaaa… && echo bbbbbbbb…（完整 120 字符）
ell   = true，cssTrunc = false（是数据层截断，不是 CSS）
```

## P4 工具输出里的超长无空格串

`OutputBlock` 是 `whitespace-pre-wrap`，但没有断词规则；base64 / minified JS / 长路径只能横向溢出。

改：补 `[overflow-wrap:anywhere]`。

**验收**：展开输出后 `overflow-wrap: anywhere`、`white-space: pre-wrap`、`overflowBy 0`（改前同类内容会溢出）。

## 回归

- `web`：typecheck 通过，`383 pass / 0 fail`，build 19.04s
- 体积棘轮通过

## 未闭环

- P2 的 `nested` 渲染无真机场景，只有源码改动；等有 codemode 工具或子调用时再复核
- ~~刷新后只恢复了最后一轮的单步工具行，三步组没有回到历史里~~ → 见下节，**判断有误，已撤回**

---

# 第三批：历史工具步骤（误判纠正）与两处溢出

## A. "工具步骤不进历史"不成立

上一轮我看见刷新后只剩 1 个 `step-row`，推断三步组丢了。按链路逐段查完，**数据与渲染都是通的**：

1. transcript 里有：`toolCall` / `toolResult` 各 6 条，`tool_call_id` / `tool_name` / `is_error` / `duration_ms` 齐全
2. sidecar `rpcGetMessages` 已保留白名单 blocks（`toolCall` / `toolResult` / `thinking` / `image`）
3. `/api/sessions/{id}/messages` 实拉结果里 `role=tool` 的 `tool_call_id` 全部有值
4. 前端 `chatTurns.ts` 用 `tool_call_id` 把结果配回调用，`turn.events` 里就是 `thinking|tool|tool|tool|...`

DOM 实测才是关键：`article[15]` **有 1 个 `step-group`**，`aria-expanded="false"`——`StepGroup` 的 `defaultOpen` 只看有没有 `running` 的步骤，历史轮次全是 `done`，所以默认折叠。点开后 4 行全在：

```
展开后 rows=4：列出目录 . / 读取 package.json / 运行 find ... / 运行 ls -la package.json ...
```

**结论**：不是丢失，是折叠态。上一轮那条"未闭环"撤回。顺带确认 P3 在历史数据上也生效：`运行 ls -la package.json 2>/dev/null && echo "---EXISTS---" || ec…`，`title` 有完整命令。

要不要把历史组默认展开？不改。默认展开会让每轮多占 150px，用户要的是清爽；标题"执行了 4 步"已经是入口。

## B1 用户气泡被长 URL 撑破

用户消息气泡（`max-w-[78%]`）没有断词规则，而助手正文的 `.markdown-body` 有 `word-break: break-word`。注入 160 字符的 URL 实测：

| | 气泡宽 | scrollWidth | 溢出 |
|---|---|---|---|
| 改前 | 433 | 1442 | **+1010** |
| 改后 | 433 | 432 | 0 |

改：气泡容器加 `break-words`，复测 `overflow-wrap: break-word`、`overflowBy 0`。

## B2 代码块复制按钮只有 23px 高

全页 79 个 button 里，只有 3 个 `md-code-copy` 不够 24px（42×23），是 V5 统一口径后的漏网。改 `.md-code-copy` 为 `inline-flex` + `min-height: 1.5rem`，复测 42×24。

## 回归

- `web`：typecheck 通过，build 20.35s
- 全页 button 尺寸扫描：除已修的 3 个外，无 <24px 的可点控件

---

# 第四批：流式中间态

## 方法

页面内注入 200–250ms 采样器（`setInterval` 写 `window.__probe`），跑两轮真实任务：
- 轮 A：两次 shell 调用 + 150 字回答，227 帧
- 轮 B：一次 shell 调用 + 一句话回答，140 帧

采的字段：`article` 数、最后一轮的 `step-group` 文案/展开态/高度、`[aria-label="正在生成"]` 是否存在、每 20px 合并的末轮高度、距底部距离。

## 结论一：没有空窗

轮 A 的状态序列（只列变化点）：

| t | 末轮高 | loader | 末轮尾部 |
|---|---|---|---|
| 261ms | 97 | true | 用户消息（刚发出） |
| 2756ms | 129 | true | Thinking… |
| 8251ms | 161 | true | 工具行 `行 echo phase-1 && echo phase-2` |
| 13753ms | 268 | true | 首字「阶段1、阶段2都跑完啦～」 |
| 19252ms | 421 | false | 用量脚注（终态） |

**从发问到终态，loader 一帧都没断过**，包括"工具已跑完、首字还没出"的那 5.5 秒。原先担心的空窗不成立。

## 结论二：「Thinking…」是英文，且和完成态不是一套词

`Reasoning` 的默认 `thinkingLabel` 是 `"Thinking…"`，而 `ChatWindow` 只传了 `label`（`思考 · 6.8s`），于是流式中显示英文、结束后变中文，同一块内容前后换了两种语言。

改：显式传 `thinkingLabel="思考中…"`。

**真机验收**（采样所有出现过的标题）：

```
seenLabels = ['思考', '思考中…', '思考 · 6.8s']
```

流式期是「思考中…」，落地是「思考 · 6.8s」，英文不再出现。

## 结论三：三处动效不是冗余，不改

工具执行时同时有三处在动：`StatusGlyph`（按 activity 换图形：running 是方环、searching 是触须）、step 行的 `animate-pulse`、`DotLoader`。

看 `status-glyph.tsx` 后确认分工是清楚的——一个说"在做什么"，一个说"这一行在跑"，一个说"整轮还没完"，而且 activity 切换有 450ms 的姿态插值。去掉任何一个都会丢一层信息（尤其去掉 loader，工具跑完到首字之间就没有任何存活信号）。**记录为"看过、不改"**，不是遗漏。

## 未闭环

- 轮 B 没采到 `stepRunning > 0` 的帧（`echo` 太快，200ms 抓不住）；执行中动效的现场证据来自轮 A 的 DOM 帧，不是轮 B
- 首字插入与 loader 消失是否同帧，采样精度不够（250ms），未判定有无单帧闪烁

---

# 第五批：50ms 精度复采（抓到一处真跳变）

## 采样

同样注入采样器，间隔降到 50ms，两次共 840 帧（440 + 400）。

## 结论一：没有空白帧，但终态是"一帧内补齐"

`loader` 关掉的那一帧：

```
t=16559  ansLen=101  turnH=319  loader=true
t=16610  ansLen=136  turnH=370  loader=false
```

同一帧里答案补完 35 字、高度 +51、loader 消失。**loader 消失前答案已经在**，没有"先空一下再出字"。

首字那一帧同理：

```
t=13157  ansLen=0    turnH=161  loader=true
t=13206  ansLen=5    turnH=268  loader=true   ← +107px
```

高度一次跳 107px（首段文本 + 思考块落位），但 loader 仍在，不是空窗。

## 结论二：贴底时跳变被跟随吃掉

第二轮全程 `maxDistBottom: 0`、末帧 `distBottom: -0`，中间那记 106px 增长发生时 `dist` 仍是 -1。**滚动跟随没有掉队**，用户看到的是内容往上长、滚动条贴着底，不是画面跳。

## 结论三（真问题）：单步工具完成时，组标题凭空消失

50ms 采样抓到的状态切换：

```
t=7007  steps=1 running=1  gText="正在执行 1 步"  gOpen=true   turnH=177
t=7053  steps=1 running=0  gText=null            gOpen=null   turnH=129
```

原因在 `StepGroup`：`if (steps.length === 1 && !running) return <StepRow/>`——**运行中走"组 + 标题"，一完成就切成裸单行**，标题行连同它的 48px 一起消失。

「正在执行 1 步」对一个只有 1 步的组本来就是废话；它在完成瞬间消失更糟，等于先制造一个不存在的信息再删掉。

改：`if (steps.length === 1)`，单步从一开始就走 `StepRow`，运行与完成是同一条渲染路径，高度恒定。

**验收**（`sleep 8` 真实工具轮，终态 DOM）：

```
slots   = ['reasoning', 'step-row', ...]   ← 没有 step-group
steps   = 1，pulse = false
md-code-copy 高 = 24（证明加载的是新构建）
```

## 观察（非缺陷）

慢模型下，从发问到第一个字能到 14 秒，期间界面只有用户气泡 + loader（`article` 高 97px）。这是模型延迟，不是空窗；loader 一直在。

## 回归

- `web`：typecheck 通过，build 18.81s

---

# 第六批：连发、跨路由与"发送失败"的谎

## A. 流式中连发三条：后两条被静默拒掉，还给了个假原因

页面内定时连发（0s / 1.5s / 3s），三条都拿到 `sent` 返回（按钮未禁用）：

```
sendLog = [{t:0, r:'sent'}, {t:1500, r:'sent'}, {t:3000, r:'sent'}]
arts    = 28 → 30（只多一轮）
```

后端 `/messages` 实拉只有第一条：

```
human 第一条：请只回答 A。
ai    A
```

第 2、3 条没有到引擎。链路是：`chatCommands.send()` 里 `if (ch.isStreaming) return false`（这是 F-001 的有意守卫，防止覆盖 `currentTurn` 把正在生成的回复弄丢），而 `ChatInput.submit()` 拿到 `false` 只走了一句兜底：

```
消息发送失败，请检查连接后重试
```

**连接是好的**。用户看到这句会去重连、去查网络，而真正的原因是"这一轮还在生成"。文字本身没丢（`ta.value` 保留），但提示把人指错了方向。

改：`submit()` 在 `canSend` 之后、组装消息之前拦住 `isStreaming`，直接说清楚：

```
正在生成回复，等本轮结束后再发；要改变这一轮的做法，用「实时调整」
```

「实时调整」是 `SteeringWindow` 的真名，指向 pi 的 steer 通道，不是虚构出口。

**真机验收**（流式中注入第二条并点发送）：

```
taValue = '这条应该在流式期间被拦下'          ← 文字保留
notice  = '正在生成回复，等本轮结束后再发；要改变这一轮的做法，用「实时调整」'
```

## B. 流式中切到「任务」再切回「对话」：不中断、不重复

- 发送前 `arts=30`，切到 `/cowork` 停 5s，再切回 `/`
- 回来后 `arts=31`（只多一轮），`loader=true`，末轮尾部接着正在写的那句（`…三者`），`distBottom=-1` 自动贴底
- 终态：`arts=31`、`loader=false`、正文 419 字、首尾完整、无重复段落

跨路由卸载/重挂没有把流式弄丢，也没把同一轮渲染两遍。这条**不需要改**。

## 回归

- `web`：typecheck 通过，build 19.37s
- 体积棘轮：`ChatInput.tsx` 一度被这段守卫推到 803 行（>800），压成两行后回到 766 行，`0 offender`
- 新鲜 bundle 复验：提示仍在原位（`hasNotice=true`，文案同上），输入文字保留，第二轮未进引擎

---

# 第七批：悬浮窗的第一帧、以及若干"看着不对但其实没错"

## A. 两个悬浮窗出现时都会先画在错的位置

`TaskReviewWindow` 和 `SteeringWindow` 都是"`pos` 为 null 时用 CSS 兜底 `right:16; bottom:16`，拿到尺寸后再切 `left/top`"。两者兜底与实际默认位不是同一个锚点：

```
视口 829×870，验收窗 360×183
CSS 兜底  bottom:16        → y = 870-183-16   = 671
实际默认  composerReserve=96 → y = 870-183-96 = 591
```

差 80px。定位写在 `useEffect` 里，而 effect 在 paint 之后跑，所以每一轮回答完成、窗口出现的那一刻，都是**先在下 80px 处画一帧，再跳上去**。窗口带玻璃与投影，这一跳很显眼；用户若拖过窗口，跳的距离会更大。

改两处，同一手法：

- `useEffect` → `useLayoutEffect`：位置在 paint 前定好，中间态不进渲染管线
- 未定位前 `style` 补 `visibility: 'hidden'`：万一还有别的路径让它早一帧上车，也不可见

**真机验收**（`MutationObserver` 监听该节点，记录每次 style 与计算后的 visibility）：

```
added  style="left: 453px; top: 590.833px;"  vis=true
attr   style="left: 453px; top: 590.833px;"  vis=true   ×5（值相同）
```

第一条记录就是最终位置，**没有出现 right/bottom 那一帧**。同轮抓到的 `SteeringWindow` 也是首帧即 `left:473 top:620`。

## B. 流式中输入框还在教用户按 Enter

上一批把"流式中发送"改成拦住并提示「实时调整」，但 placeholder 没跟着变，空输入框仍写着"Enter 发送"。用户正好在这时准备下一条，看到的就是错的指引。

改成三态：

```
未连接 → 连接已断开…
流式中 → 本轮生成中…（要改这一轮用「实时调整」）
其余   → 输入消息…（Enter 发送，Shift+Enter 换行）
```

**真机验收**：发送后 1.5s 读到 `本轮生成中…（要改这一轮用「实时调整」）`；本轮结束再读，已回到默认文案。

## C. 查过、但结论是"不需要改"的

| 怀疑点 | 实测 | 结论 |
| --- | --- | --- |
| 长会话 DOM 太重 | 32 轮 / 1587 节点 / 内容高 10536px；正文 15px、行高 24.75、行宽 510 | 规模正常，不动 |
| 滚动掉帧 | 不可见标签页 rAF 只跑 1 帧；40 次 `scrollTop`+强制回流合计 0.1ms | **测不出来**：页面被节流时布局整体跳过，这组数没有意义 |
| 两个悬浮窗会叠在一起 | 新一轮开始 `taskReview` 即清空，流式中只剩 `SteeringWindow` | 不会同时存在，不改 |
| 折叠块没有高度动画 | `reasoning` / `tool-steps` / 各处面板都走 `Disclosure`（`grid-rows 0fr→1fr`） | 已统一 |
| 会话标签截断看不出是哪个 | 每个 tab 都带 `title` 全名 | 达标 |

**验收窗压正文**：360×183 的浮窗与消息区重叠 360×145（占消息区 13.4%）。这是有意的取舍（内联会顶输入框、它是收尾操作不该跟消息滚走，且可拖动可收起），保持原样，只在这里记一笔。

## 回归

- `web`：typecheck 通过，build 18.43s / 19.37s
- 体积棘轮：`ChatInput.tsx` 799 行（placeholder 三态压成单行才没破 800），`0 offender`

---

# 第八批：把「完成后验收」改成下一轮的输入补全

用户的原话：验收窗"更像是现在流行的 AI 自动填充功能，方便用户快速发送下一轮的提示词"。这批就按这个方向重做，形态由用户拍板：**输入框上方的一行 chips**，旧的验收悬浮窗退场，修订缩成行末一支笔。

## A. 链路

```
finishTurn（有 finalAnswer）
  → task_review_update{status:available, turn_id, answer}
  → 前端 ch.taskReview 就绪
  → useNextPrompts(sessionId, turnId, answer, question, provider, model)
  → POST /api/sessions/:id/next-prompts
  → createNextPrompts()：一次 completeSimple，不进对话历史
  → { suggestions, source: 'model' | 'fallback' }
  → 输入框上方的 chips（骨架 → 三条 → 点一条进草稿）
```

## B. 兜底原则：建议是锦上添花

`createNextPrompts()` 把所有失败都吃掉：模型报错、输出洗不干净、条数不足两条，一律回落 `fallbackSuggestions(question)`（按"解释类/操作类/通用"三套模板）。路由永不 5xx——前端不该因为"想不出一句建议"就整块消失。

## C. 真机踩出来的四个问题

**① 会话里 `session.model` 不是空的，是 pi 的占位值。**
后端刚重启、会话刚被接回内存时，`record.session.model` 是 `openai/gpt-4o`，`completeSimple` 立刻回 `Provider is not configured: openai`，18ms 就落到模板。判断 `!model` 根本挡不住。改成：前端带上 `provider`/`model` 现解析优先；退回会话模型时**必须先确认它的渠道还在 providers 配置里**。

```
state hasModel=true provider=spark-direct model=spark-x2.6
resp={"provider":"openai","model":"gpt-4o","stopReason":"error","errorMessage":"Provider is not configured: openai"}
```

**② `maxTokens: 300` 全被推理吃掉，正文一个字都没有。**
spark-x2.6 是推理模型，300 token 不够它先想完。日志里三次失败全是 `stopReason=length` + `raw=""`。提到 1500 后连打四次全部 `source=model`：

```
try1 9440ms model :: 限流常见的算法有哪些 / 结合电商场景说下限流 / 把限流的实现写成伪代码
try2 7395ms model :: 限流常用算法具体有哪些 / 按这个思路扩写成说明文档 / 限流在高并发场景怎么落地
try3 8203ms model :: 常见的限流算法有哪几种 / 写个简单的限流示例代码 / 限流和熔断有什么区别
try4 7217ms model :: 常见的限流算法有哪些 / 给我写个令牌桶的伪代码 / 限流一般在哪些场景用
```

**③ 模型偶尔不按 JSON 回。**
补一层行切分兜底（`parseLines`）：整行就是候选才收，冒号结尾的引子句（"好的，以下三条建议："）、过渡词开头的一律丢。新增 `tests/next-prompt.test.ts` 六条把这个行为钉住——其中"过渡句不许进输入框"那条一开始是红的，正好证明这层不是摆设。

**④ 点 chip 之后焦点掉到 body 上。**
原因是按钮 `mousedown` 会夺焦，chips 一卸载焦点就没人收。`onMouseDown={e.preventDefault()}` + `focusComposerAtEnd()` 短轮询兜底。真机读数：

```
{draft: '流量切换具体是怎么实现的', focusedId: 'composer-textarea', caretAtEnd: true, chipsGone: true}
```

## D. 真机读数（视口 829×870）

```
chips  rect = {x:248, y:739.9, w:565.3, h:26.7}      ← 输入框（y≈781）正上方，一行
三条示例：布隆过滤器具体怎么实现的 / 把空值缓存的写法给我看看 / 缓存穿透和雪崩有啥区别
点第一条 → draft 填入、chips 收起、光标落回输入框末尾
```

旧的 `.task-review-window`（360×183，压掉消息区 13.4%）已 `git rm`，刷新后页面上再无 `完成后验收` dialog。

## E. 顺带守住的边界

- 引擎边界：路由本想 `import type { Api, Model }`，被 `engine-boundary.test.ts` 拦下。改成从 `Parameters<typeof createNextPrompts>[1]` 推导类型，零新增引擎依赖。
- 体积棘轮：`ChatView.tsx` 一度 809 行，把焦点逻辑抽到 `lib/focusComposer.ts` 后回到 795 行。

## 回归

- `web`：typecheck 通过，`bun test` 383 pass / 1665 expect，build 18.23s
- `bun-backend`：`tsc --noEmit` 通过，`bun test` 663 pass / 3744 expect（新增 `next-prompt.test.ts` 6 条）
- `bun-sidecar`：485 pass / 2250 expect / 25 snapshots
- 体积棘轮：0 offender（`ChatView.tsx` 795 行）

## 未闭环

- ~~`sendTaskReview('accept')` 前端已无调用点~~ → 已确认**不需要补**，见第九批 F1。
- ~~"关掉 `nextPromptSuggestions` 后不出现 chips"只有单测覆盖~~ → 已真机对照，见第九批 F2。

---

# 第九批：把上一批的两条尾巴收掉

## F1. `accept` 到底要不要补

看代码而不是猜：`client-messages.ts` 里 **任何新的 `chat` 消息都会先 `deleteTaskReviewState(sessionId)`**（第 395 行），`ws-registry` 在连接释放时也删（第 109 行）。加上状态本身是 `Map<sessionId, review>` 一条一覆盖，不会随轮次累积。

结论：**不需要补 accept**。旧前端还在的 `task_review_update{accepted}` 分支保留，向后兼容、无副作用；新前端不发这条，只是少一次广播。

真机复核：chips 出现后直接发下一条消息，400ms 内读到 `{chipsGone: true, draft: ''}` —— 新一轮一开始就把它清干净，没有残留。

## F2. 开关真机对照（同页面、同模型、唯一变量是开关）

**关**（设置 → 模型行为 → 下一轮提示，`aria-checked=false`）：

```
跑一轮"什么是幂等性" → answer 正常返回 → {chips: false, chipsText: ''}
```

**开**（同位置点回 `aria-checked=true`）：

```
跑一轮"什么是最终一致性" →
最终一致性一般在哪些场景用 / 它和强一致性有什么区别 / 举个实际场景的例子看看
```

顺带记一个操作坑：这个开关是 base-ui 的 `span[role=switch]`，在页面里调 `el.click()` **不会**改状态，必须发真实指针事件（坐标点击）。以后测这类开关别用 DOM click。

## F3. 顺手修的文案串台

点 chip 时弹出的是「已插入元素选择器」——那是画布的元素选择器借用了同一条 `maxma:append-composer` 事件。现在 dispatch 方在 `detail.source` 里声明来源：

```
source: 'next-prompt' → 已填到输入框，可改完再发
其余（画布）        → 已插入元素选择器
```

## 回归（第九批）

- `web`：typecheck 通过，383 pass / 1665 expect，build 18.35s
- 体积棘轮：0 offender（`ChatView.tsx` 795 行 / `useComposerAttachments.ts` 204 行）
- 后端与 sidecar 本批未改，沿用第八批结果（663 / 485 pass）

## 第十批：桌面便携包重新构建，并修掉「包里跑旧引擎」

### A. 问题的发现方式

用户问「桌面端应用都重新构建打包好了吗」。查产物：`dist\electron-portable\MaxmaHere-2.8.12-portable-x64.zip` 停在 **12-13 03:11**，chips 那批（12-14/15）完全不在包里，于是先用总控脚本重打了一遍。打完照例启动 `win-unpacked\MaxmaHere.exe` 冒烟，后端**起不来**：

```
[stderr] error: Cannot find package 'grok-mermaid' from
  '...\resources\maxma\node_modules\@earendil-works\pi-coding-agent\dist\modes\interactive\components\mermaid.js'
[stderr] 后端退出 code=1 signal=null
```

### B. 根因不是缺一个包，是暂存目录留了旧引擎

`grok-mermaid` 是 pi **1.5.0** 的依赖（1.10.0 已改名 `lovely-mermaid`）。真正的问题在版本：

```
bun-backend\node_modules\@earendil-works\pi-coding-agent  → 1.10.0（12-13 15:28）
dist\bun-server\node_modules\@earendil-works\...\         → 1.5.0 （11-08 00:30）
dist\bun-server\...\pi-coding-agent\pi-coding-agent\       → 1.10.0（嵌套副本）
```

`dist\bun-server` 是**上一轮构建的产物树**，脚本从没清过它；而 `Copy-Item <目录> -Destination <已存在目录> -Recurse -Force` 的语义是「拷到目的地**里面**」，于是 1.10.0 被塞进了一层同名嵌套，外层 1.5.0 原样原地保留。打出来的包跑的是 1.5.0，1.5.0 要 `grok-mermaid`，而 externals 清单按 1.10.0 推导，自然没有这个包。

**这条 bug 比「缺包」更重**：即使手工补上 `grok-mermaid` 让服务起来，包里跑的仍是旧引擎，N4「升级 pi 1.10.0」的成果等于全丢。

### C. 三处修复（`build-desktop-portable.ps1`）

1. **[3/5] 前镜像清理 `dist\bun-server`** —— 与脚本里 `$RuntimeDir`、`web\dist` 已有的处理一致：暂存树按镜像语义，这轮没有的就不该留下。带 `StartsWith($DistRoot)` 路径护栏。
2. **复制前先删目标** —— 插件栈 139 个包的循环里，目标已存在时先 `Remove-Item -Recurse -Force` 再拷，杜绝同名嵌套。
3. **引擎版本守卫** —— 暂存后比对 `dist\bun-server` 与 `bun-backend\node_modules` 里 `@earendil-works/pi-coding-agent/package.json` 的 version，不一致直接 throw；同时禁止 `pi-coding-agent\pi-coding-agent` 这种嵌套目录存在。这类问题以前只能靠「装完起不来」发现，现在构建期就拦。

### D. 重打结果与真机验收

```
[完成] MaxmaHere-2.8.12-portable-x64.zip (266.2 MB)   ← 上一版 286.1 MB，旧引擎残留消失
[校验] SHA-256: 3c6253dddd7ad1ba498baf5f7440db4fc64a3f8ec8b935ea7165915c0094ca46
暂存引擎 1.10.0，嵌套副本 False
```

启动 `win-unpacked\MaxmaHere.exe`（`MAXMA_API_PORT=8011`），`/api/health`：

```json
{"status":"ok","version":"v2.8.12",
 "engine":{"name":"@earendil-works/pi-coding-agent","version":"1.10.0",
           "agent_dir_inside_expected":true},
 "native_tools":{"status":"ok","detail":"27 个工具"}}
```

桌面窗口标题为 `对话 - Maxma`。用内置浏览器接**同一个 8011 后端**（Electron 壳里的页面就是这份 dist）跑真实模型 `spark-x2.6`：

```
问「什么是幂等性？」→ 30.5s 完成（思考 24.9s），用量 ↑20.1K ↓598
chips（data-slot="next-prompts"）：
  支付场景怎么实现幂等 / 按这个思路写个幂等接口 / 查询和修改哪个天然幂等
点第一条 chip 后：
{draft:'支付场景怎么实现幂等', focusedId:'composer-textarea', caretAtEnd:true, chipsGone:true}
```

与 Web 侧读数一致，说明打包产物里的 chips、焦点回填、文案（「已填到输入框，可改完再发」）都正常。

### E. 两个收尾提醒（下次打包前必看）

- 冒烟时为了能在桌面版里连真实模型，往 `win-unpacked\data\api\data\` 铺了 `providers.yaml` + `credential.key`，跑出了一份 `maxma.db`。**这三样都会被脚本第 358 行的卫生检查拦下**，下次打包前删掉 `data\api\data\{maxma.db,credential.key,providers.yaml,onboarding.json}` 即可（脚本报错信息里已写明路径）。
- 顺手删了上一轮遗留的 `MaxmaHere-2.8.12-portable-x64.zip.local.sha256`（12-13，非脚本命名规则，脚本清不到）。

## 回归（第十批）

- 桌面打包脚本：PowerShell 语法检查通过，五步全绿，产物 266.2 MB
- 包内复核：`ChatView-D1L7Mrc5.js` 与仓库最新 dist 同名同源；引擎 1.10.0；139 个插件包、18 个技能、内置人格齐全
- 源码未改前端/后端逻辑，沿用第九批回归结果
