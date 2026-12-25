# Maxma vs 上游 Pi 底层成本与质量审计（2026-12-25）

> 范围：token/API 请求成本、工具契约与提示词效率、进程/内存生命周期、会话与后端存储生命周期、模型行为稳定性。
> 原则：**不改上游 Pi 包源码（`node_modules/@earendil-works/*` 零改动）、不抬任何预算基线、不删减用户可用能力、不牺牲安全护栏**。状态：全部修复已落地并全量验证。

## 1. 实测方法（不信估算，直接截真实包体与真实进程内存）

1. 本地 mock OpenAI SSE 服务直接截获模型 API 收到的真实 HTTP JSON 请求体（`handlePiCreateSession` 与 Pi 原生 `createAgentSession` 对照），分别测「纯上游 Pi」「Maxma 普通会话」「Maxma 桌面桥就绪会话（含一次 `tool_search` 后）」「`desktop-voice` 专用会话」。
2. 直接读取运行中桌面端的真实子进程工作集内存（PowerShell `WorkingSet64`），并用独立 PID 做隔离的真机 piper 空闲回收实验（全程不碰桌面端原有进程 PID 20608）。

## 2. 发现的问题与实测证据

### A. 每轮请求成本与旧预算探针盲区
- 同一环境（临时空项目目录、无外部技能）实测真实出站请求：
  - **纯上游 Pi**：默认激活 4 个内置工具（`read/bash/edit/write`），工具 schema **2,841 字符**；系统提示词 **2,714 字符**。
  - **Maxma 普通会话**：真实请求携带 **18 个工具 / 10,758 字符** 工具 schema（7 个内置工具 + `tool_search` + 9 个直挂自定义工具 + `submit_plan`），系统提示词 **8,124 字符**（含本机当前启用的人格 `SOUL` 与用户档案 `USER`）。
- **旧 token 预算探针盲区**：`scripts/check-token-budget.mjs` 的探针只统计 `buildPiCustomTools` 的自定义描述符（报「10 个 / 4,939 字符」），漏掉了每次请求必带的内置工具与 `tool_search`——真实请求工具 schema 是其 **2.2 倍**。本次**未抬旧基线 JSON、未跑 `--write`**，而是新增直接截获真实 HTTP 请求的预算守卫测试锁住全量真实口径。
- **系统提示词内部矛盾与重复**：系统提示同时出现 ① Pi 原生 `<tools>` 声明块、② `capabilitiesBlock()` 的 `工具：...` 内联列表（把 40 多个 active/deferred 名字混在一起）、③ `AGENTS.md` 的「不在其中的名字就是不存在」。模型看到列表里的 deferred 工具名容易**未加载就直接调用导致工具不存在报错**；同时 `AGENTS.md` 与后置 `canvasPrompt` 出现两段同名 `## 设计画布`。
- **`tool_search` 工具膨胀**：实测一次默认 `limit=8` 的搜索后，后续每一轮请求常驻工具从 18 个涨到 **26 个**，工具 schema 从 10,758 涨到 **15,501 字符**（+4,743 字符/轮），并在该分支上永久保留（Pi 官方机制）。

### B. 语音会话与客户端稳定性（真实代码级 bug）
1. **`VoiceAgentClient` BUSY 死锁（P1）**：后端遇到并发冲突只发一帧 `{type:"error", payload:{code:"BUSY"}}`、不发 `done`。而客户端 `parseVoiceAgentFrame` 对 BUSY 保持 `state.active=true`，`handleFrame` 又只对非 BUSY 调 `reject`——导致 Promise **永久悬挂**、`sendTurn` 里的重试代码成为死代码，实时语音界面卡死在 `thinking`。
2. **BUSY 失败回退污染主聊天**：`useLiveVoice` 对 `streamedAny=false` 的错误统一回退 `chat.send`——BUSY 一旦 reject 会把本应走专用会话的指令误发到主聊天上下文。
3. **关闭/断线 Promise 泄漏**：`VoiceAgentClient.close()` 直接把 `activeTurn = null` 而不调用 `reject`；WS 意外断开时也没有 reject 在途 Promise。
4. **语音专用会话污染与上下文无限增长**：每次语音专用会话通过普通 `POST /sessions` 创建，会写磁盘 JSONL 进历史记录、出现在 `GET /api/sessions` 列表（前端侧边栏直接合并这两份列表），而 `close()` 从不调用后端删除；`useLiveVoice.stop()` 只 `cancel` 不关闭客户端，导致下次开启实时语音复用旧 session id，**多次开关语音把历史对话上下文和每轮 token 成本越滚越大**。内部语音会话还会出现在用户侧边栏里。

