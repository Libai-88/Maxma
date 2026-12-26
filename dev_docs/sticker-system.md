# Maxma 表情系统

> 基座：`yyh-001/dsh-meme`（MIT，存储格式 0.1.85；L1–L3 混合检索、同义词与曝光衰减移植自上游 v0.2.x 思路，MIT）。本仓为 **vendored source port**，不是 npm 依赖；
> 在线梗图源接入 `liyupi/memecub`（代码 MIT，REST 免 Key 可用）；补充图库市场为 `yyh-001/dsh-meme-packs`。

## 1. 存储模型

一个图库（pack）= 一个目录：

```text
<pack>/
  index.db       # SQLite：path/tag/file_name/caption/keywords/mtime/captioned_at
  manifest.json  # id/name/description/version/count/license/source/...
  memes/<tag>/<file>.{webp,png,jpg,jpeg,gif}
  .dsh-remote.json  # 仅市场安装的 pack：archiveUrl/sha256/lastSync
```

没有全局 `stickers.db`，没有内容寻址 blob。图片原始字节落盘；GIF 不转帧。

| pack id | 位置 | 说明 |
|---|---|---|
| `maxma_builtin` | `<bundle>/config/stickers` | 旧中文分类目录原地转为 pack；图片不移动，`path` 仍是 `开心/a.webp` |
| `dsh-meme-user` | `<data>/stickers/packs/dsh-meme-user` | 上传/学图/收藏；市场更新不会碰它 |
| `maxma_legacy_custom` | `<data>/stickers/packs/maxma_legacy_custom` | 旧 `data/config/stickers/custom` 的副本，`path=custom/<file>` |
| 市场 pack | `<data>/stickers/packs/<id>` | 带 `.dsh-remote.json`，可整目录删除/更新 |
| `maxma_online_cache` | `<data>/stickers/packs/maxma_online_cache` | 在线搜图自动落盘缓存库（含 `.online-cache.json` 缓存元数据与 `ATTRIBUTION.md` 来源/许可记录），首次入库自动加入 `settings.enabledPacks`，之后离线可搜 |

检索与在线共享纯逻辑在 `bun-shared/dsh-meme/`：`search-hybrid.ts`（L1–L3 混合检索、softmax 无放回多样性采样、`ExposureTracker` 曝光追踪）、`synonyms.ts`（同义词组、`SCENE_BRIDGES` 场景桥与中文黑话桥）、`denoise.ts`（高频模板词剔除）、`candidate-ledger.ts`（`send_meme` 工具候选账本，原子 tmp+rename 写 `<data>/stickers/candidate-ledger.json`）、`online.ts`（memecub 搜索、每日额度、安全校验、去重落盘缓存飞轮）。

内置索引由 `scripts/build-sticker-pack.ts` 生成：`bun run scripts/build-sticker-pack.ts`。构建器读取 `config/stickers/captions.json` 的 328 条离线语义标注；`captions.json` 比 `index.db` 新时自动重建。便携构建在复制 `config/stickers` 前强制重建，避免旧 `index.db` 进包。索引已存在时构建器在同一个 SQLite 文件里 `DELETE + INSERT` 复用文件，避免 Windows 上 `close()` 后立即 `rm` 的 `EBUSY`；只有文件缺失/损坏才删除重建。

## 2. HTTP 路由