### C. 进程与内存生命周期
- **Piper worker 常驻 99MB 不释放**：桌面端启动即 `tts.warmup()` 拉起常驻 `piper.exe` worker，实测单进程工作集 **99 MB**；即便用户从不用语音也一直常驻到应用退出。
- **终端宿主进程与注册表永不回收**：每个用过的聊天会话在 `sessionManagers` Map 里留下一个 `TerminalSessionManager`，最后一个终端会话关闭后 `pty-host.exe` 也永久驻留直到 sidecar 退出。
- **重复同步磁盘读取**：`buildPiCustomTools` 一次装配内调用 4 次 `isDesktopAgentAvailable()`（每次读盘 + JSON.parse + `kill(pid,0)` 探测）。

## 3. 修复措施（全部零能力删减）

| 项 | 改动 | 质量保护 |
|---|---|---|
| 提示词去重与消歧 | `capabilitiesBlock` 只单列 `GENERATED_DEFERRED_TOOLS` 并明确标注「先用 tool_search 加载再调用」；`AGENTS.md` 改为「直接工具以系统声明为准」，删除重复 `设计画布` 段；加入 `tool_search` 用具体工具名 query、`limit 设 2–4` 指引 | 保留 `## 本机实际能力` 与全部面板索引；`capabilities.test.ts` 的 `browser_navigate` 与面板断言全过；旧 `tool.count=10/deferredChars=11226` 等棘轮不变 |
| 真实请求预算闸 | 新增 `real-request-budget.test.ts` 直接抓 HTTP 请求体，锁定 `tools <= 18`、`toolChars <= 10,758`、提示词无旧矛盾句且 ≤ 新精简上限 | 任何未来往真实请求里偷塞工具/提示词膨胀都会直接红，堵住探针盲区 |
| BUSY 与断线修复 | `handleFrame` 对所有 error（含 BUSY）统一 reject Promise 并清空 `activeTurn`（纯函数 `parseVoiceAgentFrame` 保留原 BUSY 状态字段兼容既有契约）；`sendTurn` 对 BUSY 按 250ms/600ms 有界重试 2 次；`useLiveVoice` 对最终 BUSY 只回聆听态、不回退主聊天；`close()` 先结算 Promise 再关连接、意外 WS close reject 在途轮次 | 主动 `cancel` 仍以 `code:'cancelled'` 静默返回不重发；非 BUSY 初始失败才回退主聊天（保留原有兜底价值） |
| 语音会话隔离与回收 | 后端 `desktop-voice` 透传 `in_memory:true`（不落盘、不进 `/sessions/history`），记录打 `runtimeMode` 并在 `GET /api/sessions` 过滤；`close()` 异步带 5s 超时调 `DELETE /api/sessions/:id`（走既有 `destroy_session` 完整释放 guard/dispose/Map）；`stop()` 关闭并置空客户端，下次开启全新会话 | 用户普通会话持久化与列表行为 0 改动；同一段语音对话内 pause/resume 仍保留上下文 |
| Piper 空闲内存回收 | `workerIdleMs`（默认 5 分钟，`MAXMA_VOICE_TTS_WORKER_IDLE_MS` 可调、`0` 关闭卸载）空闲后 `_killWorker()`；合成行结束、播放结束、活动发起时重置计时；`pumping/queue/inHelper/collect` 忙碌态一律不杀 | 连续对话中 worker 始终热（首声仍 ~170ms 级）；闲置后才卸载，下一次朗读 `_ensureWorker` 自动重新预热 |
| 终端宿主回收 | 会话表清空且宿主存在时起 `idleHostMs`（默认 60s，`MAXMA_TERMINAL_IDLE_HOST_MS`）空闲计时，到点无新会话则关闭 `pty-host.exe` 并回调从 `sessionManagers` 删除；`sessionManagers` 上限 8 个（满员只回收空闲管理器） | 仍有活动终端会话时不回收；`ensureClient` 任何调用先取消空闲计时 |

## 4. 为什么保留 18 个默认激活工具，不盲目全改成 deferred？

从第一性原理算账：把工具放进 deferred 后，模型要用它必须先调一次 `tool_search`，**多一次完整模型往返**（重发整段对话上下文 + 多等 1–3 秒）。小工具 schema（如 `web_search` 406 字符、`code_search` 332 字符）常驻的成本远低于一次额外模型往返；同时旧 `deferredChars` 棘轮（11,226）也不允许无成本地把大量工具挪进 deferred。因此本轮只砍掉「纯重复/矛盾文本」和「后台资源泄漏」，不动默认激活工具集与人格档案，确保办事效果不下降。

## 5. 验证结果

- 单测：新增 `real-request-budget`、`voice-session-lifecycle`、`terminal-idle-host`、`tts-worker-idle`、`voice-agent-client` 共 12 个新用例全过；相关契约/能力/AGENTS.md 测试 29 项全过；`check-token-budget.mjs` exit 0（`systemPrompt.chars` 4679 → **4541**，`deferredChars` 11,224 ≤ 11,226，未改基线）。
- 真实请求复测：同一人格下真实 HTTP 请求系统提示词由 **8,124 → 7,986 字符（-138 字符/轮）**，工具 18 个不变（0 删减）；`desktop-voice` 保持 **668 字符提示词 + 2 工具**。
- 真机内存隔离实测：独立拉起的 piper 工作集 **99MB**，3s 空闲阈值后 4.5s 内进程彻底退出，而桌面端原 piper 进程（PID 20608）始终存活未受影响。
- 真实语音全链路回归：`verify-live-voice-rt08.mjs` 9/9 全过（自动发送、Piper 播完复听、手动停声 1ms、插话停声取消 ~21ms 且旧模型流中止并自动成新回合、回声 30s 0 自触发、Esc、停止词暂停关麦、托盘隐私停麦）。
- 全量闸门：`bash scripts/verify-all-gates.sh` 退出码 0（见 PR 描述与变更记录）。

## 6. 价值账本：多出来的每份成本换到了什么（2026-12-25 追加，按用户要求重审）

用户判断标准：**"比上游贵必须贵得有意义，多出来的 token 要真能提升体验，不能是冗余浪费"**。所以不写"我们很重要"这类自评，改按可核查口径分三层记账。

### 6.1 先把"贵几倍"拆干净（实测字符，非估算）

| 口径 | 上游 Pi | Maxma | 倍数 | 差额构成 |
|---|---|---|---|---|
| 工具 schema | 4 个 / 2,841 | 18 个 / 10,758 | 3.8× | 14 个额外工具，其中 9 个是 Pi 内置但默认没开（grep/find/ls/code_search 等），5 个是 Maxma 直挂（记忆×3、表情、tool_search、submit_plan、web×2） |
| 系统提示词 | 2,714 | 7,959（本轮去重前 8,124） | 2.9× | **其中 2,236 字符（41.6%）是用户自己写的人格 `SOUL.饱饱.md`**；平台级追加只有 3,145 字符 ≈ 上游 1.16× |

**关键纠偏**：所谓"好几倍"的主体不是平台提示词，是**人格文件**。把人格算进"平台成本"会得到 2.9× 的结论，把人格算成"用户自选的可选项"后，平台自身只比上游贵 16%。这不是话术，是 5,363 + 18 个连接符 = 5,381 与真实请求逐字对齐得出的（见 6.3 的守卫测试）。

### 6.2 追加提示词逐段账本（实测 5,381 字符，总占比）