### 新接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/stickers/index?packId=all&tag=&q=&limit=` | 聚合索引；默认 limit 2000 |
| GET | `/api/stickers/file/:packId/*` | 图片；`ETag` + 24h 缓存；必须命中索引。相对路径从已解码的 `c.req.path` 截取（Hono 不暴露 `*` 参数），中文目录才能命中 |
| GET | `/api/stickers/packs` | 图库列表 + 启用/当前 |
| GET/POST | `/api/stickers/settings` | 设置；白名单字段 |
| PATCH | `/api/stickers/packs/:id` | `{enabled:boolean}` |
| POST | `/api/stickers/packs/:id/activate` | 设为当前 |
| POST | `/api/stickers/packs/:id/scan` | 扫描新增/清理失效 |
| POST | `/api/stickers/upload` | multipart：`file/tag/caption/keywords` |
| POST | `/api/stickers/memes/update` | 改 tag/caption/keywords，只改索引 |
| DELETE | `/api/stickers/memes?packId=&path=` | 删单图 + 索引行 |
| GET | `/api/stickers/market?refresh=1` | 市场目录 + 安装状态 |
| POST | `/api/stickers/market/install` | `{id}`（或手填 `archiveUrl/sha256`） |
| POST | `/api/stickers/market/update` | 同上，用于已安装条目 |
| POST | `/api/stickers/packs/install` | 兼容入口，语义同上 |
| POST | `/api/stickers/packs/import` | multipart ZIP 导入 |
| POST | `/api/stickers/resolve` | 统一批量解析标记：`{tokens, online?}` → 每 token `{found, packId, path, url, caption, ...}` |
| GET | `/api/stickers/online/status` | 在线模式、额度 `{budget, used, remaining, date}`、缓存张数、是否已配 Key（不回传明文 Key） |
| GET | `/api/stickers/online/search?q=&limit=` | 手动在线搜图（返回 memecub 结果与本地缓存状态；`onlineMode==='local'` 拒绝） |
| POST | `/api/stickers/online/import` | 把选中的在线图下载落盘进 `maxma_online_cache`（同 URL 命中已有缓存返回 `cachedLocal:true` 并复用原路径） |
| GET | `/api/stickers/packs/:id/export` | ZIP 下载；保留 index/manifest/图片 |
| DELETE | `/api/stickers/packs/:id` | 只删带 `.dsh-remote.json` 的市场 pack |
| POST | `/api/stickers/packs/:id/delete` | 同上（旧客户端别名） |
| GET | `/api/stickers/health` | pack 计数 + migration 状态 |

### 旧兼容

`/api/stickers`（categories + packs）、`/legacy/index`、`/random/:category`、`/:category/:filename`、
`/favorites`、`/recent`、`/custom`、`/usage`、`/skip`、`/recommendations` 保留。
旧图片 URL 解析为 `maxma_builtin/<category>/<file>` 或 `maxma_legacy_custom/custom/<file>`。

管理接口必须 Token；`GET/HEAD` 图片和 `random/:category` 才免 Token。旧两段路由用保留前缀集合防止把 `packs/settings/market` 当分类泄露。

## 3. Agent 工具、混合检索与 Token 开关

### 3.1 工具面与开关（`promptEnabled`）

`promptEnabled`（默认 `true`）是「AI 主动发表情总开关」，在侧车同时控制工具注册与提示词注入：