| 段 | 字符 | 占比 | 解决什么失效模式 | 删了会丢什么 | 判定 |
|---|---|---|---|---|---|
| `soul`（人格） | 2,236 | 41.6% | 语气/节奏/亲密感的全部体验 | 变成通用助手口吻 | **用户自选，可一键关闭**（换 `SOUL.md`） |
| `capabilities` | 826 | 15.4% | 模型凭训练记忆编造不存在的能力（曾真报"没有内置浏览器"而浏览器就在） | 用户问功能时答错、或对 deferred 工具未加载就直呼报错 | 保留；已从"全量工具名混排"收成"面板清单 + 需加载工具名" |
| `maxma.md` | 443 | 8.2% | 产品身份与边界（本地优先/求助分流/记忆写入边界） | 把"记住"当默认行为、把能力边界说错 | 保留，本轮删掉与检索段重复的一句 |
| `agents.md` | 388 | 7.2% | 卡住时的推进策略、subagent/plan 的使用条件 | 反复重试同一调用、滥用子 Agent | 保留（本轮删掉与 capabilities 重复的"以系统声明为准"） |
| `user.md`（用户档案） | 369 | 6.9% | 称呼与个性化偏好 | 称呼退回"用户" | **用户自选，可清空** |
| `deck` | 300 | 5.6% | 用户说"做个 PPT"时不知道有演示面板，只在聊天里给大纲 | 结构化交付退化成长文 | 保留（触发索引，不是说明书） |
| `research` | 264 | 4.9% | 省力路径是凭记忆编，检索路径要 6–10 步会失败 | 事实类回答开始编来源 | 保留（本轮把重复在这段的 maxma 句合并） |
| `canvas` | 263 | 4.9% | 用户说"帮我做张海报"时不知道有画布 | 只在聊天框描述视觉稿 | 保留 |
| `genui` | 206 | 3.8% | 数据/对照被拆成多条短句，读者无法核对 | 回到"碎句流" | 保留 |
| `stickers` | 167 | 3.1% | 表情能力的协议与当前图库分类 | 不会用表情 | 保留；`promptEnabled:false` 可关 |

### 6.3 工具 schema 逐项账本（10,758 字符）

体积前 6：`edit` 1,179、`grep` 1,107、`code_apply_patch` 932、`read` 684、`find` 667、`merge_memories` 651。审计结论：

- `grep/find/ls`（合计 2,246）与 `bash` 功能重叠——这是最可疑的一块。保留理由不是"我们写了它"，而是：Windows 下用 `bash` 传引号/正则要反复 escape，失败一次就是**一整轮上下文重发**（远超 2,246 字符的常驻成本）；结构化参数还让结果裁剪可控。判定：**保留，但这是唯一需要持续观察的一块**，若后续统计显示某工具长期 0 调用，应改 deferred 而不是继续常驻。
- 记忆三件套（`merge_memories`/`search_memories`/`remember_memory` = 1,625）：长期记忆是 Maxma 相对上游的产品级差异，删了直接少一个功能面。判定：保留。
- `send_meme` 493：用户日常高频使用的表情能力，属体验本体。判定：保留。
- `tool_search` 646：渐进披露的入口，它自己常驻 646 字符，换来的是 40+ 场景工具不必常驻（否则按技能元数据口径要 9.8k tok）。判定：**这是性价比最高的一段**。

### 6.4 本轮实际动刀（只砍"重复/矛盾"，不砍能力）

1. `MAXMA.md` 的"外部事实与近期数据先检索再答"与 `research` 段完全同义 → 改为指向该段，避免两处规则各说一半。
2. `capabilitiesBlock` 与 `AGENTS.md` 都写"直接可用工具以系统工具声明为准" → 只留 `AGENTS.md` 一处。
3. 新增 `bun-sidecar/tests/persona-budget.test.ts`：把 10 段长度钉成棘轮（总长 ≤8,200，当前 5,381），并断言"各段之和 + 连接符 == 真实拼接长度"。**今后任何人想往提示词里加两句，必须先在测试里解释这段为什么值每轮的錢。**
4. `measurePersonaSections()` 与 `buildPersonaSystemPrompt()` 共用 `collectPersonaTexts()`，杜绝"账本和真实请求各写一套"。

### 6.5 诚实结论
- 没有发现可以"免费删掉"的大块冗余：当前平台级提示词（3,145）已接近"能力索引 + 触发条件"的信息下限，再压就要牺牲能力发现。
- 真正让成本变高的三件事——**人格、用户档案、18 个工具**——都是用户可见的体验本体或产品差异，不是浪费；其中人格与用户档案完全由用户自己掌控开关。
- 还留一个待观察项：grep/find/ls 与 bash 的重叠。按用户标准，这块要么持续产生"少一轮失败往返"的收益，要么就该改 deferred。建议下次拿真实会话统计验证，而不是现在拍脑袋删。

## 7. 纠错记录：CI 红的真因不是"Bun 升版"，是"平台 + 无条件 .bind()"

**当时怎么判断错的**：看到 CI 日志 `bun install v1.5.0` 与 `TypeError: undefined is not an object (evaluating 'fetch.preconnect.bind')` 同屏，就把根因归为"Bun 1.5.0 移除了 `fetch.preconnect`"，并把修法定成"三条 workflow 钉 1.3.14"。这条改动本身没错（CI 不该取 latest），但**不是真因**。

**证据推翻了判断**：钉死 1.3.14 后重跑，CI 日志出现

```
Set up Bun → 1.3.14+0d9b296af
bun install v1.3.14 (0d9b296a)
TypeError: undefined is not an object (evaluating 'fetch.preconnect.bind')
```

同一个 Bun 版本，Windows 本地 `typeof fetch.preconnect === "function"`，Linux runner 上却是 `undefined`。所以变量是**平台**，不是版本。

**真因**：`bun-sidecar/src/tools/research-proxy.ts` 在**模块顶层**写 `{ preconnect: fetch.preconnect.bind(fetch) }`。Linux 上 `fetch.preconnect` 不存在 → 模块加载期抛错 → 任何 import 了 `research-proxy`（`web.ts`、`material-research.ts` 乃至内核）的用例**在 import 阶段就死**，于是后端 189 例成片失败，看着像大面积功能回归。

**修法**：改成条件挂载

```ts
typeof fetch.preconnect === "function" ? { preconnect: fetch.preconnect.bind(fetch) } : {}
```

并用一个没有 `preconnect` 的 fetch 替身实测：模块可正常加载、`researchFetch.preconnect` 为 `undefined` 而不抛错。

**教训（写进下次的判据）**：①"两个变量同时出现"不等于因果，钉死一个变量后复跑才是验证；②跨平台项目里，**平台差异**和版本差异长得一模一样，日志里要专门找 Bun/Node 版本号与平台三要素；③包装有状态的内置 API（`fetch`）时，只能按"能力探测"挂载，不能假设属性存在。

## 8. 口径收紧：多出来的成本是"注水"还是"新增能力"

用户提的判据是：**比上游贵可以，但贵出来的每一份必须买到东西。** 这条判据不能用"我们也有道理"回答，只能用逐字核对回答。结论先给：**没有任何一处是"同一能力写得更啰嗦"。**

核对方法：用 `artifacts/_probe-tool-dump.ts` 从真实请求体里抓出工具表原文（不是读源码猜），与上游包内置工具逐一对照。上游 Pi 的内置工具集在 `pi-coding-agent/examples/**` 里明确写着 `["read", "bash", "edit", "write"]`。

| 项 | 上游 Pi | Maxma | 比值 | 说明 |
|---|---|---|---|---|
| 基础 4 工具 schema（read/bash/edit/write） | 2,841 | 2,836 | **0.998×** | 由上游包提供，CLAUDE.md 禁止改上游源码，本轮零改动 |
| 系统提示词（平台级，不含人格） | 2,714 | 3,145 | **1.16×** | 增量全是随包技能路由（deck/canvas/genui/stickers）与记忆规则 |
| 新增工具 14 个 | 0 | 7,903 | — | 上游没有的动作，不是同一动作的重述 |
| 人格 SOUL（用户自写 `SOUL.饱饱.md`） | 0 | 2,236 | — | 用户自己的文件，删改权在用户 |

### 8.1 基础 4 工具能对齐到 0.998×

`read 684 / bash 543 / edit 1,179 / write 430 = 2,836`，与上游 2,841 差 5 字符（口径四舍五入）。这 4 个工具的描述与参数结构是上游包原样输出——本轮、以及历史上任何一轮都没有改过 `@earendil-works/*`。所以"提示词是上游好几倍"这个判断，在**基础工具维度不成立**：同一件事我们一分钱没多花。

### 8.2 7,903 字符买的是什么