- **关闭（0 Token 注入纯手动模式）**：`buildPiCustomTools`（`kernel/tools.ts` 经 `isStickerAiEnabled()` 判断）**完全不注册** `send_meme`/`meme_list`/`meme_manage`——既不进默认活动工具 schema，也不进 `tool_search` 的 `getToolDefinition` 目录；`stickerPrompt` 返回 `""`（0 专属提示词），`capabilitiesBlock` 的 deferred 名单同步剔除 `meme_list,meme_manage`；`runSendMeme` 防御性返回 `details:{ok:false, disabled:true}`；后端 `/api/stickers/resolve` 的 `allowOnline` 强制为 `false`（模型正文若仍出现标记，只做本地离线解析，**0 外部请求、0 自动下载**）。
- **开启（默认极省 Token 档）**：
  - `stickerPrompt` 压成一段极省文本（实测正文约 47 字，含档位短语与分隔预算 ≤70 字符）：`## 表情` + `直写[表情: 摸鱼中]等短语（[表情: 开心]会轮换），勿写路径；${gearHint}。`（`gearHint`：`off`→`仅点名时发`、`always`→`每轮最多1个`、`active`→`气氛到位多发`、默认→`严肃话题少发`）。教模型**直接写内联 `[表情: 短语]`** 交给本地解析器出图，不再引导「先调 send_meme 抄候选描述」，省掉一次工具往返带来的整轮输入重发 + 工具结果输出 Token（这才是大头）。保留字面量 `[表情: 开心]` 契约。
  - `send_meme` 是唯一常驻（非 deferred）的表情工具，description 精简为「按语境找表情包，把返回的 [表情: 描述] 写进回复。」，`parameters` 只含短描述（`tag`「情绪标签」、`query`「场景短语，如摸鱼」、`limit`），实测 `{name,description,parameters}` JSON 为 **261 字符**。它走 `searchLocalHybrid`（L1–L3 跨库混合检索 + 温度多样性采样）→ 本地无好图且允许在线时走 memecub 在线搜图与落盘缓存；返回 `details.ok`（未命中 `ok:false`，不乱塞图），候选展示时写 `sendExposure` 曝光并记录候选账本 `recordToolCandidates`。
  - `meme_list` 与 `meme_manage` 在 `capability-registry.ts` 标 `deferred:true`（不进默认常驻工具 schema，仅由 `tool_search` 按需加载，`kernel-bridge.test.ts` 锁定该契约）。`meme_update` 与 `learn_meme` 是 `meme_manage` 的 action。
- **Token 预算实测（`scripts/token-budget-probe.mjs`）**：`tool.totalChars` 由 4876 降至 **4738**，`systemPrompt.chars` 由 4205 降至 **4116**，已用 `scripts/check-token-budget.mjs --write` 收紧基线。独立同环境 A/B（同一 `dataDir` 切换 `promptEnabled`）实测：关闭相比开启，系统提示词再少 **70 字符**（表情段及分隔 + deferred 名单中的 `,meme_list,meme_manage`），常驻工具 schema 再少 **261 字符**（`send_meme`），合计每轮减少 **331 字符** 表情专属上下文注入。
- **生效边界（诚实口径）**：侧车 `customTools` 与 `appendSystemPromptOverride` 只在 `createMaxmaSession` 建会话时装配一次。刻意**不做每轮动态切换**，否则会打穿 KV 前缀缓存导致缓存未命中按全价计费（反而更贵）。因此开关**在新开会话/重开会话后生效**（设置本身立即持久化到 `<data>/stickers/settings.json`）。用户自选人格文件（如 `SOUL.饱饱.md` 中自带的「表情包按气氛穿插」台词）属于用户人格设定，不强行篡改；模型自发写几个 `[表情:…]` 字只产生极少输出 token 且本地直接出图，不调用工具。
- **手动与在线图片来源互不烧模型 Token**：
  - 手动表情选择器插入标记、手动在线搜图与气泡内出图**任何开关状态下都不消耗模型 Token**。选择器「在线搜图」只消耗 memecub 搜索额度；`onlineMode:'local'`（纯离线）时选择器隐藏在线 tab。
  - `onlineMode`（`local` 纯离线 / `hybrid` 离线+在线（默认）/ `online` 优先在线）只是**图片来源策略**，不额外增加模型 Token。`StickerSettings` 新增可选字段 `onlineApiKey`（默认空，免 Key 可用）、`onlineDailyBudget`（默认 0=自动：免 Key 保守 18 次/天，配 Key 默认 150 次/天）。
- `get_sticker`：保留旧分类语义，仅扫描旧 `config/stickers`；不进系统提示词。

### 3.2 混合检索与「真人感」来源

- **L1–L3 混合检索（`search-hybrid.ts`）**：多字段 BM25 式加权（`caption:3.0, ocrText:2.6, fileName:2.5, useWhen:2.2, keywords:1.5, tag:0.8`）+ dis_max + IDF 逆文档频率 + `synonyms.ts` 同义词扩展（权重 0.55，含场景桥 `SCENE_BRIDGES` 与中文黑话桥如「蚌埠住了」映射笑梗/无语语境）+ `denoise.ts` 高频模板词降噪 + 2-gram 软回退；`sampleWithDiversity` 用温度 0.28 softmax 无放回采样并做跨库多样性，`ExposureTracker` 追踪曝光衰减冷门图/防连发同图。质量门要求 `directHits>0 || synonymHits>0 || bestPerToken>=1.5`（`LexicalHit.synonymHits` 字段让「关键词同义词桥接」得分约 0.825 的词不被误杀）。
- **统一解析链（`bun-backend/src/stickers/resolve.ts` `resolveStickerTokens`）**：① 精确 `packId/rel`（含 `memes/...` 相对路径）直解 → ② `onlineMode==='online'` 且非纯情绪词优先在线 → ③ `candidate-ledger.json` 工具候选账本消歧（同名 caption 找到模型看到的那一张）→ ④ caption 精确匹配（避开近期已发）→ ⑤ 本地 L1–L3 混合检索（过质量门）→ ⑥ `allowOnline` 时 memecub 在线搜并下载落盘进 `maxma_online_cache` → ⑦ 仅已知纯情绪词给同桶非近期兜底；完全未知短语离线返回 `found:false`，不乱塞 daily 图。实测 `开心` 连抽 6 次返回 6 张不同图。

### 3.3 在线源（memecub）安全、额度与缓存飞轮

- 接口 `https://memecub.com/api/v1/search`（JSON 顶层键为 **`data` 数组**）；可选 Bearer API Key；CDN 图片域 `gpic.code-nav.cn`。
- 额度：24h 正缓存 / 15min 负缓存命中不扣当日额度；缓存未命中先预扣 `usage.searches` 并原子写盘再发请求，防并发超扣；记录于 `.online-cache.json`。
- 内容与网络安全：过滤 `profane===true`；图片请求仅 HTTPS、空端口或 443、无 userinfo，主机白名单 `code-nav.cn`/`.code-nav.cn`/`memecub.com`/`.memecub.com`；手动跟随重定向 ≤2 跳且每跳重新校验白名单；`dns.lookup` 要求全部解析结果为公网 IP（结果缓存 5 分钟，`skipDnsCheck:true` 仅供单测）；下载上限 8MB；校验 PNG/JPG/GIF/WebP 魔数与图片尺寸 ≤4096。`license.code==='web'` 的条目 `commercial_use:false`，因此缓存包写 `ATTRIBUTION.md` 记录来源 URL 与许可字段供核对。
- 飞轮：首次下载落盘调用 `noteOnlinePackIndexed()` 失效本地 store 缓存，并把 `maxma_online_cache` 并入 `settings.enabledPacks`——在线梗图从此作为本地离线图参与 L1–L3 检索与手动选择。

### 3.4 前端选择、流式解析与气泡渲染