| 工具 | 字符 | 能力类别 | 删掉会丢什么 |
|---|---|---|---|
| grep | 1,107 | 代码检索 | 跨文件定位只能靠 bash 拼 grep，多一轮试错、Windows 下引号与路径转义易错 |
| code_apply_patch | 932 | 批量改码 | 多文件改动要拆成 N 次 edit，长任务轮次成本反而上升 |
| find | 667 | 文件检索 | 同 grep 的理由（按名找文件） |
| merge_memories | 651 | 长期记忆 | 记忆冲突只能堆叠，人物设定会自相矛盾 |
| tool_search | 646 | 渐进披露 | 40+ 场景工具必须常驻（按技能元数据口径约 9.8k tok），这是省钱的那一端 |
| send_meme | 493 | 表情 | 日常对话的情绪表达，属产品本体 |
| search_memories | 492 | 长期记忆 | 想不起"上次说过的偏好"，人格记忆退化成失忆 |
| remember_memory | 482 | 长期记忆 | 无法跨会话沉淀，等于每次重新认识 |
| ls | 472 | 目录浏览 | 同 find |
| web_search | 437 | 联网 | 时效问题只能靠模型记忆，易编造 |
| web_fetch | 394 | 联网 | 搜到链接读不进去 |
| list_rules | 385 | 规则可见 | 用户问"你为什么这么做"时无法自查 |
| submit_plan | 382 | 计划 | 长任务无结构化计划，只剩聊天式排程 |
| code_search | 363 | 语义检索 | 大仓库里按语义找实现只能靠文件名猜 |

这 14 项的共性是：**上游（编码 agent 最小集）不提供的动作**。Maxma 是"陪伴 + 干活"的双面产品，多出来的工具正是第二面的骨架。

### 8.3 唯一真正可质疑的地方

`grep 1,107 + find 667 + ls 472 = 2,246`，与 `bash 543` 在功能上重叠：bash 里 `rg`/`ls` 都能干。这是全表里唯一"可能花了钱没买到新东西"的一段。但删它有代价——bash 拼命令的失败率、Windows 路径转义、输出体积不可控，都会转成"多一轮往返"，而多一轮往返的成本远高于 2,246 字符/轮。所以判定是**保留，但改成数据驱动**：见 8.4。

### 8.4 用数据决定，而不是拍脑袋

本地目前没有工具调用统计（`~/.maxma/session_map.db` 只存 4 条会话摘要，不含工具调用记录），所以本轮**无法**给出"某工具真实使用率"，任何声称的使用率都是编的。可行方案：加一份只落本地、不上报的调用计数（工具名 + 时间 + 会话 id），两周后按"使用次数 ÷ 字符成本"排序，对末位且能用 bash 等价替代的项改 `tool_search` 延迟挂载。这条留作下一轮的第一顺位。

### 8.5 一句话回答

倍数来自两处：**人格 2,236（用户自选的产品本体）+ 新增能力 7,903（上游没有的 14 个动作）**。同能力注水这条路上，能压的已经压到 1.16×，且增量逐段可指到具体失效模式；剩下唯一可疑的 2,246（grep/find/ls）不靠感觉删，等真实调用数据。这就是"贵得有意义"的可核查形态：**每一份增量都能指名它买到的东西，指不出来的那一份，已经进了待验证清单。**


---

## 9. 补盲：技能目录是默认请求里最大的一块「平台增量」（Task#37，2026-12-25）

前面 §6–§8 的抓包都在 `skills_enabled:false` 下测的，而真实桌面会话**默认开启技能**。按默认设置复测（干净随包 bundle、空 home、临时 cwd）：

| 口径 | 修前 | 修后 | 说明 |
|---|---|---|---|
| 随包干净环境系统提示词 | 12,045 | 8,212 | Pi 原生 20 个技能 5 行 XML/条 = 4,923 字符（41%）；紧凑目录 1,409 |
| 本开发机（+30 个 `~/.agents/skills`） | 30,359 | 15,088 | 用户级长描述技能同样被压缩（220 字符从句边界截断） |
| 追加人格提示词（干净模板） | 4,531 | 4,212 | 合并 MAXMA/AGENTS/research/genui/canvas/deck 的重复表述 |

修复方式是官方 `before_agent_start` 钩子 + 自定义 section（`kernel/skills-prompt.ts`），不改 `node_modules`、不删技能、不删工具。修后真实默认请求 8,212 字符里：Pi 自有 ~2,585、用户自选人格/模板 2,137、平台级追加 ~2,075、技能目录 1,409。**平台级追加与上游相比不是倍数**；倍数来自用户自选人格与「随包技能目录 + 14 个新工具」这两块新增能力，其中技能目录的格式开销已压掉 71%，工具描述逐条审过无可删冗余（18 个不变）。