- **协议双格式兼容**：模型正文写半角 `[表情: 短语]` 或 `<sticker:...>`；选择器点击插入**精确路径标记** `[表情: packId/rel]`（兼容官方驱动 `[表情:` 计数断言与 TTS 剥离正则），`stickerUtils` 与后端 `/resolve` 顶部对精确路径快路径直解，彻底避免「点 A 发 B」。图片 URL 统一由 `stickerImageSrc(meme)` 拼 `/api/stickers/file/<encPackId>/<encRel>`（修复含斜杠 `path` 的三段路径被旧组件当 category 拼错 404）。
- **流式原位解析（`web/src/utils/stickerTurnSync.ts`）**：`scheduleTurnStickerResolve(turn, sid, force)` 150ms 节流，只在当前 `turn.finalAnswer` 上按正则原位替换已解析 marker（不再用异步旧快照覆盖新流入 token），有变化才触发 store `touch` 与 `flushPersistTurns`；`turnEvents.ts` 的 token 事件与 `done` 共用该入口。
- **行内与独立行分流（`Sticker.tsx` / `StickerRichText.tsx`）**：`Sticker` 新增可选 `size?: 'large' | 'inline'`（默认 `'large'` 96px，保持公共默认值不变）；`StickerRichText` 计算 token 所在行 `prevTail`/`nextHead`：独占整行用 `<span className="block w-fit py-1">` 包 `large`，夹在句中则用 `size="inline"`（`h-8` 32px 高、`w-auto`、`max-w-12`、`verticalAlign:-0.35em`）紧贴文字，避免 96px 大图把「再送你一个」拦腰拆断句。保留 `resolveStickerToken` 导出与 `web/tests/stickerProtocol.test.ts` 断言。
- **选择器（`StickerPicker.tsx`）**：
  - 紧凑三行 chrome：搜索行（自动聚焦 `input[aria-label="搜索表情"]`）；本地/在线 tab 行（右侧显示 `今日剩余 X/Y 次`，`onlineMode==='local'` 隐藏在线 tab）；图库 `<select aria-label="选择图库">` + 单行横滑中文情绪标签（`MOOD_LABELS` happy→开心 等，中文键值与 `bun-shared/sticker-moods.ts` 由 `sticker-moods.test.ts` 锁定一致，前端不 import `bun-shared`）。
  - 视口自动翻转定位：`useLayoutEffect` 以定位父容器（输入器上方容器）`getBoundingClientRect()` 计算上下可用空间（上方 <380 且下方更大则向下弹，否则向上弹），根容器 inline `maxHeight` 夹在 `220–440`，结果网格 `min-h-0 flex-1 overflow-y-auto` 内部滚动——修复空会话 hero 居中时向上弹到 `top≈-198px` 遮挡顶栏「关闭会话」按钮、导致真实触控点击失败的问题。
  - 键盘契约：本地表情按钮显式 `onKeyDown` 处理 Enter/Space（`e.nativeEvent.isComposing || e.keyCode === 229` 直接忽略）——既让 Electron `sendInputEvent` 下 Enter 可靠插入，也防止中文输入法候选窗按回车误发表情。侧向预览 `sideRight` 时贴右侧不遮搜索框。空态无英文 tag/热词墙，热词仅留在在线 tab 空态。
- **管理面板（`StickerManagerDialog.tsx`）**：标题 `表情图库管理`，顶部显眼「AI 主动发表情」Switch（`aria-label="AI 主动发表情开关"`，`aria-checked` 可测）+「极省 Token 档」/「0 Token 注入 · 纯手动」徽标 + 一键预设「一键 0 Token 纯手动」（`promptEnabled:false, onlineMode:'local'`）与「恢复极省混合模式」（`promptEnabled:true, onlineMode:'hybrid'`）+ KV 前缀缓存生效说明。下方「表情来源模式（不增加模型 Token）」三模式按钮、memecub Key/额度配置、图库列表、市场（打开自动加载；preview 优先改写 `cdn.jsdelivr.net/gh/<owner>/<repo>@<branch>/<path>` 规避本机 `raw.githubusercontent.com` 503，失败回退原 raw URL 再回首字占位；「一键推荐图库」`RECOMMENDED_PACK_IDS`）与底部「发送与显示」（不再重复 `promptEnabled` Switch，`sendGear` 在 AI 关闭时禁用）。布局全部 `grid-cols-[minmax(0,1fr)]` + `min-w-0` 防 Grid 默认 auto 轨道被 nowrap 文本撑破，只保留外层 `max-h-[65vh]` 单一纵向滚动。

## 4. 市场与 ZIP

默认目录源（`auto`）：

```text
https://raw.githubusercontent.com/yyh-001/dsh-meme-packs/main/catalog.json
https://cdn.jsdelivr.net/gh/yyh-001/dsh-meme-packs@main/catalog.json
https://raw.githubusercontent.com/yyh-001/dsh-meme/main/docs/remote-packs.json
https://cdn.jsdelivr.net/gh/yyh-001/dsh-meme@main/docs/remote-packs.json
```

`official` = GitHub raw；`mirror` = `ghfast.top/gh-proxy.com/ghproxy.net`；自定义 = HTTPS URL。
不接 Giphy/Tenor、不需要 Key、**不会自动安装**，必须用户点安装。

默认目录源的 `docs/remote-packs.json` 是空占位，`fetchMarketCatalog` 会把空目录当作失败而不是成功候选，避免竞速先返回 `packs=0` 掩盖有内容的 catalog。目录条目透传 `license/homepage`，市场行显示许可证；缺失时显示「许可证未声明」，不把它当成已审核。有 `homepage` 的条目显示可点击「来源」，缺来源的条目明确显示「来源未提供」；`openExternal` 只放行 http/https/mailto 等安全协议。市场行下方固定提示：许可证与来源由目录声明，安装前请自行核对授权范围，应用不会执行图库内脚本。

许可证/来源审计：

```powershell
bun scripts/audit-sticker-licenses.ts           # 只报告
bun scripts/audit-sticker-licenses.ts --strict  # 缺 license/重复 id/坏 sha256 时 exit 1
bun scripts/audit-sticker-licenses.ts --json
```

审计只证明字段存在、格式合法、id 不重复，**不能证明第三方授权真实有效**；真正的版权审核仍需项目 owner 人工确认。

安装流程：ZIP → SHA-256（必填）→ 解压校验 → stage/bak → rename → 写 `.dsh-remote.json` → 启用 pack。
失败时旧 pack 不动；Windows SQLite 句柄用 50ms×100 重试 rename/remove；校验 index.db 时复制到系统临时目录，避免 stage 内句柄导致 `EPERM`。

ZIP 边界：≤200MB、解压≤300MB、条目≤5000、压缩比≤100、拒绝加密/符号链接/重复条目/路径越界/非图片扩展名。
归档主机白名单：GitHub raw/release、jsDelivr 家族、jsdmirror、三个镜像前缀；只 HTTPS、443、拒绝 IP/私网/回环；手动重定向最多 5 跳，每跳重新校验。

## 5. 迁移与回滚

`runStickerMigration()` 在首次 init 时执行（幂等，marker：`<data>/stickers/migration.json`）：

1. 备份旧 custom 与三个 YAML 到 `<data>/stickers/backup/<timestamp>/`。
2. 旧 custom → `maxma_legacy_custom`（复制，不删原文件）。
3. 旧 favorites YAML → `dsh-meme-user` 图片 + 索引行。
4. 旧 recent YAML → `recent.json`（仅当新文件不存在）。
5. 对账：内置/custom 行数 vs 图片数，旧 URL 抽样 200。
6. 失败只写 `errors`，旧 YAML/custom 原文件保留；不阻断启动。

回滚开关：`MAXMA_STICKER_ENGINE=legacy`。此时 server 挂载旧 YAML/custom 路由 + 旧 `index/random/图片` shim，不加载新 `createStickerRoutes()`。默认为 dsh（未设置即新系统）。回滚不需要删除任何新 pack；旧数据从未被移动。

## 6. 边界与已知限制

- 内置 328 张图已全部写入离线语义 caption（`config/stickers/captions.json`，328/328），
  `[表情: 描述]`、关键词搜图和 `send_meme` 候选描述使用这些数据。生成与校验见
  `dev_docs/sticker-captions.md`；这是离线人工+视觉标注，不是运行时视觉模型。
- `learn_meme` 不内置视觉识图；Maxma 当前输入以文本 + 文件路径为主，不能假设所有
  模型支持图片。需要语义 captions 时由调用方传 `caption/keywords`；新增内置图不会自动
  获得语义描述。
- 市场包是第三方内容；市场行显示目录的 `license`/`homepage`，图库行显示 manifest
  的 `license`，缺失时明确写「许可证未声明/来源未提供」；页面提示授权需自行核对。
  `scripts/audit-sticker-licenses.ts --strict` 只做字段级审计，不替代版权审核。
  `personal`/`noncommercial-fan` 是否可用于你的场景需 owner 自行判断，安装器不替用户
  做法律结论。
- `packId=all` 全量返回，未做分页；默认 limit 2000。
- 真实 UI e2e 已覆盖：焦点进入搜索框、Tab 不逃逸、Escape 关闭并归还焦点、CDP 单点触控、键盘 Enter、CDP 双指捏合、Chromium IME 组合输入、管理面板真实可见、桌面深/浅色 + 768px 窄窗共 6 张像素基线（`artifacts/visual/sticker-baseline/`，通过 `--update-baseline` 生成，2% 阈值）。仍不覆盖真机触屏硬件、系统级中文输入法候选窗、跨平台字体差异。
- 视觉基线是**产品回归基线**，不是设计稿验收；仓库没有外部设计稿，当前 UI 作为
  设计基线。最低支持窗口宽度 768px；390px 手机宽度不属于当前桌面应用的支持范围。
- 离线：市场目录不可达时返回 `ok:false + warning`，不抛异常；本地内置/用户图库索引仍可读（`tests/stickers-market.test.ts`）。
- 已做桌面便携 smoke 和 Web 便携包 smoke；`MAXMA_STICKER_ENGINE=legacy` 的完整 `createApp()` 服务装配由 `tests/stickers-legacy-server.test.ts` 覆盖。

## 7. 测试入口

```powershell
cd bun-backend; bun test; bun x tsc --noEmit
cd bun-sidecar; bun test; bun x tsc --noEmit
cd web; npx tsc --noEmit; bun test; npm run build; npm run lint; npm run lint:colors; npm run lint:spacing
cd ..; node scripts/check-file-size-budget.mjs; node scripts/check-type-budget.mjs
node scripts/check-no-purple.mjs; node scripts/check-contrast.mjs; node scripts/check-accent-text.mjs
bun scripts/check-token-budget.mjs          # 基线收紧才用 --write，绝不因超支而抬基线
bun scripts/verify-ui-stickers.mjs          # 更新本地像素基线加 --update-baseline（仅确认视觉改动属预期后）
bun scripts/audit-sticker-licenses.ts --strict
```

专项测试文件：
- `bun-shared` / 侧车：`sticker-hybrid-search.test.ts`（混合检索/多样性/黑话桥）、`sticker-online-cache.test.ts`（缓存额度与安全校验）、`stickers-send-online.test.ts`（`send_meme` 在线兜底）、`sticker-ai-toggle.test.ts`（0 Token 开关工具零注册/零提示词/极省字符断言）。
- 后端：`stickers-resolve-online.test.ts`（统一解析链/在线额度设置路由）、`stickers-ai-toggle.test.ts`（`promptEnabled:false` 时 `/resolve` 0 外部请求且本地仍可解）。
- 前端：`tests/stickerProtocol.test.ts`（含 `packId/rel` 精确标记解析）、官方 `scripts/verify-ui-stickers.mjs` + `scripts/_ui-sticker-driver.cjs` 真实 Electron 驱动（焦点/Tab/Escape、≥4 图加载、触控插入、Enter 插入、双指捏合、IME 组合输入、管理面板、dark/light/narrow 像素回归，2% 阈值）。

最近一轮实测：侧车 `bun test` **838 pass / 0 fail**（1 项 POSIX 权限用例按平台跳过）、后端 **845 pass / 0 fail**、前端 **813 pass / 0 fail**，三端 `tsc --noEmit` 全 0，上述守卫全 0，`verify-ui-stickers.mjs` 严格像素回归 exit 0。真实 memecub 端到端另在临时 `MAXMA_DATA_DIR` 下实测通过（搜索 ~467ms HTTP 200、落盘 GIF/JPG 200、二次导入去重、`maxma_online_cache` 自动进启用图库、气泡与在线 tab 真实出图，`consoleErrors=[]`）。
