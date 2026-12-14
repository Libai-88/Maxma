# Maxma × pi 继承度审计（2026-12-13）

## 0. 结论

**Maxma 不是“完美继承 pi”，而是“pi 内核 + Maxma 外壳”的高完成度移植。**

- **主干已经接上**：`AgentSession`、`SessionManager`、JSONL 会话、恢复/分叉/树/标签、压缩、重试、steer/follow-up、取消、模型运行时、自定义 provider、扩展加载、技能/提示词、MCP 官方扩展、自定义工具适配，都有真实代码路径。
- **但外围能力仍是“部分继承”**：工具发现、MCP 认证、扩展命令/消息渲染、项目信任、提示控制面五块没有完整对齐；设置默认值/枚举和工具目录还存在“界面与引擎不一致”。
- **最严重的问题不是功能缺失，而是安全边界**：项目 `.pi/extensions` 会在没有信任确认的情况下执行；pi 自己的 `defaultProjectTrust: "never"` 也会被忽略。扩展拥有 sidecar 进程权限，这是可执行代码边界问题，不是普通提示词注入。

如果只用一句话概括：**Maxma 已经把 pi 的“骨架”接上了，但还没有把 pi 的“神经末梢”和“安全闸门”接完。**

> 执行更新（2026-12-13）：W0a 项目信任闸门与 W0b 信任存储/UI 已实现，原始审计证据保留在下方；修复记录见第 17 节。P0 的 `defaultProjectTrust:"never"` 被忽略、项目扩展未确认即执行、项目 `.agents/skills` 绕过信任三条已经关闭。

---

## 1. 审计口径

“完美继承”按五条判：

1. **同一语义源**：优先使用 pi 官方 API/类型/配置，而不是在宿主侧重写一套近似实现。
2. **同一能力面**：pi 会话里模型能看到的工具、命令、消息、MCP 工具/资源，Maxma 里也要能看到或用得到。
3. **同一安全边界**：项目信任、路径策略、审批门、扩展加载顺序不能因为换宿主而失效。
4. **同一默认值/枚举**：设置面板的默认值、合法值、生效时机要和引擎一致。
5. **宿主专属 UI 不算缺口**：TUI 主题、终端图片渲染、键盘快捷键、全屏模式、`doubleEscapeAction` 等是 pi CLI 的宿主形态，Maxma 有自己的 Web/Electron UI，不要求逐项复刻。

审计方法：

- 静态：逐文件读 Maxma 的 kernel/bridge/backend/web 链路，对照 `pi-coding-agent@1.5.0` 的 `d.ts` 与 `docs/`。
- 动态：在隔离临时项目 `D:\Temp\maxma-trust-probe` 里跑真实 Bun 探针；不污染用户真实 `agentDir`，不改产品代码。
- 基线：`main` / `release/v2.8.12` / tag `v2.8.12` 均指向 `ced3313b7899ec0b0e2a1cfcc37ebd77dbd8fb4`；v2.8.12 回归为 backend 638 pass、sidecar 417 pass、web 309 pass，三端 `tsc` 0 错。
- 证据：`dev_docs/validation/2026-12-13/pi-inheritance-audit/trust-probe.log`、`queue-mode-probe.log`、`tool-surface-probe.log`。

---

## 2. 继承度矩阵

> 下表是**审计时基线**，保留用于对照；本轮 W0–W6 的实际修复/剩余边界以 §18 为准。

| 域 | 状态 | 已继承 | 主要缺口 |
|---|---|---|---|
| 会话内核 | ✅ 基本完整 | `createAgentSession`、`SessionManager`、JSONL、恢复、分叉、树、标签、压缩、重试、steer/follow-up、取消、`agent_settled → done` | `get_entries` 增量游标、`clone`、`clear_queue` 未接；历史重建有损 |
| 工具系统 | ◐ 部分 | 7 个内置工具、20+ 自定义工具、扩展工具、嵌套 `parentToolCallId`、`tool_execution_*` 事件 | `tool_search` 完全缺失；`codemode` 只在有 MCP 时装配；自定义工具丢掉 `signal/onUpdate/ctx`；所有工具默认全激活 |
| MCP | ◐ 部分 | stdio / streamable-http、官方 `createMcpExtension`、`codemode`、allow/block → `direct/hidden` | 自定义 YAML `loadConfig` 整体替换 pi 的 `mcp.json` 发现；OAuth/`auth`/`description`/`deferred`/`autoEnableCodemode` 未继承；`reload_mcp_for_session` 是 noop；`discovered_mcp` 恒为 `[]` |
| 模型与鉴权 | ◐ 部分 | `ModelRuntime`、`models.json`、自定义 provider、运行时 API key、思维档位枚举、usage/cost、虚拟模型 `routedModel` | `ModelRuntime.login/logout` 零调用；Web 端没有 pi 的订阅账号/OAuth 登录入口；`temperature` 完全丢弃，`max_tokens` 只影响自定义 provider 注册、不能逐轮控制 |
| 扩展体系 | ◐ 部分 | 扩展加载、禁用清单、扩展市场、`uiContext` 的 `confirm/select/input/editor/notify` | 扩展命令、`messageRenderers`、`entryRenderers`、`toolRenderers`、`flags` 没有进入 Maxma 的发现/渲染链路；`commandContextActions` 未绑定；项目扩展绕过信任 |
| 技能与提示 | ◐ 部分 | `DefaultResourceLoader` 扫描技能、prompt templates；`/api/skills/discovered`；`appendSystemPrompt` 人设 | 没有 `get_commands`，斜杠菜单只列 10 条硬编码 + prompt templates，看不到扩展命令和 `/skill:<name>`；技能发现根目录与会话根目录不保证一致 |
| 安全边界 | ❌ 未继承 | Maxma 自己的 blocker/path-policy/approval/audit 内联扩展是真实生效的 | pi 的项目信任闸门没有接：`.pi/extensions` 未确认即执行；`defaultProjectTrust: "never"` 被忽略；项目 `.agents/skills` 即使 `resolveProjectTrust=false` 仍加载 |
| 设置契约 | ◐ 部分 | `pi-contract.ts` 的键登记 + 边界测试；`settings-global.ts` 持久化；`tool_availability` 三态 | 默认值/枚举与 pi 漂移（`steeringMode`、`followUpMode`、`retry`）；`applyOverrides` 在 `createAgentSession` 之后才执行；`set_settings` 不调用 `syncQueueModesFromSettings` |
| 可观测性/导出 | ✅ 基本完整 | `get_session_stats`、context usage、usage/cost、HTML/JSONL 导出、`context_edit`、checkpoint | `discovered_mcp` 恒空；能力页工具目录是静态表，和真实会话工具面不一致 |

状态说明：✅ = 主干完整；◐ = 已接主路径但有实质缺口；❌ = 关键边界未接；N/A = 宿主专属、不计入缺口。

---

## 3. P0：项目信任边界被绕过

### 3.1 事实

`bun-sidecar/src/kernel/pi-session.ts:209` 和 `:288` 都调用了：

```ts
await resourceLoader.reload();
```

没有传 `resolveProjectTrust`。

pi 的 `DefaultResourceLoader.reload()` 只有在传入该回调时才解析项目信任：

- `dist/core/resource-loader.d.ts:24-28`：

```ts
export interface ResourceLoaderReloadOptions {
    resolveProjectTrust?: (input: {
        extensionsResult: LoadExtensionsResult;
    }) => Promise<boolean>;
}
```

- `dist/core/settings-manager.js:238`：`projectTrusted` 缺省值是 `true`。
- `docs/security.md:75-82`：RPC 模式不能弹信任提示；`defaultProjectTrust: "ask"` 或 `"never"` 应 **跳过**受保护项目资源，只有 `"always"` 才加载。

Maxma 现在的实际效果等于 `always`，而且连 pi 自己的 `defaultProjectTrust: "never"` 都不看。

### 3.2 实测证据

临时项目 `D:\Temp\maxma-trust-probe`，项目扩展 `.pi/extensions/probe.js` 顶层写 `loaded.marker`。

```text
== DefaultResourceLoader metadata ==
{
  "keys": ["path","resolvedPath","sourceInfo","handlers","tools","messageRenderers","entryRenderers","commands","flags","shortcuts"],
  "first": { "path": "D:\\Temp\\maxma-trust-probe\\.pi\\extensions\\probe.js" },
  "projectTrusted": true
}

== createMaxmaSession ==
created 01a26d7e-d2fb-70c3-a52e-6b56683f193c
marker_exists=True
loaded
```

更严重的是，即使把 pi 的全局设置写成 `{"defaultProjectTrust":"never"}`，仍然加载：

```json
{"projectTrusted":true,"extensionCount":1,"defaultProjectTrust":"never"}
marker_exists=True
```

对照组：显式传 `resolveProjectTrust: async () => false` 后：

```json
{"projectTrusted":false,"extensionCount":0,"errors":[]}
marker_exists=False
```

说明 **闸门本身是有效的，Maxma 只是没有接**。

### 3.3 影响

- 用户打开/克隆一个包含 `.pi/extensions/*.js` 的仓库，扩展代码会在 sidecar 进程里执行。扩展可以读写文件、发网络请求、调用工具，权限就是进程权限。
- 项目 `.pi/settings.json`、`.pi/skills`、`.pi/prompts` 也会随信任状态加载；这不只是“代码执行”，还包括系统提示词和技能注入。
- `bun-backend/src/routes/capabilities.ts:217` 的文案写着“项目 `.pi` 目录……（需项目信任）”，与真实行为直接矛盾。
- `disabled_extensions` 只对 `<agentDir>/extensions` 下的用户扩展生效；项目扩展在 UI 里通常显示为 `scope: "other"`，不可禁用。`extensionsOverride` 也是在模块 import 之后才过滤，顶层副作用已经发生。

### 3.4 第二个洞：项目 `.agents/skills` 绕过信任

`bun-sidecar/src/kernel/skills.ts:26-33`：

```ts
export function maxmaSkillPaths(cwd: string, enabled = true): string[] {
  if (!enabled) return [];
  return [...new Set([
    path.join(cwd, ".agents", "skills"),
    path.join(os.homedir(), ".agents", "skills"),
    bundledSkillsRoot(),
  ])];
}
```

`pi-session.ts:158-159` 把它作为 `additionalSkillPaths` 无条件传给 `DefaultResourceLoader`。`additionalSkillPaths` 是宿主显式路径，不经过 pi 的项目信任判断。

实测：即使 `resolveProjectTrust: false`，项目 `.agents/skills/trust-probe-skill/SKILL.md` 仍然被加载：

```json
{
  "projectTrusted": false,
  "skills": [
    {
      "name": "trust-probe-skill",
      "source": "local",
      "file": "D:\\Temp\\maxma-trust-probe\\.agents\\skills\\trust-probe-skill\\SKILL.md"
    }
  ]
}
```

影响：恶意仓库可以通过 `.agents/skills` 注入“技能说明”，诱导模型读取/外发工作区内容；虽然不如扩展代码执行直接，但仍是信任边界失效。**修项目信任时必须同时把 `cwd/.agents/skills` 纳入项目路径判定，不能只给 `reload()` 加回调。**

### 3.5 建议修复

1. `buildResourceLoader` 增加 `projectTrusted` / `resolveProjectTrust` 选项；两个 `reload()` 调用都传入。
2. RPC/非交互模式的默认值按 pi 语义处理：`always → true`；`ask`/`never → false`。`ask` 不要静默当成 `always`。
3. 新增项目信任存储（建议复用 `<agentDir>/trust.json` 的语义，或 Maxma 自己的 `project_trust.json`），前端提供“仅本次 / 始终信任 / 拒绝”的确认。
4. 把 `maxmaSkillPaths(cwd)` 拆成“用户/随包路径”和“项目路径”；项目路径只在信任时加入 `additionalSkillPaths`。
5. 增加回归测试：
   - 项目 `.pi/extensions` 在未信任时不执行（用临时 marker 文件断言）。
   - `defaultProjectTrust:"never"` 时不加载。
   - 项目 `.agents/skills` 在未信任时不进入 `loader.getSkills()`。
   - 信任后重新加载，扩展/技能出现。

**这是需要产品拍板的默认策略：安全默认应当是“拒绝”，再让用户显式信任，而不是“默认全开”。**

---

## 4. P1：工具发现没有继承

### 4.1 事实

`bun-sidecar/src/kernel/pi-session.ts:120-135`：

```ts
if (opts.mcpServers && opts.mcpServers.length > 0) {
  extensionFactories.push(createCodemodeExtension());
  extensionFactories.push(
    createMcpExtension({ loadConfig: () => ({ servers, errors: [] }) }),
  );
}
```

只有存在 MCP 时才加 `codemode`；全仓没有 `createToolSearchExtension`，也没有 `tool_search` 的注册/激活路径。

pi 的 `docs/sdk.md:116` 写得很明确：

> The CLI loads `codemode`, `tool_search`, and MCP as built-in extensions. SDK sessions do not; add `createCodemodeExtension()`, `createToolSearchExtension()`, and `createMcpExtension()` to the `extensionFactories` ...
> `codemode` and `tool_search` are registered inactive: enable them through the `defaultTools` setting (`["+codemode", "+tool_search"]` ...), or let the MCP extension activate them.

Maxma 的 `defaultTools` 是本地变量（`pi-session.ts:211-214`），不是 pi 的 `defaultTools` 设置；随后 `session.setActiveToolsByName(session.getAllTools())`（`:242-244`）把所有已注册工具全部激活。

实测不带 bridge 的普通会话：

```json
{ "custom": 20, "active": 27, "hasToolSearch": false }
```

27 个工具里没有 `tool_search`，也没有 `codemode`（因为测试没有 MCP）。bridge 形状再加 `submit_plan`，实际是 28 个 active tools。

### 4.2 影响

- 所有自定义工具 schema 每轮都在上下文里；工具越多，上下文越贵，模型越容易选错。
- 没有 MCP 时没有 `codemode`，pi 的“用代码批量编排工具”优势完全用不上。
- MCP 的 `deferred` exposure 没有入口：`mcp.ts` 只把 allow/block 映射成 `direct/hidden`，没有 `deferred`；即使以后有人配置 `deferred`，没有 `tool_search` 也无法把工具加载出来。
- `tool_search` 还是 pi 处理大量 MCP 工具的核心机制；Maxma 现在的“工具全量直出”在 MCP 工具多时会很快撞上下文上限。

### 4.3 建议修复

1. `buildExtensionFactories` 无论有没有 MCP，都加入 `createCodemodeExtension()` 和 `createToolSearchExtension()`。
2. 用 pi 的 `defaultTools` 设置激活：`["+codemode", "+tool_search"]`，或在 `setActiveToolsByName` 里显式加入这两个名字；不要靠“全量激活”碰运气。
3. `mcp.ts` 增加 `deferred` 映射：支持 `exposure: "deferred"` / `deferred_tools`，并保留 `description`（`tool_search` 排序会用到）。
4. `pi-contract.ts` 增加 `createToolSearchExtension`、`tool_search`、`defaultTools` 的登记和边界测试。
5. 验收：普通会话 `getActiveToolNames()` 包含 `tool_search`；有 MCP 时 `codemode` 可用；`deferred` 工具初始不在 active 列表，调用 `tool_search` 后可被模型直接调用。

---

## 5. P1：MCP 只继承了传输层

### 5.1 配置发现被整体替换

`bun-sidecar/src/kernel/mcp.ts:11` 自己写着：

> `oauth / tls_verify / sse_read_timeout` 暂不透传。

`pi-session.ts:129-132` 用 `createMcpExtension({ loadConfig: () => ({ servers, errors: [] }) })` 整体替换 pi 的默认 `mcp.json` 发现。

pi 的 `dist/extensions/mcp/config.d.ts:1-29` 说明：

- 服务器来自 `<agentDir>/mcp.json` 和（受信任项目的）`<project>/.pi/mcp.json`。
- HTTP 服务器没有 `Authorization` 时，遇到 401 会用 OAuth 登录。
- `autoEnableCodemode` 默认 true，当 `codemode` exposure 的服务器连接时激活 codemode。

Maxma 的 YAML 适配只复制：

- stdio：`command/args/env/cwd/timeout`
- http：`url/headers/timeout`
- allow/block → `exposure/toolExposure`

没有复制 `description`、`oauth`、`auth`、`exposure`（除 allow/block 推导）、`autoEnableCodemode`；`enabled:false` 直接跳过。

后果：

- 用户在 `~/.pi/agent/mcp.json` 或项目 `.pi/mcp.json` 里已有的 MCP 配置不会生效。`capabilities.ts:230-250` 已经把这个覆盖关系写进“配置冲突”提示，说明产品自己也知道。
- 从 pi CLI 迁移过来的用户，需要把 MCP 服务器重新录入 Maxma 的 YAML。
- `description` 丢失会让未来 `tool_search` 的服务器级排序/`describeNamespace()` 缺少语义信息。

### 5.2 MCP OAuth 是“状态展示”，不是“连接凭据”

`bun-backend/src/routes/mcp-oauth.ts` 把 token 写到 `api/data/mcp_oauth_tokens.yaml`；`bun-backend/src/routes/mcp/oauth-routes.ts:143-150` 只用它来返回 `/api/mcp/oauth/status/*`。全仓没有把 token 注入 `mcp_servers.yaml` 的 headers，也没有写 pi 的 `~/.pi/agent/mcp-auth.json`。

pi 的 `docs/mcp.md:115-131`：

> Pi ... stores tokens in `~/.pi/agent/mcp-auth.json`, and refreshes access tokens when they expire or the server rejects them.

也就是说：

- UI 里点“授权”后，状态接口会显示“已授权”；
- 但 pi 的 MCP 扩展连接服务器时不会读这份 YAML token；
- 服务器仍然会 401，除非用户手动把 token 填进 headers。

这是典型的“界面有、链路没有”。

### 5.3 热重载与自动发现

- `bun-sidecar/src/kernel/bridge/interaction.ts:60-66` 的 `reload_mcp_for_session` 直接返回 `{status:"noop"}`，而 `docs/contracts/agent-rpc.md:61` 写的是“重连 MCP 并 `refreshMCPTools`；配置变更后必须调用或新建会话”。文档与实现漂移。
- `bun-backend/src/routes/capabilities.ts:461-462` 的 `discovered_mcp` 恒为 `[]`，因为 kernel 没有对应 RPC；能力页的“自动发现”区域永远是空的。
- `mcp.ts` 的 `scope: "extension"` 让所有服务器都绕过 pi 的 project/global 配置优先级；项目信任对 MCP 配置也不起作用（因为根本不读项目 `mcp.json`）。

### 5.4 建议修复

两条路线，建议优先 A：

**A. 回到 pi 原生配置（推荐，继承度最高）**

- `createMcpExtension()` 不传 `loadConfig`，让 pi 自己读 `mcp.json` / `.pi/mcp.json` / `mcp-auth.json`。
- Maxma 的 `mcp_servers.yaml` 改成“导入/导出/迁移”层：启动时把 YAML 合并进 `mcp.json`，或提供一次性迁移；UI 仍可编辑 YAML，但写回 `mcp.json`。
- `loadMcpConfig({ projectTrusted })` 自然继承项目信任；OAuth/`description`/`deferred`/`autoEnableCodemode` 全部回来。

**B. 保留 YAML，但补齐适配**

- 复制 `description`、`oauth`、`auth`、`exposure`、`autoEnableCodemode`。
- 把 Maxma OAuth token 适配成 pi 的 `mcp-auth.json`，或反向让 pi 的 OAuth 结果写回 YAML。
- 支持 `deferred`；接 `tool_search`。
- `reload_mcp_for_session` 要么真正重建 MCP 扩展/会话，要么把文档改成“noop，需重建会话”，不要让 UI 和契约撒谎。
- `discovered_mcp` 从 pi 的 MCP 连接状态/配置中生成。

---

## 6. P1：扩展命令与自定义消息没有进入 UI

### 6.1 扩展对象有能力，Maxma 没消费

pi 的 `Extension` 接口（`dist/core/extensions/types.d.ts:1743-1757`）包含：

```ts
handlers, tools, messageRenderers, toolRenderers,
entryRenderers, commands, flags, shortcuts
```

实测加载的扩展对象也确实有这些键：

```json
["path","resolvedPath","sourceInfo","handlers","tools",
 "messageRenderers","entryRenderers","commands","flags","shortcuts"]
```

Maxma 的 `bindExtensions`（`pi-session.ts:239-241`）只传了 `uiContext`：

```ts
await session.bindExtensions({
  ...(opts.uiContext ? { uiContext: opts.uiContext, mode: "rpc" } : {}),
});
```

`ExtensionBindings` 还支持 `commandContextActions`、`abortHandler`、`shutdownHandler`、`onError`（`agent-session.d.ts:168-175`），Maxma 都没有绑定。

### 6.2 命令发现缺失

全仓 `rg "get_commands|getRegisteredCommands|getCommands"` 零命中。

pi 的 `AgentSession` 暴露 `session.extensionRunner.getRegisteredCommands()`；`docs/rpc-commands.md:788-834` 也有 `get_commands` 契约；`docs/extensions.md:1770` 说 `pi.getCommands()` 包含扩展命令、prompt templates、skill commands。

Maxma 只实现了 `list_prompt_templates`（`context-export.ts:146-156`），前端斜杠菜单是：

- 10 条硬编码命令；
- `list_prompt_templates` 返回的 prompt templates。

扩展通过 `pi.registerCommand()` 注册的命令、技能目录生成的 `/skill:<name>` 都不会出现在补全里。用户只能盲打；打错就变成普通文本发给模型。

### 6.3 自定义消息被丢弃

`events.ts:192-219` 的 `message_end`：

```ts
if (message?.role && message.role !== "assistant") return null;
```

`custom` 角色的消息直接返回 `null`；全仓 `rg "messageRenderer|registerMessageRenderer|sendCustomMessage"` 零命中。

pi 扩展用 `pi.sendMessage()` 注入的自定义消息、用 `registerMessageRenderer()` 注册的渲染器，在 Maxma 里既没有事件，也没有 UI 落点。扩展“能跑”，但用户“看不见”。

### 6.4 建议修复

1. 新增 `get_commands` RPC：合并
   - `session.extensionRunner.getRegisteredCommands()`；
   - `session.promptTemplates`；
   - `session.resourceLoader.getSkills()` 生成的 `/skill:<name>`。
2. 前端斜杠菜单改用 `get_commands`，保留本地 10 条作为 fallback；每条标注 source（extension/template/skill/local）。
3. `message_end` 增加 `custom` 分支，发 `custom_message` 事件；前端至少渲染为系统卡片/通知，支持 `messageRenderers` 的简化映射。
4. `bindExtensions` 补 `commandContextActions`、`abortHandler`、`onError`；命令里调用 `newSession/fork/navigateTree/switchSession/reload` 时映射到 Maxma 现有 RPC。
5. 扩展快照（`extensions.ts`）增加 `commands`、`tools`、`messageRenderers` 的只读摘要，扩展页不再只显示“启用/禁用”。

---

## 7. P1：提示与模型控制面存在“死参数”

### 7.1 `thinking` / `temperature` / `max_tokens` 的传递链

前端 `web/src/hooks/useChat.ts:456-461` 每轮发送：

```ts
temperature: cs.temperature,
max_tokens: cs.maxTokens,
thinking: cs.thinkingLevel,
```

后端 `bun-backend/src/routes/chat/client-messages.ts:525-539` 把它们塞进 `promptOptions`：

```ts
...(payload.thinking ? { thinking_level: payload.thinking } : {}),
...(payload.temperature ... ? { temperature: payload.temperature } : {}),
...(payload.max_tokens ... ? { max_tokens: ... } : {}),
```

然后 `hub.callRpc("prompt", { message, ...promptOptions })`（`:569-573`）。

但 `bun-sidecar/src/kernel/bridge/session-lifecycle.ts:20-41` 的 `rpcPrompt` 只读 `params.message`，其余全部忽略。

pi 的 `PromptOptions`（`agent-session.d.ts:179-190`）只有：

```ts
expandPromptTemplates, images, streamingBehavior, source, preflightResult
```

没有 `temperature` / `max_tokens`；`thinking` 应该走 `session.setThinkingLevel()`，但 Maxma 没有 `set_thinking_level` RPC（只有 `get_thinking_levels`）。

### 7.2 精确影响

- `temperature`：全仓只有前端 store、后端 envelope、`dsh` 插件的独立桥使用；主聊天链路没有任何引擎消费者。**完全无效。**
- `max_tokens`：在 `bridge-pi.ts:263-265` 传给 `resolvePiModel`，只在“注册自定义 provider”时作为 `model.maxTokens` 生效；对 registry 里已有的模型、对逐轮请求无效。UI 写的“单轮 max_tokens”不成立。
- `thinking`：每轮发送的 `thinking_level` 被 `rpcPrompt` 丢弃。设置页的 `thinkingBudgets` 是引擎真实设置，但“当前会话思考档位”选择器不生效。
- `images`：`rpcPrompt` 没有 `images` 参数；`useComposerAttachments` 把图片上传成路径引用，模型只能通过 `read` 工具间接看到。`images.autoResize` / `blockImages` 对 `read` 工具进入上下文的图片有效，但“把图片作为用户消息原生发送”没有接。
- 自定义 provider 注册时 `input: ["text"]`（`model.ts:136`），即使以后接图片，声明也不支持图片能力。

### 7.3 模型 OAuth

全仓 `rg "modelRuntime\\.login|\\.logout\\(|AuthInteraction"` 零命中。

`web/src/components/jetHub/ProviderPanel.tsx:623` 直接写着：

> `{current.id} 不使用浏览器授权登录（它有自己的接入口，尚未接入）。`

pi 的 `ModelRuntime.login(providerId, type, interaction)` / `logout()` 是公开 API（`model-runtime.d.ts:107-108`），`AuthInteraction` 支持 `prompt/notify`（`pi-ai/dist/auth/types.d.ts:161-165`）。Maxma 没有把 Web 端的“浏览器打开授权页 + 粘贴回调 URL”映射进去。

### 7.4 建议修复

1. **立刻做**：增加 `set_thinking_level` RPC；`rpcPrompt` 在调用 `orchestratePiPrompt` 前按 `thinking_level` 调用 `session.setThinkingLevel()`，或前端改为显式 RPC。
2. **不要再假装支持**：`temperature` 和逐轮 `max_tokens` 在 pi 1.5 的 `PromptOptions` 里没有落点。要么从 UI 移除/标灰，要么在 provider 适配层实现请求级参数（风险高，需单独设计），不要继续静默丢弃。
3. **模型登录**：用 `ModelRuntime.login` + `AuthInteraction` 接一个 Web 授权流；至少支持“打开授权页 → 回调 URL → 完成登录/登出”。如果只支持 API key，ProviderPanel 的文案要明确写“当前宿主仅支持 API key”。
4. **图片**：如果要做原生多模态，给 `prompt` RPC 增加 `images`，前端把附件转成 `ImageContent`；同时自定义 provider 的 `input` 不能写死 `["text"]`。如果暂不做，UI 把“发送图片”改成“加入图片引用（模型按需读取）”，不要暗示原生图片消息。

---

## 8. P1：设置默认值、枚举与生效时机漂移

### 8.1 队列模式：`applyOverrides` 不会更新运行时

`bun-sidecar/src/kernel/bridge/settings-permission.ts:34-51` 的 `set_settings` 只做：

```ts
record.session.settingsManager.applyOverrides(overrides);
await record.session.settingsManager.flush();
```

`pi-session.ts:375-383` 在 `createAgentSession` 之后才 `applyOverrides`。

pi 的 `AgentSession` 只在 `reload()` 里调用 `syncQueueModesFromSettings()`（`agent-session.js:2200-2203`、`:3026`），构造时不调用；`applyOverrides` 也不会自动同步。

实测：

```json
{"before":"one-at-a-time","afterOverride":"one-at-a-time","afterSync":"all"}
```

即：`applyOverrides({steeringMode:"all"})` 后当前会话仍是 `one-at-a-time`；手动 `syncQueueModesFromSettings()` 才变成 `all`。

新会话也不读 settings 文件里的队列模式。把 `agent/settings.json` 写成 `{"steeringMode":"all","followUpMode":"all"}` 后新建会话：

```json
{"case":"new-session settings=all","steeringMode":"one-at-a-time","followUpMode":"one-at-a-time"}
```

说明 `AgentSession` 构造时并没有把队列模式从 settings 同步到 agent；Maxma 既没有在构造前注入 SettingsManager，也没有在构造后调用 `syncQueueModesFromSettings()`。因此设置页改“转向模式/追补模式”对当前会话和新会话都不生效。

### 8.2 UI 默认值/枚举与 pi 不一致

`web/src/views/SettingsView.tsx`：

- `steeringMode` 默认显示 `'all'`（`:376`），pi 默认是 `one-at-a-time`（`settings-defaults.d.ts:5`）。
- `followUpMode` 选项是 `queue` / `steer`（`:385-388`），pi 的合法枚举是 `all` / `one-at-a-time`（`settings-defaults.d.ts:6`）。`queue` 和 `steer` 不是合法值。
- `retry.enabled` 用 `=== true` 判断（`:359`），缺省显示关闭；pi 默认 `true`。
- `retry.baseDelayMs` fallback 是 `1000`（`:367`），pi 默认 `2000`（`settings-defaults.d.ts:19`）。

这些不是“审美差异”，是用户拨了开关但引擎不按这个值跑，或者 UI 显示的值根本不是引擎默认值。

### 8.3 建议修复

1. `createMaxmaSession` 接受一个已 `applyOverrides` 的 `SettingsManager`，在 `createAgentSession` 之前传入；或者创建后立刻调用 `session.syncQueueModesFromSettings()`，并对 `thinking` 调 `setThinkingLevel`。
2. `set_settings` 对受运行时缓存的键做同步：
   - `steeringMode` / `followUpMode` → `syncQueueModesFromSettings()`；
   - `defaultThinkingLevel` → 按产品语义决定是否 `setThinkingLevel`；
   - `retry.enabled` / `autoCompaction` → 对应 setter（如果引擎有）。
3. 修正 SettingsView 的默认值和枚举；`followUpMode` 改为 `all` / `one-at-a-time`。
4. 在 `pi-contract.ts` 增加“默认值/枚举快照”，测试直接对照 pi 的 `SETTINGS_DEFAULTS`；不要让 UI 手抄第二份。
5. 验收：改 `steeringMode` 后当前会话 `session.steeringMode` 立即变化；新会话也按新值启动。

---

## 9. P1：自定义工具丢掉了取消与进度能力

### 9.1 事实

pi 的 `ToolDefinition.execute` 签名（`dist/core/extensions/types.d.ts:533`）：

```ts
execute(
  toolCallId: string,
  params: Static<TParams>,
  signal: AbortSignal | undefined,
  onUpdate: AgentToolUpdateCallback<TDetails> | undefined,
  ctx: ExtensionToolContext,
): Promise<AgentToolResult<TDetails>>;
```

Maxma 的 `MaxmaToolDescriptor.execute` 只有两个参数（`bun-sidecar/src/tools/descriptor.ts:44-57`）：

```ts
execute(toolCallId: string, params: Record<string, unknown>): Promise<MaxmaToolResult>;
```

`adaptDescriptorToPi`（`bun-sidecar/src/kernel/tools.ts:41-56`）也只转两个参数：

```ts
async execute(toolCallId, params) {
  const result = await descriptor.execute(toolCallId, params);
  return { details: undefined, ...result };
}
```

`signal`、`onUpdate`、`ctx` 全部被忽略。文件里的注释“Maxma 执行体不消费 signal/onUpdate/ctx（纯读写本地文件）”与事实不符：`web_fetch`、`browser_*`、`office`、`code_search` 都可能是长耗时/可取消操作。

`events.ts:150-152` 虽然把 `tool_execution_update` 映射成 `tool_update`，但 Maxma 自定义工具从不调用 `onUpdate`，所以这个事件对它们基本不会出现。

### 9.2 影响

- 用户点“取消”时，长耗时的 web/browser/office 工具不会收到 abort signal，可能继续跑、继续写文件、继续占用网络。
- 工具无法推送部分结果/进度，前端只能等 `tool_end`。
- 扩展工具（走 pi 原生 `defineTool`）有 signal/onUpdate；Maxma 自定义工具没有，工具面行为不一致。

### 9.3 建议修复

1. `MaxmaToolDescriptor.execute` 增加可选第三/第四/第五参数：`signal?: AbortSignal`、`onUpdate?: ...`、`ctx?: ...`；保持向后兼容（现有实现可以不声明）。
2. `adaptDescriptorToPi` 原样透传三个参数。
3. 先接 `web_fetch`、`browser_*`、`office`、`code_search` 的 abort；`onUpdate` 至少让长任务能发“进度/阶段”事件。
4. 增加测试：取消会话后，长工具收到 `signal.aborted`；`onUpdate` 能产生 `tool_update` 事件。

---

## 10. P2：会话历史与可移植性有损

- `context-export.ts:206-242` 的 `get_messages` 只把 content 里的 text block 拼成字符串，返回 `role/content/usage/provider/model/timestamp`。工具结果、`custom`、`compactionSummary` 等条目不会以原样进入前端。
- `web/src/hooks/chatTurns.ts:68-100` 的 `backendMessagesToTurns()` 只认 `human` / `ai`，工具消息明确跳过。清掉 localStorage 后，历史只剩用户/助手文本，工具卡片、压缩摘要、扩展自定义消息都丢失。
- 全仓没有 `get_entries` RPC（pi 有 `since` 游标，可跨重启增量同步并保留压缩前历史）；没有 `clone_session`（pi 的 `clone` 复制当前活动分支）；没有 `clear_queue`。**（已在 §18.6 补：`get_entries` / `clone_session` / `clear_queue` / `import_session` 均已接；`since` 增量游标仍未做。）**
- 已有 `get_tree` / `navigate_tree` / `fork_session` / `undo`，所以“树/分叉”本身是继承的，缺的是“历史重建/复制/队列清理”这几个边缘能力。

建议：短期至少让 `get_messages` 保留 `custom`/`toolResult` 的原始 role + structured content，或新增 `get_entries` 给前端做增量恢复；中期补 `clone_session` 和 `clear_queue`。这不是 P0，但会让“重启后继续聊”体验明显弱于 pi CLI。

---

## 11. P2：能力页工具目录与真实会话不一致

`bun-backend/src/routes/tools.ts:38-70` 的 `currentToolList()` 是手写静态表，26 个工具。它会按 `sub_agents` 面板加 `subagent`，但不会按 cwd/平台/浏览器/画布条件变化。

实测：

- 不带 bridge 的 `createMaxmaSession` + `buildPiCustomTools(cwd)`：7 个内置 + 20 个自定义 = **27 个 active tools**。
- 带 `submit_plan` 的 bridge 形状：7 个内置 + 21 个自定义 = **28 个 active tools**。

对比静态表：

- 静态表有 `submit_plan`，bridge 会话也确实有；但静态表没有 `send_meme`、`meme_list`，真实会话有。
- 静态表没有 `browser_navigate/browser_read/browser_act`（桌面端才注册）；
- 静态表没有 `canvas_read/canvas_apply/canvas_export`（画布会话才注册）。

所以“26 个工具”与真实会话不是简单少一个，而是**有增有减**；普通 bridge 会话至少是 28，加上桌面浏览器/画布可到 34。

更可惜的是，仓库里已经有 `bun-sidecar/src/kernel/capabilities.generated.ts`，里面按 `GENERATED_ENABLED_TOOLS` / `GENERATED_CUSTOM_TOOLS` / `GENERATED_CONDITIONAL_TOOLS` / `GENERATED_EXTRA_TOOLS` 分好了；但 `routes/tools.ts` 没有用它，而是继续维护第二份静态表。

建议：

1. `currentToolList()` 改成从 `GENERATED_*` + 当前面板/平台条件生成，或直接从真实会话 `getAllTools()` 快照读取。
2. `tool_availability` 覆盖动态工具；没有会话时至少按 `GENERATED_*` 输出全部候选并标 `conditional`。
3. 增加测试：`currentToolList()` 的 name 集合 == `buildPiCustomTools(cwd)` + 内置工具 + 条件工具的并集（允许显式排除）。
4. 能力页显示“已配置/当前会话可用/条件可用”三态，而不是一个静态数字。

---

## 12. P2：设置契约与文档漂移

Maxma 的 `pi-contract.ts` 是一个很好的设计：把对 pi 的名字依赖集中登记，并用 `pi-contract.test.ts` / `engine-boundary.test.ts` 对照已安装包和三侧源码。它已经抓到了很多 OMP → pi 的迁移问题。

但当前契约只保证“名字存在”，不保证：

- **默认值/枚举**一致（`steeringMode`、`followUpMode`、`retry.enabled`、`retry.baseDelayMs` 就是漏网）。
- **消费路径**真实存在（`images.*` 登记为 `consumer:"pi"`，但主聊天没有原生图片路径）。
- **RPC 语义**与文档一致（`reload_mcp_for_session` 文档写“重连”，实现是 noop）。
- **工具目录**与真实会话一致（静态 26 vs bridge 会话 28）。

建议把契约升级成四层：

1. **名字层**：现有 `PI_*` 列表。
2. **默认值/枚举层**：从 pi 的 `SETTINGS_DEFAULTS` / schema 生成快照，测试对照；UI 从 API 读，不手抄。
3. **消费路径层**：每个登记项必须有“谁读/谁写/什么条件下生效”的测试或代码引用；`consumer:"pi"` 不能只靠注释。
4. **RPC 契约层**：`docs/contracts/agent-rpc.md` 的方法与 kernel handler 做表驱动测试；文档写“重连”就必须有重连，否则改文档。

---

## 13. 已经继承得好的部分

这部分要明确说清楚，避免把 Maxma 误判成“只套了个壳”：

- **会话内核**：官方 `createAgentSession` + `SessionManager`；恢复、分叉、树、标签、压缩、重试、steer/follow-up、取消、`agent_settled` 的 done 语义都接了。
- **模型层**：`ModelRuntime`、`models.json`、自定义 provider、运行时 API key、思考档位枚举、usage/cost、虚拟模型 `routedModel`。
- **扩展基础**：`DefaultResourceLoader`、`bindExtensions`、真实 `uiContext`（`confirm/select/input/editor/notify` 能落到前端）、禁用清单、扩展市场。
- **技能/提示词**：ResourceLoader 扫描技能与 prompt templates；`/api/skills/discovered`；`appendSystemPrompt` 人设注入。
- **MCP 传输**：官方 `createMcpExtension`、stdio/http、`codemode`（有 MCP 时）、allow/block → direct/hidden。
- **自定义工具**：官方 `defineTool`、TypeBox schema、`annotations`、嵌套 `parentToolCallId`、工具事件。
- **可观测/导出**：`get_session_stats`、context usage、HTML/JSONL 导出、`context_edit`、checkpoint、`get_tree`。
- **Maxma 自己的安全扩展**：blocker、path-policy、approval、audit 都是真实 inline extension，不是装饰。

问题不是“没接 pi”，而是“接上了主库，边缘能力还没有完全对齐”。

---

## 14. 建议整改顺序

| 阶段 | 内容 | 验收 | 风险 |
|---|---|---|---|
| W0 安全热修 | 项目信任默认拒绝；`.pi` 扩展/设置/技能、`cwd/.agents/skills` 纳入信任；UI 信任确认 | 未信任时 marker 不写出；`defaultProjectTrust:"never"` 不加载；`.agents/skills` 不进入 `getSkills()` | 高：会改变现有项目扩展行为，需要产品确认默认策略 |
| W1 工具发现 | 常驻 `codemode` + `tool_search`；`defaultTools` 激活；MCP `deferred` | 普通会话有 `tool_search`；无 MCP 也有 `codemode`；deferred 工具可被搜出 | 中：工具上下文/激活策略变化，需要回归工具选择 |
| W2 MCP 原生化 | 优先回到 `mcp.json` / `mcp-auth.json`；YAML 做导入/导出；`reload_mcp` 真实实现或改文档 | pi 已有 MCP 配置可用；OAuth 登录后能连上；`discovered_mcp` 非空 | 高：涉及配置迁移与 OAuth 流程 |
| W3 控制面 | `set_thinking_level`；`temperature`/`max_tokens` 移除或明确标不支持；模型 OAuth；图片决策 | 改思考档位当前会话立即生效；不再有静默丢弃的参数 | 中：UI 变更，需产品确认 |
| W4 扩展面 | `get_commands`、斜杠菜单、custom message、`commandContextActions` | 扩展命令/技能命令可见；自定义消息可见；命令内 newSession/fork 可用 | 中：前端交互改动 |
| W5 设置契约 | 默认值/枚举快照；构造前注入 SettingsManager；`set_settings` 同步 | 设置页默认值 = pi 默认；队列模式即时生效 | 低-中：测试覆盖要求高 |
| W6 历史/目录 | `get_entries`、`clone_session`、`clear_queue`；能力页工具目录真实化 | 清 localStorage 后工具/摘要可恢复；能力页数字 = 实际 | 低：增量功能 |

**建议先做 W0，且 W0 不要和 W1–W6 混在一个 PR 里。** 项目信任是安全边界，应该单独评审、单独回归、单独发补丁。

---

## 15. 需要拍板的问题

1. **项目信任默认值**：`never`（最安全，但项目扩展全失效）/ `ask`（RPC 下等同拒绝 + UI 询问）/ `always`（保持现状）。建议 `ask → 非交互拒绝 + 显式信任 UI`。
2. **MCP 路线**：回到 pi 原生 `mcp.json`（继承度最高，但要迁移 YAML），还是保留 YAML + 补齐 OAuth/deferred 适配（改动小，但永远差一层）？
3. **`temperature` / `max_tokens`**：从 UI 移除，还是做 provider 适配层？pi 1.5 的 `PromptOptions` 没有这两个字段，硬接会侵入 provider 请求层。
4. **图片**：做原生 `images` 多模态，还是明确改成“图片引用，模型按需 read”？
5. **扩展命令优先级**：先做 `get_commands`（可见性），还是先做 `commandContextActions`（命令内 newSession/fork 的能力）？

---

## 16. 复现与证据

证据目录：`dev_docs/validation/2026-12-13/pi-inheritance-audit/`

- `trust-probe.log`
  - `DefaultResourceLoader` 元数据：`projectTrusted:true`、`extensionCount:1`；
  - `createMaxmaSession` 写出 `loaded.marker`；
  - `defaultProjectTrust:"never"` 仍为 `true/1`；
  - 显式拒绝对照：`false/0`、marker 不存在；
  - 项目 `.agents/skills` 在 `projectTrusted:false` 下仍加载。
- `queue-mode-probe.log`
  - `before=one-at-a-time`、`afterOverride=one-at-a-time`、`afterSync=all`；
  - 新会话 settings 写成 `all` 仍得到 `one-at-a-time/one-at-a-time`。
- `tool-surface-probe.log`
  - 不带 bridge：`custom=20`、`active=27`、`hasToolSearch=false`；
  - bridge 形状（加 `submit_plan`）：`custom=21`、`active=28`、`hasToolSearch=false`。

复现要点：

- 临时项目：`D:\Temp\maxma-trust-probe`，扩展 `.pi/extensions/probe.js` 顶层写 `loaded.marker`；技能 `.agents/skills/trust-probe-skill/SKILL.md`。
- 隔离 `agentDir`：`D:\Temp\maxma-trust-probe\agent`、`...\agent-never`；不要用真实 `~/.pi/agent`。
- 运行目录：`D:\Maxma\MaxmaHere\bun-sidecar`；使用 Bun 直接跑 `.mjs` 探针。
- 所有探针只验证“是否加载/是否生效”，不验证 UI 像素、打包产物或真实 MCP 服务器连接。

**边界说明**：第 0–16 节是审计基线，没有修改产品代码，也没有提交 git；`trust-probe`/`queue-mode`/`tool-surface` 是行为探针，不是产品功能。真实 MCP OAuth、长工具取消、模型 OAuth 登录在审计阶段属于代码路径判断，未做端到端联网验证；第 17–18 节的修复已修改产品代码并分阶段提交，未验证项见 §18.8。临时探针项目与仓库内 `.tmp-*` 文件已清理，仅保留上述日志。

---

## 17. W0 修复记录（2026-12-13）

> 这一节是执行记录，不改变第 0–16 节的原始审计证据。

### 17.1 W0a 项目信任闸门

改动：

- 新增 `bun-sidecar/src/kernel/project-trust.ts`：
  - `defaultProjectTrust` 的 `always/never/ask` 语义；
  - `ask` 下按 `realpath(cwd)` 查 Maxma 项目信任存储；
  - `agent/maxma-project-trust.json` 原子写、损坏文件按“无记录”处理（安全侧拒绝）。
- `bun-sidecar/src/kernel/pi-session.ts`：
  - 信任在 `DefaultResourceLoader` 构造前解析，避免 `additionalSkillPaths` 先注入；
  - `SettingsManager.create(cwd, agentDir, { projectTrusted: false })` 作为基线；
  - `resourceLoader.reload({ resolveProjectTrust })` 两处都传；
  - `settingsManager` 同时传给 loader 与 `createAgentSession`。
- `bun-sidecar/src/kernel/skills.ts`：
  - `maxmaSkillPaths(cwd, enabled, projectTrusted=false)`，项目 `.agents/skills` 只在信任后加入；
  - `discoverMaxmaSkills()` 默认仍展示项目技能，但建会话路径显式按信任结果传。
- `bun-backend/src/routes/capabilities.ts`：
  - 项目 `.pi` 文案改为“受项目信任控制”；
  - `config_sources.project_trust` 暴露 cwd / trusted / stored / default / source / store_path；
  - 新增 `GET/POST /api/project-trust`。
- `web/src/views/CapabilitiesView.tsx`：
  - 配置来源里展示项目信任状态；
  - `ask` 模式下提供“信任此项目/取消信任”按钮。
- `bun-sidecar/src/kernel/bridge/context-export.ts`：
  - `reload_session_resources` 重载前按当前信任存储重新判定一次，避免 SettingsManager 保留旧 trust 状态。

### 17.2 实测结果

`trust-probe-w0a.log`：

```json
{"case":"ask","trust":{"trusted":false,"source":"default:ask"},"marker":false,"projectExtension":false,"projectSkill":false}
{"case":"never","trust":{"trusted":false,"source":"default:never"},"marker":false,"projectExtension":false,"projectSkill":false}
{"case":"always","trust":{"trusted":true,"source":"default:always"},"marker":true,"projectExtension":true,"projectSkill":true}
{"case":"store-separate-project","trust":{"trusted":true,"source":"project-store"},"marker":true,"projectExtension":true,"projectSkill":true}
```

结论：未信任时项目扩展不执行、项目技能不进入会话；`never` 被尊重；`always` 和显式项目记录可放行。

### 17.3 测试与剩余边界

- `bun-sidecar/tests/project-trust.test.ts`：4 例覆盖 ask/never/always/store。
- `bun-sidecar/tests/kernel.test.ts`：项目技能改为“未信任不加载、显式信任后加载”。
- `bun-sidecar/tests/skills.test.ts`：默认路径不含项目技能。
- `bun-backend/tests/routes-2.5.test.ts`：`GET/POST /api/project-trust` 真实读写。
- sidecar 全量 429 pass；三端 `tsc` 0 错。

剩余边界（明确记录，不假装已解决）：

- W0b 的“信任后当前会话立即加载项目 `.agents/skills`”仍受 loader 构造时 `additionalSkillPaths` 固定影响；当前会话 reload 能重新判定 `.pi` 扩展并加载，但项目技能需要新建会话。后续可在 `extendResources` 或重建 loader 上补。
- 项目信任存储目前是 Maxma 自己的 `maxma-project-trust.json`，没有写回 pi 的 per-project trust store；`defaultProjectTrust` 仍以 pi 全局设置为准。
- 信任 UI 尚未在聊天页的项目卡上做二次确认；能力页按钮已经可用。

---

## 18. W1–W6 执行记录（2026-12-13，按批准顺序）

> 这一节记录本轮实际落地的代码与验证，不把“已接 RPC”说成“端到端全量继承”。

### 18.1 W1 工具发现与能力目录

- `createToolSearchExtension()` 常驻注册；默认活动集显式加入 `tool_search`。
- 移除 `setActiveToolsByName(getAllTools())` 的全量激活；改为“registry 白名单 + 活动集收窄”：
  - `deferred` / `codemode` / `hidden` 自定义工具仍注册，但不默认进入活动集；
  - `tool_search` 命中后再激活。
- `read_only` 档不再装配 codemode；MCP 的 `codemode` 暴露降级为 `deferred`（`applyMcpExposurePolicy`），由 tool_search 逐个加载。
- MCP YAML 支持 `exposure` / `tool_exposure` 透传。
- 后端工具清单一律从 `capabilities.generated.ts` 派生，新增 `tool_search` 展示项；能力页 `features.tools.discovery` 暴露 `tool_search: always`、`codemode: mcp-only`、`read_only_mcp_exposure: deferred`。
- 测试：`kernel.test.ts` 新增“默认活动集含 tool_search、不含 powershell”“deferred 工具 Search 后进入活动集”“read_only 暴露降级”。

### 18.2 W2 MCP 原生化

- `loadMergedMcpConfig()`：原生 `<agentDir>/mcp.json` + 受信任项目 `.pi/mcp.json` + Maxma YAML 合并。
  - 项目条目带 `command`/`url`/`type` 时整体替换；只带 `enabled`/`exposure`/`toolExposure` 时字段覆盖。
  - YAML 同名条目覆盖原生；YAML 条目以 `extension` scope 注入，避免 `/mcp` 把改动写回 YAML。
  - 损坏的 `mcp.json` 只报稳定错误，不阻断其他来源。
- `createMcpExtension({ loadConfig })` 使用合并视图；仍由 pi 默认 `mcp-auth.json` 做 OAuth 凭据存储。
- MCP 扩展改为**始终注册**，即使当前没有服务器；`loadConfig` 每次调用都重新读盘，而不是捕获建会话时的快照。否则“先建会话、后加第一个 `mcp.json` 服务器”时，`reload_mcp_for_session` 没有可重载的扩展，只能重建会话。
- 修掉真正的 reload 根因：pi `AgentSession.reload()` 只有在存在任一 binding（`uiContext`/`commandContextActions`/`shutdownHandler`/`onError`）时才会重新 emit `session_start`。此前 `bindExtensions({})` 让 reload 跳过 MCP/扩展的 session_start，表现为“reload 返回成功、工具没变”。现在始终挂一个 `onError` binding，reload 才真的重连。
- 真实 stdio MCP 探针（`mcp-reload-probe.log`）：空 `mcp.json` 建会话 → 写入 `probe` 服务器 → `session.reload()` → `mcp__probe__echo` 出现；证明“首服务器热加载”路径可用。
- `reload_mcp_for_session` 不再 noop：真实 `session.reload()`，返回 MCP 工具数/服务器名。
- `/api/capabilities.discovered_mcp` 从活跃会话真实 `mcp__` 工具读取。
- 测试：`mcp-config.test.ts` 覆盖原生/项目信任/损坏 JSON；`bridge-pi-rpc.test.ts` 覆盖 reload 回执；真实探针覆盖首次服务器热加载。

### 18.3 W3 提示控制面

- 新增 `set_thinking_level` RPC（7 档校验，落到 `session.setThinkingLevel`，回执真实档位）。
- `prompt` 接受 `thinking_level`，在排队执行前设置；不再把 `temperature` / `max_tokens` 塞进 `PromptOptions`。
- 后端聊天链路删除 `temperature` / `max_tokens` prompt 参数；前端不再发送；设置页/聊天模型面板改为“由模型与 provider 决定”，去掉无效旋钮。
- 测试：`get_session_state` 与 `set_thinking_level` 回执一致（按模型能力钳制）。

### 18.4 W4 扩展命令与自定义消息

- 新增 `get_commands` RPC：`session.extensionRunner.getRegisteredCommands()`，只回 source/scope，不外泄绝对路径。
- 新增 `GET /api/sessions/:id/commands`；前端斜杠菜单合并“本地命令 + 提示词模板 + 扩展命令”，扩展命令带“扩展”标记。
- 自定义消息：`message_end` role=`custom` / `display:true` 映射为 `custom_message`，前端以轮次内系统卡片渲染；`display:false` 保持只进模型上下文、不进 UI，不伪装成 assistant answer。后端 WS 默认透传分支已覆盖。
- `commandContextActions` 已接入：`waitForIdle` / `navigateTree` / `reload` 落到当前 `AgentSession`；M1 起 `newSession` / `fork` / `switchSession` 走 pi 官方 `AgentSessionRuntime`（见 18.9），不再显式报错。
- 剩余：`fork` 的扩展命令端到端用例可继续补；核心替换语义已由官方 runtime 承载。

### 18.5 W5 设置契约

- 设置页默认值与 pi `settings-defaults` 对齐：`steeringMode`/`followUpMode` 默认 `one-at-a-time`，`followUpMode` 枚举改为 `one-at-a-time|all`，`retry.enabled` 默认 true，`retry.baseDelayMs` 默认 2000。
- 会话构造前注入 `SettingsManager`（W0a 已完成）；`set_settings` 继续走 `applyOverrides + flush`，`set_thinking_level` 走 session 级真值。
- 模型 OAuth 登录面：M3 已接入 pi `ModelRuntime.login/logout`，见 18.11；登录时的对话框复用 extension UI 链路。

### 18.6 W6 历史与可移植性

- 新增 `get_entries` RPC：返回 append-only `sessionManager.getEntries()`，带 total/truncated。
- 新增 `clone_session` RPC：`SessionManager.forkFrom` 复制当前叶为止完整历史；后端 `/clone` 自动 resume 成活会话。
- 新增 `clear_queue` RPC：`session.clearQueue()` 清空 steer/followUp 队列并回执文本。
- 新增后端 `/entries`、`/clone`、`/queue/clear`；前端 API 已接。
- 新增 `import_session` RPC（**全局方法**，不要求目标会话已存在）：接受完整 pi JSONL 或裸 entries，逐行 `JSON.parse` 校验后交给 `SessionManager.forkFrom` 复制成新会话；清掉 fork 产生的临时 `parentSession`，会话 id 归一化为 32 位 hex。
- 新增后端 `POST /api/sessions/import`：先导入落盘，再用**同一个 cwd** `create_session(resume_session_id)` 恢复成活会话；cwd 不一致会导致 pi 的按 cwd 编码目录找不到文件。
- 前端会话标签栏新增“导入”入口：选 `.jsonl`（20MB 上限、最多同时 3 个会话），先解析并预览 entry 数，再可填会话名/目标 cwd、选择是否导入后立即切换；导入后刷新会话列表。
- 测试：`session-import.test.ts` 覆盖完整 JSONL、裸 entries、空/非法内容；`sessions-2.2e.test.ts` 覆盖 HTTP 导入 → resume → 详情消息数，并清理会话。
- 剩余：导入向导目前是单文件、单会话；批量多选/拖拽可后续增强。

### 18.7 回归结果

- `bun-sidecar`：443 pass / 0 fail（M1 runtime new/switch/fork 3 个、M3 纯逻辑 3 个、M4 热加载 1 个、secret 输入 1 个；原 435）。
- `bun-backend`：645 pass / 0 fail（M2 token 迁移/logout 1 个、M3 路由 3 个；原 641）。
- `web`：319 pass / 0 fail（新增 OAuth 登录超时 1 个）；`bun run build` 成功。
- 三端 `tsc --noEmit`：0 错。
- magpie flake 根因与修法：`startMagpieBootstrap` 的 3s 延迟回调会跨测试数据目录触发，把前一个测试的真实模型写进后一个测试的 `providers.yaml`。现在回调捕获调度时的 `MAXMA_DATA_DIR`，目录已切换就直接跳过；全量套件不再复现。
- `sessions-2.2e.test.ts` 的 afterEach 增加 `resetDbInitForTest()` 与 Windows `rmSync` 重试，避免测试会话的 DB/文件句柄把临时目录锁住（单跑也稳定）。

### 18.8 明确的未完成项

- 真实（联网）模型 OAuth：已用 OpenRouter 账号完成一次端到端登录/登出（见 18.15）；其它 provider（ChatGPT/Claude/Copilot 等）未逐个账号验证。
- 真实 MCP OAuth 刷新/重连未做端到端验证：M2 已完成旧 YAML → `mcp-auth.json` 迁移、双写、登出双清；pi 自己 refresh 的行为依赖真实 OAuth MCP server，本轮没有可用 server。
- 取消信任不会从当前会话移除已追加的项目技能（loader append-only）；已用 UI 文案明确“取消信任后需新建会话”。
- 导入向导仍是单文件；批量导入/拖拽未做。
- `fork` 的扩展命令路径复用官方 runtime，尚未加独立端到端测试；`newSession` / `switchSession` 已有测试。

### 18.9 M1 扩展命令 runtimeHost 会话替换

- 采用 pi 官方 `AgentSessionRuntime`（`switchSession` / `newSession` / `fork`），teardown/create/rebind 与 CLI 同语义；没有自建第二套替换桥。
- `MaxmaSessionOptions` 增加 `sessionManager` 与 `sessionStartEvent`：runtime 选好目标 `SessionManager` 后交给 `createMaxmaSession`，不再让它自己建一个。
- `MaxmaRuntimeHost` 只记录 `new/fork/resume` 原因；`rebindSession` 统一迁移：
  - `record.session`、`record.cwd`、`record.unsubscribe`；
  - `deps.sessions` 的 hub id（旧 id 删除、新 id 登记）；
  - 审批门、扩展 UI、submit_plan、自定义工具按新 session id 整套重建（`buildSessionFor`），避免审批/计划事件发到旧 id；
  - 旧审批/扩展对话框 `rejectAll`、旧 pending plan 取消；
  - 向**旧 id** 发 `session_replaced`，前端收到后刷新列表并切到新会话。
- 前端新增 `SessionReplacedEvent` 与 `sessionEvents` 处理；事件注册表登记，不再当未知事件丢弃。
- 测试：`ctx.newSession` 旧会话释放、新 id 注册、`session_replaced` 内容；`ctx.switchSession` 打开目标文件并迁移 hub id；`ctx.fork(entryId,{position:"at"})` 保留分叉点消息并迁移 hub id。`position:"before"` 的语义由 pi 官方 runtime 保证，不在 Maxma 侧重复实现。
- 真实验证发现：runtime `/new` 生成的 UUID 带连字符，Maxma 前端只认 32 位 hex。已在 `buildSessionFor`/`setRebindSession` 边界归一，`session-tree` 的 clone/fork 返回值也归一；否则 `session_replaced` 会被前端判为非法 id。

### 18.10 M2 MCP OAuth 原生化

- 新增 `bun-backend/src/routes/mcp-auth.ts`：pi `mcp-auth.json` 路径、`mcp__server|url` 键、读/写/删、旧 YAML 幂等迁移。
- OAuth 回调成功双写：旧 `mcp_oauth_tokens.yaml`（兼容旧界面）+ pi 原生 `mcp-auth.json`；保留 pi 已写入的 `clientInformation` 等字段。
- `GET /api/mcp/oauth/status/*` 优先读 pi，再退回旧 YAML，并返回 `source: pi|legacy|none`；`POST /api/mcp/oauth/logout` 双清。
- `mcp.ts` 把 YAML `oauth` 块（含 snake_case）翻成 pi `validateOAuth` 认识的 camelCase；HTTP server 无 Authorization header 时 pi 会走原生 OAuth。
- 前端 MCP 市场：已授权条目增加“登出”；状态类型补 `source`。
- 测试：旧 YAML token 迁移成 pi state、logout 双清、状态降级；旧测试的 `not_authorized` 形状同步 `source`。

### 18.11 M3 模型 OAuth 登录面

- 新增 `bun-sidecar/src/kernel/bridge/model-auth.ts`：`listModelAuthProviders` / `modelAuthStatus` / `loginModelProvider` / `logoutModelProvider`；直接调用 pi `ModelRuntime.login/logout`，不复制 provider OAuth。
- `AuthInteraction` 映射：`auth_url`/`device_code` 打开系统浏览器并 notify；`text/secret/manual_code/select` 转成既有 extension UI 对话框（10 分钟超时），无需第二套前端协议。secret 走新增的 `inputSecret`，前端渲染 password 框，不把密钥明文摊在对话框里。
- Windows 打开授权页不用 `cmd /c start`（URL 的 `&` 会被 cmd 当命令分隔符），改用 `rundll32 url.dll,FileProtocolHandler`。
- 新增 RPC `model_auth_providers` / `model_auth_status` / `model_login` / `model_logout`，登记进 `PI_RPC_METHODS`。
- 新增后端 `/api/model-auth/providers|status|login|logout`，要求活跃 `session_id`（ModelRuntime 挂在会话上）；前端 Provider 页新增“pi 内置 OAuth 登录”区块，登录/退出后刷新状态。
- 前端 `timeoutForUrl` 为 `/model-auth/login` 单独放宽到 610s；否则 HTTP 层 30s 先 abort，用户还在浏览器里授权，后端却已收不到结果。
- 测试：sidecar 只列 OAuth provider、未知 provider/无 OAuth provider 明确报错；后端缺 session/provider 门禁、RPC 转发、502 透传。

### 18.12 M4 项目技能热加载

- 根因：`DefaultResourceLoader.additionalSkillPaths` 在构造时固定；信任后仅 `session.reload()` 不会补 `<cwd>/.agents/skills`。
- `reload_session_resources` 在重新判定信任后，对已信任且 `skills_enabled !== false` 的会话调用官方 `resourceLoader.extendResources({skillPaths:[...]})`，再 reload；不重建会话、不丢历史。
- 取消信任是 append-only 的已知边界：当前会话不会移除已追加路径；能力页文案明确“取消信任后需新建会话才能彻底移除”。
- 前端信任按钮在“信任此项目”后自动调用 `reloadSessionResources(activeSessionId)`。
- 测试：临时项目 `.agents/skills/hot-skill` 在未信任时不加载；写入信任记录并 reload 后出现在 `resourceLoader.getSkills()`。

### 18.13 M5 导入向导增强

- 会话标签栏“导入”从直接上传改为先读文件、逐行 `JSON.parse` 预检、统计 entry 数，再弹向导。
- 向导可填会话名、目标 cwd，勾选“导入后立即切换”；cwd 留空仍用后端当前目录，避免旧行为退化。
- 导入仍走 `POST /api/sessions/import`（导入落盘 + 同 cwd resume），不覆盖当前会话；保留 20MB 与最多 3 标签限制。
- 未做：批量多选、拖拽、entry 类型分布预览。

### 18.14 真实模型连通验证（2026-12-13，spark-x2.6）

- 直连端点：`https://maas-api.cn-huabei-1.xf-yun.com/v2/chat/completions`，`model=spark-x2.6`，`stream=false`；HTTP 200，返回 `连通正常。`，usage `prompt=30 / completion=39`（含 reasoning 34）。
- Maxma 真实链路：用 `handlePiCreateSession` 以自定义 provider（`base_url=.../v2`、`provider_type=openai`）创建 in-memory 会话，再走 `prompt` RPC；返回 `Maxma 真实验证通过。`，事件序列含 `thinking_start/thinking_delta/token/answer/done`，证明流式与思考增量都经过 Maxma 事件层。
- M1 真实替换：同一会话执行扩展 `ctx.newSession()`，首轮返回 `第一轮通过。`；`session_replaced` 后新会话第二轮返回 `替换后通过。`，旧 hub 条目移除、新条目登记。测试用 API key 只放在进程环境变量，未写入 `providers.yaml` 或仓库。
- 真实验证发现并修复：pi `AgentSessionRuntime.newSession` 由 `SessionManager.create/inMemory` 生成带连字符的 UUID，而 Maxma 前端 `isValidSessionId` 只认 32 位 hex；已在 runtime 边界归一，并同步修正 `session-tree` 的 `clone_session`/`fork_session` 返回值，测试加正则断言。
- 本次 spark 验证不覆盖 M3（API key 不是 OAuth）和 M2 真实 MCP OAuth；M3 的独立真实账号验证见 18.15，M2 仍缺 OAuth MCP server。

### 18.15 真实模型 OAuth 登录/登出（2026-12-13，OpenRouter）

- 用隔离数据目录启动完整 `bun-backend` + 前端，打开 `/providers`，点击 `Sign in with OpenRouter`；后端 `POST /api/model-auth/login 200`，日志出现 pi 的本地回调监听、`auth_url` notify 和 `input` 兜底对话框，证明 M3 的 `AuthInteraction → extension_ui_request` 链路在真实浏览器授权下可走通。
- 授权完成后 `<agentDir>/auth.json` 写入 `openrouter` OAuth 凭据；`GET /api/model-auth/status?provider=openrouter` 返回 `configured=true`、`using_oauth=true`、`auth_status.source="stored"`；页面显示 `1 个已登录` / `OAuth 已登录`。
- 点击退出后 `POST /api/model-auth/logout` 返回 `{ok:true}`，`auth.json` 变为 `{}`，再次查询状态 `configured=false`；隔离目录随后整体删除，真实 token 未写入仓库或用户数据目录。
- 真实验证发现并修复：退出后页面立即刷新仍可能读到 ModelRuntime 的旧快照，显示“OAuth 已登录”；重进页面才变 0。已在登录/退出成功后做本地状态收敛（`markModelAuth`）；用隔离环境再跑一次“已登录 → 退出”，页面立即变 `0 个已登录` / `未登录`，无需重进。
- M2 的真实 OAuth MCP server 仍未验证；没有 server 就无法诚实地把 MCP token 迁移/refresh 标成通过。

---

## 19. 第二轮审计：剩余可优化项（2026-12-13，未执行）

> 已过滤 M1–M5 已完成项与“M2 真实 OAuth”这个待外部 server 的验证项。下面按“对 pi 优势的损失”排序，不把宿主 UI 差异算成缺口。

### 19.1 P0：引擎还停在 pi 1.5.0，落后 5 个 minor

- 当前 `bun-sidecar/package.json`、`bun-backend/package.json` 全家桶均钉在 `@earendil-works/* 1.5.0`；npm 最新已到 `1.10.0`（2026-12-11）。
- 1.6–1.10 的上游修复直接命中 Maxma 已接的能力：
  - `tool_search` 加载的 MCP 工具在 resume / reload 后丢失（1.6.0，上游 #11996）——W1 的 deferred 工具发现正好依赖它。
  - RPC `new_session` / `switch_session` / `fork` 重复执行扩展 `session_start`、丢 diagnostics（1.6.0，上游 #10470）——M1 的 runtimeHost 替换正好走这三条。
  - 同一进程第二次登录 Anthropic / OpenAI Codex / Radius 报 `State mismatch`（1.8.0，上游 #12724）——M3 已把“退出再登录”做成常规路径。
  - MCP OAuth 回调收到非 URL target 时抛异常，而不是回 400（1.9.0）。
  - 1.8 增加 MCP 2026-07-28、`pi.appendUsage()`；1.9 增加 codemode `api()`；1.10 增加 pending namespace。这些是新能力，不是单纯修 bug。
- 静态对比 1.5.0 与 1.10.0 的 `AgentSession` / `AgentSessionRuntime` 公开 d.ts，初查没有公开方法删除，只有新增（如 `takeUnreportedDiagnostics()`）；升级风险主要在依赖链、1.10 codemode breaking change 与内建扩展行为，而不是主会话 API 大改。
- 建议单独开 `feat/pi-1.10-upgrade`：全家桶统一到 1.10.0（新增 `@earendil-works/pi-schema`），先跑三端测试/tsc/build，再补四条针对性回归（resume 后 deferred 工具、新/切/分叉不重复 session_start、二次 OAuth 登录、MCP OAuth 异常回调），最后跑真实 spark + OpenRouter。**这条不做，“完美继承”就只能停在 1.5 的能力面。**

### 19.2 P1：斜杠菜单看不到技能命令

- pi 的 `get_commands` 口径是“扩展命令 + prompt templates + skills”，技能命令名形如 `skill:<name>`。
- Maxma 的 `rpcGetCommands()` 只读 `extensionRunner.getRegisteredCommands()`；前端另取 `list_prompt_templates` 补模板，但从未把 `resourceLoader.getSkills()` 合并进来。
- 结果是 `/skill:<name>` 只能盲打，新装技能在 UI 里没有入口；这削弱了 pi 技能体系的可发现性。
- 建议：后端按 pi 口径聚合三类命令并标 `source: "skill"`；前端把 `source` 正确映射为“技能”而不是统一显示“扩展”；补一条“临时技能出现在 get_commands”的测试。

### 19.3 P1：清缓存/换设备后，历史只剩纯文本

- `get_messages` 目前把 content 里的 text block 拼成字符串，工具调用、工具结果、图片、自定义消息、压缩摘要都没有结构化返回。
- 前端 `backendMessagesToTurns()` 也明确跳过 tool 消息；清掉 localStorage 或换设备后，历史里的工具卡片、附件、扩展消息会消失，只剩用户/助手文本。
- W6 已经接了 `get_entries` 与 JSONL 导入，但前端没有用 append-only entries 重建完整轮次；这是“可移植性”最后一段。
- 建议：新增 `get_session_turns` 投影 RPC（或扩展 `get_messages` 返回 structured blocks），从 entries 还原 user/assistant/tool/custom/compaction；前端按同一渲染器恢复。验收：导入一个含工具调用与图片的 JSONL，刷新后工具卡片仍在。

### 19.4 P1：手动压缩永远显示“上下文无需压缩”

- `rpcCompact()` 的契约仍沿用旧版 `removed_count`，pi 语义下恒返回 `0`；`web/src/components/chat/slashCommands.ts` 用 `removed_count > 0` 判断，导致每次成功压缩都提示“上下文无需压缩”。
- pi `CompactionResult` 提供 `tokensBefore` / `estimatedTokensAfter`，这才是压缩效果的真实指标。
- 建议：回执增加 `tokens_before` / `tokens_after`，前端改成“已压缩：X → 约 Y tokens”；自动压缩的 `context_compressed` 事件也用同一口径，不再显示“移除 0 条消息”。

### 19.5 P1：设置页改了队列模式/缓存预热，当前会话不一定生效

- `rpcSetSettings()` 只做 `applyOverrides + flush`。
- pi 的 `AgentSession.steeringMode` / `followUpMode` 是构造时从 settings 同步到 agent 的（`syncQueueModesFromSettings()`），之后改 settings 不会自动改 agent；`cacheWarming` 也需要 `setCacheWarmingMode()` 才会触发 `onModeChanged()`。
- 结果是设置页看起来改成功，当前会话仍按旧模式排队/预热，直到新建会话。W5 只修了默认值和构造前注入，没修这条热生效路径。
- 建议：`set_settings` 对 `steeringMode` / `followUpMode` 调 `session.setSteeringMode()` / `setFollowUpMode()`；对 `cacheWarming` 调 `setCacheWarmingMode()`；补一条“改设置后当前会话 getter 变化”的测试。

### 19.6 P2：会话树只“切过去”，没有分支摘要和编辑回填

- 后端 `navigate_tree` 已支持 `summarize`，也把 pi 返回的 `editor_text` 透传出来；但前端 `SessionTreeDialog` 固定传 `summarize=false`，API 类型也没声明 `editor_text`，选中用户消息后不会把原文放回输入框。
- pi 的 `/tree` 语义是“切到该节点 + 可摘要离开的分支 + 若是用户消息则回填编辑器”，Maxma 目前只完成了第一半。
- 建议：树对话框加“摘要离开的分支”选项；`navigateTree` 返回 `editor_text` 时回填 composer；顺手补标签编辑（pi 有 `appendLabelChange`，当前只读展示）。

### 19.7 P2：子 Agent 的 token/成本没进父会话统计

- `subagent.ts` 已经从子会话结果里取 `usage`，但只放在工具返回值里，没有写入父会话的 usage ledger / `SessionManager.appendUsage()`。
- 结果是父会话的 `get_session_stats()`、成本脚注、活动页统计都漏掉子 Agent 的模型调用；并行子任务越多，偏差越大。
- 建议：每个子任务结束后用父 `sessionManager.appendUsage("subagent", provider, model, usage)` 记账（1.5 已有该 API；升级 1.8 后也可走 `pi.appendUsage()`），并在结果里保留 per-task usage 供 UI 展示。

### 19.8 P2：闲置回顾把“回顾提示”写进了真实会话

- `rpcSessionRecap()` 为了拿摘要，直接 `session.prompt("请简要回顾当前对话…")`；`suppressEvents` 只压制事件，不阻止 user/assistant 消息落盘和进入后续上下文。
- 每次闲置回顾都会给真实会话增加一轮隐藏问答；回顾期间还会全局压制事件，若用户恰好发消息，流式事件可能被吞。
- 建议：改成不落盘的摘要调用（`generateSummary` 或独立 in-memory 子会话读取父上下文快照），并确保父会话 entry 数不变；补一条“recap 后 session entries 不增加”的测试。

### 19.9 P3：可后续补的边角

- `get_entries` 仍是一次性 `slice(-limit)`，没有 `since` 游标/分页；超长会话恢复时无法增量拉取。
- 没有 `get_last_assistant_text` RPC，`/copy` 只能逐条点复制；pi 有官方 `getLastAssistantText()`。
- 没有 pi 包管理入口（npm/git/local package 的安装、更新、禁用）；若要让用户直接吃 pi 生态，需要产品化 `packages` 设置与信任边界。
- 没有 scoped models / `cycleModel` 的 Web 对应物；多模型轮换仍是 CLI 优势。
- 会话树标签只读，未接 `appendLabelChange`。

### 19.10 建议执行顺序

1. **先做 19.4 / 19.5 / 19.2**：都是小切口、可测试、直接修用户可见错误。
2. **再做 19.1 升级 spike**：单独分支，不和其他功能混；升级通过后再评估 19.3 / 19.7 是否能用新 API 简化。
3. **最后做 19.3 / 19.6 / 19.8**：历史保真、树体验、回顾去污染，改动面较大但收益长期。
4. 19.9 按产品优先级排，不阻塞主线。

## 20. 第二轮优化执行记录（2026-12-13）

按 §19.10 的顺序执行 N1–N7；M2 的真实 MCP OAuth 按用户要求暂缓。

### 20.1 N1 手动压缩回执

- `rpcCompact()` 改为返回 `tokens_before` / `tokens_after`，`removed_count` 保留为 0 兼容旧客户端；`/api/sessions/:id/compact`、`/compress` 与前端类型同步。
- `/compact` 提示改为 token 变化；自动压缩 `compaction_end` 事件增加 `after_tokens`，轮次内文案优先显示前后 token。
- 新增 sidecar compact 回执测试；更新 backend 路由精确响应与 contract snapshot。

### 20.2 N2 设置热生效

- `set_settings` 对 `steeringMode` / `followUpMode` 走 `setSteeringMode` / `setFollowUpMode`，对 `cacheWarming` 走 `setCacheWarmingMode`；非法枚举在落盘前拒绝。
- 测试断言当前会话 `session.steeringMode` / `followUpMode` 立即变化、`get_settings` 读回新值，非法值不改状态。
- 设置页“缓存预热”说明从“仅全局生效”改为“保存后当前会话立即生效”。

### 20.3 N3 技能命令进入斜杠菜单

- `get_commands` 现在聚合扩展命令与 `resourceLoader.getSkills().skills`，技能命名为 `skill:<name>`，`source: "skill"`，并按名称去重。
- 前端命令类型新增 `skill` 来源，补全列表显示“技能”标签，选中后插入 `/skill:<name> `。

### 20.4 N4 升级 pi 1.10.0

- `bun-sidecar` / `bun-backend` 的直接依赖与 overrides 全部升到 `1.10.0`，补 `@earendil-works/pi-schema`；`PI_ENGINE_VERSION` 同步。
- 1.10 新增 provider api `google-interactions`，已登记进 `PI_PROVIDER_APIS`，避免运行时把新 api 名判成非法。
- 回归中发现并修复：`google-interactions` 契约对账失败、`compaction_end` 快照新增字段。
- **真实模型验证**：用 `spark-x2.6` 直连 `https://maas-api.cn-huabei-1.xf-yun.com/v2` 创建 pi 1.10.0 会话，返回 `pi110 通过。`，事件链覆盖 `agent_start → turn_start → message_start/update/end → turn_end → agent_end → agent_settled`。验证脚本与临时目录已清理，API key 未落盘。

### 20.5 N5 历史保真

- `get_messages` 在原有 `{role, content, usage, provider, model, timestamp}` 上增加结构化 `blocks`（text/thinking/toolCall/image），`toolResult` 增加 `tool_call_id` / `tool_name` / `is_error` / `duration_ms`。
- backend 角色映射新增 `toolResult → tool`；前端 `backendMessagesToTurns` 按 blocks 重建思考块与工具卡，按 `tool_call_id` 把结果贴回调用；孤儿工具结果保留为工具卡；`custom` 消息保留为系统事件。
- 新增 sidecar 结构化历史测试与前端“工具调用 + 结果重建”测试。

### 20.6 N6 会话树摘要与编辑回填

- `navigateTree` API 类型补 `editor_text`；树对话框新增“切走未总结的分支时生成摘要”开关（默认开），导航时透传 `summarize`。
- pi 返回 `editor_text` 时通过 `maxma:set-composer` 回填输入框并聚焦；`cancelled` 时明确提示，不再假装切换成功。

### 20.7 N7 闲置回顾去污染

- `session_recap` 不再调用 `session.prompt`，改用 `generateSummary` 对当前消息做一次性摘要；不 append entry、不发会话事件、不压全局事件。
- 空会话直接返回空 recap；超时/鉴权失败返回空串。新增测试锁“回顾失败时父会话 entry 数与消息数不变”。
- 说明：当前通过 pi 的 `_getSummarizationRequestAuth` 取摘要请求鉴权（私有方法）；升级引擎时需用契约测试兜住，若上游移除要切换到公开鉴权入口。

### 20.8 回归结果

- `bun-sidecar/tests`：448 pass / 0 fail。
- `bun-backend/tests`：645 pass / 0 fail。
- `web/tests`：312 pass / 0 fail。
- `bun-sidecar` / `bun-backend` / `web` 三端 `tsc --noEmit`：0 错。
- `bun run --cwd web build`：成功（仅既有 chunk size warning）。
- 真实 `spark-x2.6` + pi 1.10.0 会话：通过。

### 20.9 仍未覆盖

- M2 真实 MCP OAuth：用户明确暂缓；仓库仍无 OAuth MCP server。
- 19.7 子 Agent usage 入父账本：不在本轮 N1–N7 顺序内，未改。
- N5 图片块已随 `blocks` 返回，但前端工具卡尚未渲染图片；自定义消息目前以系统事件展示，未做专用卡片。
- N6 标签编辑（`appendLabelChange`）仍是只读，未接写入。
- N4 的 codemode / MCP 协议变化只跑了现有自动化与真实简单对话，未对真实 OAuth MCP server 做端到端。

## 21. 第三轮 R0–R4 执行记录（2026-12-13）

按 §19.10 的顺序执行 R1 → R2 → R3 → R4；R0 基线复位与 UI 冒烟在四项完成后执行。

### 21.1 R1 子 Agent 用量进父会话统计

- `subagent` 工具结果新增顶层 `usage`，由各子会话的完整 `Usage`（input/output/cacheRead/cacheWrite/totalTokens/cost）逐项求和；原简化 `usage` 继续给模型/UI。
- 依据 pi 的调用链：`AgentToolResult.usage` → `createToolResultMessage().usage` → `toolResult.message.usage` → `getSessionStats()` 的 `toolResults` 分支累加。未用中途 `appendUsage()` 改 leaf，避免打乱父会话分支。
- 新增 `combineSubagentUsage()`；测试断言两个子会话 usage 求和为 input 20 / output 8 / cacheRead 4 / cacheWrite 2 / totalTokens 34，cost 各项翻倍。
- 提交：`c8f3bf3c feat: account subagent usage in parent session stats (R1)`。

### 21.2 R2 会话树标签编辑

- 新增 RPC `set_tree_label`：`target_id` 必填；`label` 去空白并截断 120 字，空串清除；调用官方 `appendLabelChange`，保持 append-only。
- 新增 `PUT /api/sessions/:sessionId/tree/label`；前端 API `setTreeLabel`；会话树每行新增“标签”按钮与内联输入（Enter 保存 / Esc 取消），保存后重新拉树。
- sidecar 测试覆盖写入、回显、清除与未知 entry 报错；三端 `tsc` 通过。
- 真实 UI 冒烟：在现有会话给 `b01da393` 写入“R2冒烟”，树节点立即回显；随后清空并提示“标签已清除”。append-only 会在该会话留下两条 label entry（一条设置、一条清除），不影响消息内容。
- 提交：`551c1fdf feat: edit session tree labels from dialog (R2)`。

### 21.3 R3 工具结果图片渲染

- `backendMessagesToTurns` 把 `toolResult.blocks` 的 image 块挂到对应 `ToolCall.images`（孤儿工具结果同样保留）；无文本时 output 回落为 `[图片]`。
- `ToolCall` / `Step` 增加 `images`；工具卡展开后按 `data:<mime>;base64,...` 渲染缩略图（`max-h-40 max-w-60`、`loading=lazy`）。
- 测试覆盖“图片归到对应工具卡”和“孤儿结果保留图片”；提交 `acc06a2e feat: render images from tool results in step cards (R3)`。

### 21.4 R4 `/copy` 与最后回答读取

- 新增 RPC `get_last_assistant_text`：从当前分支末尾倒查最后一条含非空 text 的 assistant，返回 `{text,timestamp}`，不改会话。
- 新增 `GET /api/sessions/:sessionId/last-assistant-text` 与前端 API；`/copy` 优先读引擎，失败回退当前轮/历史 `finalAnswer`，经 `safeCopyText` 写剪贴板。
- sidecar 测试覆盖跳过 toolResult、取最后 assistant 文本；提交 `23011504 feat: add /copy backed by last assistant text rpc (R4)`。

### 21.5 R0 回归与真实 UI 冒烟

- `bun-sidecar/tests`：450 pass / 0 fail。
- `bun-backend/tests`：645 pass / 0 fail。
- `web/tests`：313 pass / 0 fail。
- 三端 `tsc --noEmit`：0 错；`bun run --cwd web build` 成功（仅既有 chunk size warning）。
- 用最新代码重启 `127.0.0.1:8001`（`v2.8.12`，pi `1.10.0`，27 个原生工具），`/api/health` 正常；对话页、模型页加载正常。
- `/copy` 在真实会话中返回“已复制最后一条回答（30 字）”，剪贴板写入成功。
- 会话树标签在真实 UI 完成“写入→回显→清除”闭环（见 21.2）。

### 21.6 本轮仍未覆盖

- R1 没有跑“真实模型触发 subagent 后父 `getSessionStats()` 增长”的端到端；当前证据是单测求和 + pi 源码调用链（`agent-loop.js` 的 `createToolResultMessage` 与 `getSessionStats` 的 toolResult 分支）。
- R3 未在真实带图工具结果上做浏览器截图验证；当前证据是转换单测与工具卡渲染代码。
- R5 `scoped models / cycleModel`、R6 pi 包管理、R7 真实 MCP OAuth 仍未开始；R7 按用户要求暂缓。

## 22. Spark x2.6 真实模型验收（2026-12-13）

端点 `https://maas-api.cn-huabei-1.xf-yun.com/v2`，模型 `spark-x2.6`。验收通过临时 provider `spark-acceptance` 接入宿主，不写入仓库；验收后已删除临时 provider 与测试会话。

### 22.1 首次验收发现真实缺陷：子 Agent 不继承父会话当前模型

- 父会话切到 `spark-acceptance/spark-x2.6` 后正常回答 `SPARK_ACCEPTANCE_OK`。
- 父模型调用 `subagent` 时，子 Agent 报 `No API key found for openai`，任务失败。
- 根因：`createSubagentTool` 在**会话创建/工具装配时**捕获 `resolved.model`；前端每轮通过 `payload.provider_id/model_name` 切模型只改父 `session.model`，子 Agent 仍拿装配时的默认模型与鉴权。
- 修复：`CreateSubagentToolDeps` 增加 `getModel()`，建子会话时实时读取父会话当前模型；`bridge-pi.ts` 两处装配都传 `getModel: () => record.session.model`。
- 新增测试锁“父会话切模型后，新建子会话拿到的是新模型，而不是装配时模型”；sidecar 451 pass / 0 fail。
- 提交：`98552c16 fix: make subagents inherit the parent's current model`。

### 22.2 R1 真实用量入父账本

修复后同一会话（`bdb4bbdb52834c379fe4c96ccab9da1c`）验证：

- 子 Agent 返回 `SUBAGENT_ECHO_OK`；`subagent` 工具结果 `usage` 为 input 1868 / output 84 / cacheRead 192 / totalTokens 2144。
- 父会话 stats 从 simple 轮后的 input 9036 / output 28 / cacheRead 10560，变为 subagent 轮后的 input 11175 / output 222 / cacheRead 49984。
- 增量与消息级 usage 逐项对得上：input +2139 = 父工具调用 104 + 子 Agent 1868 + 父收尾 167；output +194 = 67 + 84 + 43；cacheRead +39424 = 19584 + 192 + 19648。
- 结论：R1 的“子 Agent 用量进父会话统计”在真实 spark-x2.6 会话中成立。

### 22.3 R3 工具结果图片在真实会话与 UI 中渲染

- 用 `read` 读取 `spark-probe.png`，工具结果 `blocks` 同时包含 text 与 image，image 为 `image/png`、base64 长度 2272。
- 浏览器真实会话中展开工具卡，出现 `工具结果图片 1` 的 `<img>` 缩略图；说明 N5 的 blocks → R3 的 ToolCall.images → Step 图片渲染链路打通。
- 说明：`spark-x2.6` 当前不支持视觉输入，模型只看到“Read image file [image/png]”，但这不影响工具结果图片进入宿主与 UI 渲染。

### 22.4 R4 `/copy` 真实回答复制

- 最后一条 assistant 文本为图片读取说明，长度 79 字；`GET /last-assistant-text` 返回同一文本。
- 在真实会话输入 `/copy`，提示“已复制最后一条回答（79 字）”，与文本长度完全一致，`safeCopyText` 成功。

### 22.5 清理

- 临时 provider `spark-acceptance` 已通过 API 删除（API key 未写入仓库）。
- 测试会话 `c58ecf19f3fe4ded84d07ea2aadc6574`（首次失败诊断用）与 `bdb4bbdb52834c379fe4c96ccab9da1c`（正式验收）已删除。
- `spark-probe.png` 与临时验收脚本位于临时/验证目录，验收后清理。

## 23. 第四轮 S1–S7：继承缺口闭环（2026-12-13）

本轮从“Maxma 作为 pi 1.10.0 客制化宿主”继续审计，确认并修复 6 个继承缺口。提交拆为两个：`a9048366`（S1/S2）与 `be51203c`（S3–S6）。S7 回归、真实模型验收和真实 UI 验收在本轮完成。

### 23.1 S1/S2 子 Agent 权限边界与多轮用量

**问题**

- `SUBAGENT_TOOL_NAMES` 原先包含 `bash`；子会话使用 `permissionMode: "auto"` 且没有审批扩展，父会话只审批一次 `subagent` 后，子 Agent 的每条 bash 都不再逐条确认。
- `readResult()` 只倒查最后一条 assistant 的 `usage`；子 Agent 先调工具再回答时，前面轮次的 token/成本漏记账。原有单测和 Spark 验收都只有一条 assistant，属于假绿。

**修复**

- 只读子 Agent 默认工具收敛为 `read`、`grep`、`find`、`ls`；`writable=true` 只追加 `write`、`edit`。
- 新增顶层 `allow_bash`（默认 false），只有显式为 true 才下发 `bash`；`writable + bash` 时系统提示明确“bash 不是沙箱，命令必须留在 worktree”。
- `readResult()` 改为汇总当前分支全部 assistant 消息的 `usage`，结论文本仍取最后一条 assistant；新增 `sumUsages()`，`combineSubagentUsage()` 复用。
- 新增测试：多轮 usage 10/4/2/1 + 20/8/4/2 汇总为 input 30 / output 12 / cacheRead 6 / cacheWrite 3 / totalTokens 51；三种 `subagentToolNames()` 工具表；默认不授予 bash、`allow_bash=true` 才授予。定向测试 15 pass / 0 fail。

**边界**

- 子会话仍使用 `permissionMode: "auto"`；默认没有 bash 后，风险面已收敛，但审批卡尚未单独标注“高风险能力”。多轮 usage 目前由单测覆盖，尚未用真实 Spark 子 Agent 重新跑多轮场景。

### 23.2 S3 Runtime 诊断与模型回退

**问题**

- `servicesFor()` 两处写死 `diagnostics: []`，没有 `takeUnreportedDiagnostics()`，也没有把 `modelFallbackMessage` 送到前端；设置警告、资源诊断、模型回退可能静默消失。

**修复**

- 新增 `bun-sidecar/src/kernel/session-diagnostics.ts`：从 `settingsManager.drainErrors()`、扩展 errors/warnings、skills/prompts/themes diagnostics 收集，按 `type + message` 去重，单条截断 2000 字。
- `servicesFor(targetSession, targetCwd, diagnostics)` 接收真实诊断；初始会话和 replacement factory 都回填。
- 新增 `reportRuntimeDiagnostics(targetId)`：在 `session_replaced` 之前向旧 session id 发 `session_diagnostics`，附带 `takeUnreportedDiagnostics()` 与 `modelFallbackMessage`，避免前端切走后收不到。
- `create_session` 响应固定增加 `diagnostics` 和 `model_fallback`；WS 事件登记到 `MAXMA_ENGINE_WS_EVENTS`；Web 创建/恢复会话和事件处理都逐条 toast，并写入最近 turn 的 system event。

**真实验收**

- 重启后 `POST /api/sessions` 返回真实诊断：
  - `技能资源诊断 C:\Users\Libai\.agents\skills\multi-agent-governance\SKILL.md：description is required`
- 该 warning 来自用户全局技能，不是测试伪造，说明诊断链路已真实打通。
- `model_fallback` 字段已固定出现在响应中；本轮没有人为制造模型回退，因此只验证了形状与接线，未验证真实回退文案。

### 23.3 S4 `/compact` 自定义摘要指令

**问题**

- sidecar `rpcCompact` 支持 `custom_instructions`，但前端固定 `compactSession(sid, 20)`，后端路由只转 `keep_last`，用户输入被吞。

**修复**

- `compactSession(id, keepLast, customInstructions?)` 第三参数；有内容时发送 `{ custom_instructions }`，空内容保持旧 `{}` 兼容。
- `/compact [摘要要求]` 的 `args.trim()` 透传；后端路由解析、trim、最长 4000 字，超长 400，空 body 兼容旧客户端。
- 帮助文案更新；新增 `bun-backend/tests/session-compact.test.ts` 3 pass（透传、空 body、400 字边界）。

**真实验收**

- 在 Spark x2.6 真实长会话中调用 `POST /api/sessions/:id/compact?keep_last=20`，返回 HTTP 200：`tokens_before=22804`，`tokens_after=14521`，`split_turn=true`，`summarized_turns=1`，`kept_turns=1`。
- 摘要真实包含自定义要求中的 `ALPHA-731`、`R-9`、`12 月 20 日`、`12 月 18 日`。
- 为了让短会话达到真实压缩条件，验收时临时把 `compaction.keepRecentTokens` 设为 100；验收后已删除该设置覆盖并重启。自定义指令行为与保留预算无关。

### 23.4 S5 扩展 UI fire-and-forget

**问题**

- pi RPC 支持 `setStatus`、`setWidget`、`setTitle`、`set_editor_text`，Maxma `extension-ui.ts` 全部 no-op；Web 只处理对话框和 `notify`。

**修复**

- `extension-ui.ts` 发送 `extension_ui_request`：
  - `setStatus`：`statusKey` / `statusText`，空值清空。
  - `setWidget`：只支持字符串数组，`widgetKey` / `widgetLines` / `widgetPlacement`，默认 `aboveEditor`。
  - `setTitle`：`title`。
  - `setEditorText` / `pasteToEditor`：`text`。
- Web `extensionUi` store 按 session 保存 `statuses`、`widgets`、`editorText`；`ExtensionUiChrome` 在输入框前后渲染；`ChatInput` 消费预填并聚焦；删除会话时回收。
- 新增 `extension-ui.test.ts` 11 pass 和 `extensionUiStore.test.ts` 4 pass。

**真实验收**

- 临时扩展 `/s5-probe` 在真实浏览器中同时触发四条链路。
- AX 观察到页面标题 `S5_TITLE_OK`、状态行 `S5_STATUS_OK`、`aboveEditor` / `belowEditor` 两组挂件、输入框预填 `S5_EDITOR_TEXT_OK`，并收到 `S5_NOTIFY_OK` 通知。
- 临时扩展已删除，服务已重启为无临时扩展配置。

### 23.5 S6 设置项真实消费

**问题**

- `hideThinkingBlock` 与 `branchSummary.skipPrompt` 只出现在 `SettingsView.tsx`，Web 渲染/树导航没有消费，属于安慰剂设置。

**修复**

- 新增 `useSetting(key, default)`：首次挂载读真值，监听 `maxma:setting-changed` 即时更新；`SettingsView` 乐观更新和失败回滚都派发事件。
- `hideThinkingBlock`：`ChatWindow` 读取并传给 `TurnBlock`，隐藏时 `thinkings` 置空；非推理模型的答案正文不受影响。
- `branchSummary.skipPrompt`：`SessionTreeDialog` 读取；`resolveBranchSummary(skipPrompt, summarize)` 在 skipPrompt=true 时强制 false；隐藏摘要复选框并显示说明。
- 契约 `consumer` 改为 `maxma`，指向真实消费者；`engine-boundary` 16 pass。
- 新增 `branchSummary.test.ts` 2 pass。

**真实验收**

- `hideThinkingBlock=true`：真实 Spark 轮次只显示答案，无 `思考` 折叠块。
- `hideThinkingBlock=false`：同一轮次出现 `思考` 折叠块和模型推理文本。
- `branchSummary.skipPrompt=true`：分支对话框不再出现摘要复选框，显示“已在设置中跳过分支摘要询问，切走分支时默认不生成摘要。”

### 23.6 S7 回归与证据

- `bun test bun-sidecar/tests`：457 pass / 0 fail，25 snapshots，2122 expect，24.44s。
- `bun test bun-backend/tests`：648 pass / 0 fail，3618 expect，54.83s。
- `bun test web/tests`：319 pass / 0 fail，1567 expect，538ms。
- `bun run --cwd bun-sidecar tsc --noEmit`：0 错。
- `bun run --cwd bun-backend tsc --noEmit`：0 错。
- `bun run --cwd web tsc --noEmit`：0 错。
- `bun run --cwd web build`：成功（仅既有 chunk 体积 warning）。
- 日志：`dev_docs/validation/2026-12-13/s3-s6-sidecar.log`、`s3-s6-backend.log`、`s3-s6-web.log`；真实 UI 证据：`dev_docs/validation/2026-12-13/s3-s6-real-ui.md`。

### 23.7 清理与仍存边界

- 临时 provider `spark-acceptance` 已删除，API key 未写入仓库、日志或记忆。
- 测试会话（S4 长会话、S5 扩展会话、S3 诊断会话等）已删除；测试扩展和 `settings_overrides.json` 已清理；8001 已重启为 `v2.8.12` / pi `1.10.0` / 27 个原生工具。
- 仍存边界：
  - R5 `scoped models / cycleModel` 已完成，见 §24。
  - R6 pi `DefaultPackageManager` / packages 入口未开始；Maxma 扩展市场与 pi packages 不是同一套。
  - R7 真实 MCP OAuth 未验证，用户已明确暂缓；`mcp_servers.yaml` 仍只有 stdio filesystem。
  - M2 真实 MCP OAuth 仍暂缓；本轮没有在浏览器走真实账号授权。
  - `get_entries` 的 `since` 增量游标、`abort_retry`、`cycle_thinking_level`、用户 shell 模式等低优先级项仍未做。
  - S3 `model_fallback` 只验证了字段形状与 WS 接线，未真实制造模型回退；S1/S2 多轮子 Agent usage 只有单测覆盖，尚未重新跑真实 Spark 多轮子 Agent。

## 24. R5：scoped models / enabledModels / cycleModel

**问题**

- pi 1.10.0 已公开 `Settings.enabledModels`、`resolveModelScopeWithDiagnostics()`、`AgentSession.setScopedModels()` 与 `cycleModel()`；Maxma 只在设置契约里登记了 `enabledModels`，没有消费面。
- 自定义渠道 `resolvePiModel()` 只注册当前选中的单个模型，同渠道其它模型不在 `ModelRuntime` 里；即使抄了 `enabledModels`，scope 也解析不到。
- 输入框没有“下一个模型”入口，模型页没有范围编辑。

**实现**

- `kernel/model.ts`
  - 新增 `MaxmaModelCatalogEntry` / `registerMaxmaModelCatalog()`：把后端下发的同一渠道全部模型一次注册进 runtime；opencode-zen / kilo-free 的传输注册函数改为接受模型数组，避免逐次 `registerProvider()` 互相覆盖。
  - 新增 `resolveMaxmaModelScope()`：空模式 = 不限制；非空模式走 pi 官方 `resolveModelScopeWithDiagnostics()`，原样返回 `ScopedModel[]` 与诊断。
  - 免费车道（opencode-zen / kilo-free）在没有用户 key 时写入 `maxma-free` 哨兵运行时密钥，只为通过 pi 的 `getAvailable()` 可用性判定；传输层仍分别固定 `Bearer public` / 剥掉 Authorization，不改变请求头语义。
- `kernel/types.ts` / `kernel/pi-session.ts`：`MaxmaSessionOptions.scopedModels` 直通官方 `CreateAgentSessionOptions.scopedModels`。
- `kernel/bridge-pi.ts`：仅在配置了 `enabledModels` 时读取后端 `model_catalog`，注册全渠道模型；解析 scope 后放进 `baseOptions`；scope 诊断并入 `create_session` 响应的 `diagnostics`。
- `kernel/bridge/model-scope.ts` + `cycle_model` RPC：按 `enabledModels` 或请求携带的最新 `patterns` 解析 scope；设置 `setScopedModels()` 后调官方 `cycleModel(direction, {persist:false})`；范围非空但零命中时明确报错，不退化成“全部模型”静默循环。
- 后端 `POST /api/sessions/:sessionId/cycle-model`：存在性 404、RPC 失败 422、回执 `{model, is_scoped, diagnostics}`；`create_session` 在配置了范围时下发 `model_catalog`（含解密后的渠道凭据），未配置时不下发。
- Web：
  - 模型页新增「模型范围」：从渠道与插件模型生成可勾选清单，保存 `enabledModels` 并派发 `maxma:setting-changed`；空范围明确标注“恢复全部可用，不是禁用”。
  - 输入框模型选择器旁新增“切换到下一个模型”按钮，调用 `/cycle-model`，成功后同步本地 provider/model 与 `localStorage`。
- 契约：`PI_RPC_METHODS` 增加 `cycle_model`；`docs/contracts/agent-rpc.md` 记录参数/回执。

**真实接口验收**

- 设置 `enabledModels=["opencode-zen/mimo-v2.6-flash-free","opencode-zen/nemotron-3.5-lightning-free"]` 后创建会话，响应诊断只剩用户全局技能 warning，模型范围两条 no-match 已消失。
- `POST /api/sessions/:id/cycle-model` 连续两次：
  - 第一次：`opencode-zen/mimo-v2.6-flash-free`，`is_scoped=true`；
  - 第二次：`opencode-zen/nemotron-3.5-lightning-free`，`is_scoped=true`；
  - 第三次回到 `mimo-v2.6-flash-free`，证明是双向闭合的 scope 循环，不是单次跳转。
- 反例：裸模型名 `mimo-v2.6-flash-free` 不带 provider 前缀时，创建响应明确返回 no-match；`cycle-model` 返回 422 中文错误，未静默使用全部模型。

**真实 UI 验收**

- 模型页「模型范围」显示 `已选 2 个`；勾选 `group/never-stuck` 后计数变 `已选 3 个` 且设置读回真实写入，再取消后恢复 `已选 2 个`。
- 对话页输入框出现“切换到下一个模型”按钮；点击后 toast `已切换到 nemotron-3.5-lightning-free`，模型选择器文本同步变化。
- 验收后已把 `enabledModels` 恢复为空、删除验收会话、关闭临时标签页，并恢复测试前的模型选择。

**回归**

- sidecar：460 pass / 0 fail，25 snapshots，2130 expect，40.25s。
- backend：648 pass / 0 fail，3620 expect，67.32s。
- web：319 pass / 0 fail，1567 expect，993ms。
- 三端 `tsc --noEmit` 0 错；`web build` 成功（仅既有 chunk warning）。
- 日志：`dev_docs/validation/2026-12-13/r5-sidecar.log`、`r5-backend.log`、`r5-web.log`；真实 UI 证据：`r5-real-ui.md`。

## 25. R6：pi packages 管理面与扩展工具继承

**目标与边界**

- pi 1.10.0 已自带 `DefaultPackageManager`：npm/git/local 来源、安装/更新/移除、user/project scope、settings 持久化、项目信任判断都已实现。Maxma 不重造包管理器，只做宿主适配和管理面。
- 包管理不依赖某个活会话，只依赖 cwd 与 pi `SettingsManager`；因此 RPC 在 session 查表之前作为全局方法分发，HTTP 也不要求先有活会话。
- 安装第三方包意味着执行其代码，UI 必须显式确认；项目 scope 在未信任项目时由 pi 拒绝，Maxma 只做 403 映射，不绕过信任。

**实现**

- `bun-sidecar/src/kernel/bridge/packages.ts`（新增）：`packages_list`、`packages_install`、`packages_remove`、`packages_update`、`packages_check_updates`；同一 `cwd + agentDir` 用 busy Set 防并发；`finish()` 统一 `flush()` 并回读列表。
- `bridge-pi.ts` / `session-bridge.ts` / `server.ts`：全局方法在 session 查表前分发；`PI_RPC_METHODS` 登记 5 个方法。
- `bun-backend/src/routes/packages.ts`（新增）：`GET /api/packages`、`GET /api/packages/updates`、`POST /api/packages/install|remove|update`；`cwd` 取 `resolveAgentWorkspaceRoot() ?? maxmaProjectRoot()`；项目未信任 403，其余 RPC 错误 422；审计记录安装/移除/更新。
- Web：`api/packages.ts`、`PackagesPanel.tsx`、`ExtensionView` 的「pi 包」tab；支持来源输入、user/project scope、第三方代码确认、更新/移除、检查更新；安装/更新 HTTP 超时 610s。
- 测试：`bun-sidecar/tests/packages.test.ts` 2 pass；`bun-backend/tests/packages-route.test.ts` 2 pass；`engine-boundary` 对账覆盖 `packages_*`，避免全局方法漏实现。

**关键继承缺口与修复（本轮最重要）**

- 真实现象：安装带扩展的本地包后，`GET /api/extensions` 能看到包里的 `extensions/hello.ts` 已加载，但 `r6_probe` 工具不在活动集；`POST /reload` 的 `tools:32` 只说明 registry 总数，不能说明扩展工具可用。
- 根因有两层：
  1. pi SDK 的 `createAgentSession({ tools })` 中 `tools` 是 **allowlist**；提供时只有匹配工具启用，extension/custom 工具只有在省略 `tools` 时才默认保留。Maxma 以前始终传 `tools: opts.tools ?? registryTools`，包扩展工具连 registry 都进不去。
  2. 之后 `setActiveToolsByName(activeTools)` 又把活动集收回到 Maxma 默认工具，即使扩展工具注册了也不会被激活。
- 修复：
  - `pi-session.ts` 未显式传 `opts.tools` 时不再传 `tools` allowlist；显式传入时保持严格 allowlist（Cowork/子 Agent 仍 fail-closed），并把 Maxma 注入的直接自定义工具名并入 allowlist。
  - `bindExtensions` 之后先读 `getAllTools()`，只把 `sourceInfo.path` 非 `builtin:` / `<inline:`、非 `mcp__`、`exposure` 为 `direct`/`model-only` 且 `defaultActive !== false` 的扩展工具加入活动集；deferred/codemode 工具仍留给 `tool_search`。
  - Windows 无 bash 的 powershell 回退不再把回退清单塞进 `tools` allowlist：新增 `MaxmaSessionOptions.activeTools`，bridge 在 `params.tools` 未传时把 `effectiveTools` 作为活动集，包扩展工具仍由 pi 默认注册后并入。
  - `POST /api/sessions/:id/reload` 回执新增 `tool_names`（真实活动集）与 `tool_sources`（name/exposure/path/default_active），让“加载了但看不到”可直接核对。
- 新增 `bun-sidecar/tests/package-tools.test.ts` 2 pass：临时 agentDir 放真实扩展，未传 `tools` 时 `r6_test_probe` 进入活动集；显式 `tools:["read"]` 时保持 allowlist，扩展工具不越权激活。

**真实接口验收**

- `GET /api/packages`：`packages:[]`，`trust.trusted=false`，`cwd=D:\Maxma\MaxmaHere`，`agent_dir=D:\Maxma\MaxmaHere\data\pi`。
- 安装 `D:\Temp\maxma-r6-accept\demo-pi-pack`（user scope）成功，列表读回 source、scope、`installedPath`；用列表 source 移除成功 `{removed:true}`。
- 未信任项目安装 project scope 返回 403。
- 真实加载测试包 `D:\Temp\maxma-r6-load\demo-pi-tool` 后新建会话：`GET /api/extensions` 含 `extensions/hello.ts`，scope `other`，enabled true，errors/warnings 皆空。
- 修复前 `POST /reload` 的 `tool_names` 不含 `r6_probe`；修复后同一会话 `tool_names` 包含 `r6_probe`，`powershell=true`、`bash=false`，`tool_sources` 显示其来源为测试包文件、`exposure=direct`。
- **真实模型验收（Spark x2.6）**：用 `spark-x2.6` / `spark-acceptance` 创建真实 pi 会话，活动集含 `r6_probe`；模型按指令调用 `r6_probe`，toolResult 为 `r6-ok`，最终回复 `r6-ok`。这证明包扩展工具不是“只注册”，而是模型真实可调用。

**真实 UI 验收**

- 内置浏览器打开 `/extensions?tab=packages`：安装表单、来源输入、user/project scope、第三方代码确认、未信任提示、已配置包列表、LOCAL 标签、安装路径均渲染。
- 点击移除出现全局 `ConfirmDialog`，确认后 toast「已移除 …」，列表回到「还没有安装 pi 包」。

**回归**

- sidecar：464 pass / 0 fail，25 snapshots，2141 expect，27.27s。
- backend：650 pass / 0 fail，3634 expect，55.20s。
- web：319 pass / 0 fail，1567 expect，514ms。
- 三端 `tsc --noEmit` 0 错；`web build` 成功（仅既有 chunk 体积 warning）。

## 26. R7：低优先级能力补齐（MCP OAuth 仍按用户要求暂缓）

**范围决定**

- 真实第三方 MCP OAuth 仍不在本轮执行：用户此前明确“这个先不管”。本轮只做不依赖外部账号授权的低优先级能力，避免把“暂缓”误写成“已验证”。
- 已补：`get_entries` 的 `since` durable 游标、`cycle_thinking_level`、`abort_retry`。
- 仍未做：用户 shell 模式；pi package 的对象形式 `autoload`/`extensions`/`skills`/`prompts`/`themes` 过滤编辑；R5 模型范围的长列表搜索/按渠道折叠。

**实现**

- `bun-sidecar/src/kernel/bridge/context-export.ts`
  - `get_entries` 接受 `since`：按 pi append-only 树上的稳定 entry id 定位，只返回该条目之后的增量；`since` 不命中任何条目时 `sendError`，不静默退化成全量。
  - 回执增加 `since`（回显）与 `leaf_id`（当前活动分支叶），客户端一轮即可判断分支是否移动；`limit` 仍对增量结果生效，`truncated` 表示增量被截断。
- `bun-backend/src/routes/sessions.ts`
  - `GET /api/sessions/:id/entries?since=<entryId>&limit=<n>` 透传游标；响应含 `entries/total/truncated/since/leaf_id`。
  - 新增 `POST /api/sessions/:id/thinking-level/cycle`：调官方 `cycleThinkingLevel({persist:false})`；模型不支持思考时回 `supported:false` + 原档位。
  - 新增 `POST /api/sessions/:id/retry/abort`：调官方 `abortRetry()`；未在重试时回 `aborted:false` + `is_retrying:false`。
- `bun-sidecar/src/kernel/bridge/session-lifecycle.ts`：新增 `rpcCycleThinkingLevel` / `rpcAbortRetry`，均在 try/catch 内回明确错误。
- `pi-contract.ts` 登记 `cycle_thinking_level`、`abort_retry`；`bridge-pi.ts` 分发。
- Web API：`getEntries(sessionId, limit?, since?)`、`cycleThinkingLevel()`、`abortRetry()`；`reloadSessionResources` 回执补 `tool_names/tool_sources` 类型。
- 测试：`bridge-pi-rpc.test.ts` 增加 `since` 命中/未命中、`cycle_thinking_level`、`abort_retry` 断言；该文件 40 pass。

**真实接口验收（8001）**

- 新建会话后 `GET /thinking-levels`：`available:["off"]`，`current:"off"`。
- `POST /thinking-level/cycle`：`ok:true`，`supported:false`，`level:"off"`，`available:["off"]`——当前模型不支持思考，接口不伪装切换成功。
- `POST /retry/abort`：`ok:true`，`aborted:false`，`is_retrying:false`——没有自动重试时安全返回当前状态。
- `GET /entries` 返回 2 条：`model_change` + `thinking_level_change`，`leaf_id:"84f4b7b9"`。
- `GET /entries?since=152f2f40` 只返回之后 1 条 `thinking_level_change`，`since` 回显，`leaf_id` 一致。
- `GET /entries?since=nope` 返回 404 且 detail 为 `get_entries: since 未命中任何条目：nope`，未退化成全量。
- 验收会话已删除；服务重启为最新 R7 代码。

**回归**

- sidecar：464 pass / 0 fail，25 snapshots，2155 expect，27.53s。
- backend：650 pass / 0 fail，3634 expect，55.54s。
- web：319 pass / 0 fail，1567 expect，516ms。
- 三端 `tsc --noEmit` 0 错；`web build` 成功（仅既有 chunk 体积 warning）。

## 27. R8：用户 shell、pi 包对象过滤、模型范围搜索折叠

**范围**

- 按用户“除第三方 MCP OAuth 外补齐剩余事项”的要求，本轮完成三项：
  1. 用户 shell 模式：`!command`（输出进下一轮模型上下文）、`!!command`（只留在会话历史）、`/shell [--no-context] <命令>`。
  2. pi package 对象形式资源过滤：`autoload` / `extensions` / `skills` / `prompts` / `themes`，支持 glob、`!exclude`、`+path`、`-path`，以及 `[]` 全关。
  3. 模型范围长列表：搜索、按渠道折叠、已选计数、展开/收起全部。
- 第三方 MCP OAuth 仍按用户要求暂缓，本轮未做真实账号授权，也不把“暂缓”写成“已验证”。

**实现**

- 用户 shell
  - `bun-sidecar/src/kernel/bridge/session-lifecycle.ts` 新增 `rpcBash`：调用 `session.executeBash()`；`exclude_from_context` 映射 pi 的 `!!`；通过 `bash_execution_update` 推送增量；回执含 `output/exit_code/cancelled/truncated/full_output_path`。
  - Windows 无 bash 时用 pi 官方 `createLocalPowerShellOperations()`；有 bash 时走 pi 默认 bash。
  - `bridge-pi.ts` 分发 `bash`，`pi-contract.ts` 登记契约。
  - 后端 `POST /api/sessions/:sessionId/shell`；审计只记录退出码，不记录命令正文。
  - Web `runShell()`；`ChatInput` 识别 `!` / `!!`，`slashCommands.ts` 增加 `/shell`，`ChatView` 注入 `onShellCommand`。
- 包对象过滤
  - `packages.ts` 扩展 `PackageFilters`、`readFilters`、`cleanFilters`；`packages_set_filters` 支持 `null` 恢复字符串形式；写后 `flush()` 并回读列表。
  - 后端 `POST /api/packages/filters`；Web API `setPiPackageFilters()`；`PackagesPanel` 增加“过滤”编辑器和“重置为全部”。
  - `autoload` 只对 project scope 暴露，写入 `autoload:false` 表示项目条目作为用户包的过滤增量；文案已与实际写入值对齐。
- 模型范围
  - `ProvidersView` 按 provider 分组；默认折叠；搜索按 `provider/model + 渠道 label` 过滤并强制展开命中组。
  - 每组显示“已选 N / 总数”；提供展开/收起全部；搜索期间隐藏全局按钮，避免“搜索强制展开”与“收起全部”语义打架。

**真实验收中发现并修复的继承缺口**

1. **新会话直接执行 `!` 返回 404**
   - 现象：前端新会话的 32 位 id 在内核尚未落盘，`/shell` 中间件先走 `ensureLiveSession` 并 404。
   - 修复：仅 `/shell` 在“无落盘记录”时放行到路由，用前端 id 调 `create_session({session_id})` 建会话；已有落盘会话仍走正常复活；其它子路由继续严格 404。
   - 回归：`bun-backend/tests/sessions-2.2e.test.ts` 新增真实内核测试，随机 32 位 sid 直接 `POST /shell` 成功执行 `echo maxma-lazy-shell-ok`。
2. **Windows Git Bash 被误判为不可用**
   - 现象：`shell-health.ts` 的探测一律把 `echo ok` 追加到 argv；pi 1.10 在 Windows Git Bash 上用 `commandTransport:"env"`，命令必须在 `PI_BASH_COMMAND`。结果所有装了 Git Bash 的 Windows 机器都报 `PI_BASH_COMMAND` 缺失，`/api/capabilities` 长期显示 `fallbackActive:true`。
   - 修复：新增纯函数 `shellProbeInvocation()`，按 `env` / `stdin` / `argv` 三种传输方式构造探测；`bun-sidecar/tests/shell-health.test.ts` 增加 3 个平台无关断言。
   - 真实验证：修复前 `probeBash()` 失败；修复后 `probeBash(true)` 返回 `ok:true, shell:"C:\\Program Files\\Git\\bin\\bash.exe"`，`/api/capabilities` 返回 `bash.ok:true, source:"path", fallbackActive:false`，服务日志不再出现 `[shell] bash 无法启动`。

**真实接口/UI 验收（8001）**

- shell（bash 路径）：新建 32 位 sid，`POST /api/sessions/:id/shell` 执行 `echo "maxma-r8-bash-ok"`，返回 `output:"maxma-r8-bash-ok\n"`、`exit_code:0`、`truncated:false`。
- shell（PowerShell 回退路径，修复前）：同一接口在新会话成功执行；`GET /entries` 两条 bash execution 的 `exclude_from_context` 分别为 `false` 与 `true`，证明 `!!` 只留在历史、不进入模型上下文。
- shell UI：`!echo "maxma-r8-bash-ui-ok"` 在对话流渲染为 `$ echo ... 退出码：0 maxma-r8-bash-ui-ok`；`!!echo maxma-ui-hidden-ok` 同样渲染但不进入下一轮上下文。
- 包过滤 API：临时本地包 user scope 安装；`POST /api/packages/filters` 写入对象形式（`extensions:["index.js","!legacy.ts"]`、`skills:[]`、`prompts:["prompts/*.md"]`），列表回填 `filtered:true` 与 `filters`；`filters:null` 恢复字符串形式；移除后清理临时包与 `data/pi/settings.json`。
- 包过滤 UI：`/extensions?tab=packages` 安装临时包后“过滤”编辑器可勾选/禁用四类资源、填写 pattern、保存出现 toast；再次打开“重置为全部”并保存后，settings 回到字符串形式；随后移除成功。
- 模型范围 UI：默认 6 个渠道全部折叠；搜索 `spark` 只剩 `loomy/spark-x2.6`；勾选后 `GET /api/settings` 返回 `enabledModels:["magpie/loomy/spark-x2.6"]`；点“清空范围”后恢复空数组；展开全部后 1185 个条目可滚动，页面重载回到默认折叠。
- 清理：测试会话（`b1f660…`、`4f241460…`）、临时包目录、`data/pi/settings.json` 已删除；8001 服务已重启为最新代码（PID 9504）。

**回归**

- sidecar：468 pass / 0 fail，25 snapshots，2179 expect，28.04s（基线 464 + packages 过滤 1 + shell-health 3）。
- backend：651 pass / 0 fail，3639 expect，55.43s（新增新会话 shell 路由测试 1）。
- web：319 pass / 0 fail。
- 三端 `tsc --noEmit` 0 错；`web build` 成功（仅既有 chunk 体积 warning）。

**仍保留的非阻塞项**

- `bash_execution_update` 已发到 WS，但前端 `/shell` 目前只渲染最终 system 事件，未做逐块追加渲染；命令执行中不会像 pi CLI 一样实时刷新输出。
- 第三方 MCP OAuth 仍未做真实授权，按用户要求暂缓。

## 28. H1/H2/M1/T1/S3：继承缺口收口（2026-12-14）

**范围**

- H1：长会话历史反向截断。`get_messages` 的 500 条窗口与 500 轮持久化单位不一致；重连/刷新时用后端短窗口全量替换本地更长缓存。
- H2：`cloneSession` / `exportSessionHtml` / `exportSessionJsonl` / `getSessionStats` 已有 API，Web 无入口。
- M1：MCP `description` 未进 pi；`tls_verify` 是 Web 假开关，pi 1.10 实际没有按服务器关闭 TLS 校验的配置。
- T1：用户 shell 的 `bash_execution_update` 已从 sidecar 发出，但 Web 无消费者，长命令看起来卡死。
- S3：历史抽屉固定只取 50 条、不能服务端搜索；`MaxmaEvent` 与 `RpcMethodName` 存在类型漂移。

**实现与提交**

- H1（`c8a935c0`）
  - `get_messages` 增加绝对消息下标 `before`（不包含）；返回 `messages/total/start_index/has_more`。不传 `before` 仍取尾部；`before` 超界钳到 `total`；`limit<=0` 回空。
  - 后端 `GET /api/sessions/:id/messages` 接受 `before`，透传并补 `start_index/has_more`；Web `getMessages(id, limit, before)` 用 `URLSearchParams` 拼查询。
  - `useChat.loadEarlierHistory()` 先取尾部 500 条，再从 `start_index` 向前翻到 0，最多 400 页；未翻到根时保留 `historyHasMore=true`，不用部分历史覆盖缓存。
  - `reconcileTurnsWithBackend` 改为防截断：`has_more` 且本地轮数 ≥ `start_index` 时保留本地前段并拼后端尾部，不再无条件 `splice` 全量替换。
  - `backendMessagesToTurns` 使用绝对消息下标作为 turn id，避免分页窗口 ID 冲突；ChatWindow 增加“加载更早的消息”与滚动位置保持。
- H2（`d8836431`）
  - ChatView“更多会话操作”新增克隆、导出 HTML、导出 JSONL、全量 entry 统计。
  - 克隆后刷新并切换副本；导出后如有桌面桥接则 reveal 路径；统计以只读 JSON 展示，切换会话重置；操作期间统一防连点。
- M1（`4edde80d`）
  - `WritableServerConfig` 增加 `description`、`protocol`，YAML 透传给 pi；`protocol` 仅接受 `auto` / `2026-07-28`。
  - YAML 出现 `tls_verify:false` 时不再静默丢弃，而是在 `unsupported` 给出明确诊断：pi 1.10 没有按服务器关闭 TLS 校验的配置，自签 CA 请加入系统信任链。
  - Web 移除 MCP 表单的 TLS 复选框，改为说明文字，避免“UI 关了、实际仍在校验”的假开关。
- T1（`abadd0f8`）
  - 新增 `BashExecutionUpdateEvent` 并登记 `bash_execution_update`；`eventRegistry`、`ServerEvent`、`MAXMA_ENGINE_WS_EVENTS`、`ws-events.md` 同步。
  - `runShellCommand` 先 push `detail:"shell_running"` 占位轮，收到增量后追加；最终结果整体替换为 `detail:"shell"` 的退出码/截断信息；生成中拒绝 shell，避免覆盖模型轮次。
  - `appendShellDelta` 设 200,000 字符上限，防止 DOM 无限增长；失败时同样落错误内容。
- S3（`a254fdd5`）
  - `list_sessions` 支持 `offset`（0–100000）与 `query`（trim，≤200 字符），返回 `has_more/offset/query`；扫描到足够条目即停。
  - 后端 `/api/sessions/history` 接受并校验 `offset/query`；Web `listSessionHistory(limit,offset,query)`。
  - `stores/session.ts` 按查询词做 in-flight 去重，旧查询响应若搜索词已变则丢弃；新增 `historyQuery/historyHasMore/historyLoading` 与 `loadMoreHistory`。
  - SessionDrawer 增加 250ms 防抖服务端搜索、关闭复位、底部“加载更多历史”、计数改为“匹配 / 已加载 +”。
  - `rpc-types.ts` 的 `MaxmaEvent` 补 `bash_execution_update`；`agent-rpc.md` 更新 `list_sessions` 参数/返回，§9 标记 `RpcMethodName` 漂移已收口。

**真实接口/UI 验收（8001）**

- H1 接口：会话 `01a27051` 总消息 7。`limit=5` 返回 `start_index=2`、`has_more=true`、5 条；`before=5` 返回 `start_index=0`、`has_more=false`、5 条；`before=0` 返回 0 条。证明游标向前翻页与边界语义成立。
- H1 UI 限制：当前真实会话只有个位数消息，“加载更早”按钮按设计不出现；该按钮的可见性需要 >500 条会话，本次未构造超长会话，前端行为由 `chatTurns`/`useChat` 单测覆盖。
- H2 UI：点击“克隆当前会话”提示“已克隆 12 条 entry，切换到副本”，副本可正常打开；导出 HTML 生成 561,166 字节文件，解码内嵌 `session-data` 得 12 条 entry，且包含 `MAXMA_R9_REAL_OK`；导出 JSONL 为 13 行；全量统计返回 `userMessages:2`、`assistantMessages:2`、`totalMessages:6`、`tokens.input:20032`、`tokens.output:35`、`contextUsage.percent:15.677`。
- M1 UI：`/extensions?tab=mcp` 的 filesystem 编辑表单“描述”预填“文件系统 MCP - 读写 D:/Maxma 目录”，保存链路写入 `api/data/mcp_servers.yaml` 的 `description`；切到 Streamable HTTP 后显示“TLS 证书”说明“pi 1.10 不支持按服务器关闭证书校验……填了也不会生效的开关已经移除”，页面无可勾选 TLS 开关。真实第三方 MCP OAuth 未执行，仍按用户要求暂缓。
- T1 UI：执行 `! for i in 1 2 3 4; do echo "MAXMA_T1_$i"; sleep 1; done`，命令运行中已显示 `MAXMA_T1_1 MAXMA_T1_2`，完成后显示 `退出码：0` 与 4 行完整输出。证明增量先到、最终回执后到，不再“长命令卡死”。
- S3 UI/API：抽屉搜索“你好”显示“匹配 2 / 已加载 4”；`GET /api/sessions/history?limit=2&offset=0` 与 `offset=2` 均返回 2 条且 `has_more=true`，`query=你好` 返回 2 条且 `has_more=false`。当前历史总数不足 50，页面上“加载更多历史”按钮按设计不出现；分页链路由 API 与单测验证。

**回归**

- sidecar：470 pass / 0 fail，25 snapshots，2209 expect，30.77s。
- backend：653 pass / 0 fail，3652 expect，55.76s。
- web：322 pass / 0 fail，1575 expect，527ms。
- 三端 `tsc --noEmit` 0 错；`web build` 成功（20.16s，仅既有 chunk 体积 warning）。

## 29. R9：三端回归与真实 UI/模型验收（2026-12-14）

**服务与基线**

- 停止旧 8001 服务 PID 9504，以最新代码重启 PID 9760；工作目录 `D:\Maxma\MaxmaHere\bun-backend`，`MAXMA_BUN_PORT=8001`，`PI_CODING_AGENT_DIR=D:\Maxma\MaxmaHere\data\pi`；`/api/health` 200。
- 业务代码 HEAD `a254fdd5`；本报告与验收证据已单独提交；测试后未再改业务代码。
- 当前基线：sidecar 470 / backend 653 / web 322，全部 0 fail；三端 tsc 0 错；web build 成功。

**真实模型验收**

- 模型：`magpie / loomy/spark-x2.6`；输入“请只回复：MAXMA_R9_REAL_OK（不要解释）”。
- 结果：模型真实回复 `MAXMA_R9_REAL_OK`；界面显示 `magpie / loomy/spark-x2.6`、`↑20.0K ↓35`、`6.5s`，思考段 `0.4s`；消息已落盘（human `MAXMA_R9_REAL_OK` + ai `MAXMA_R9_REAL_OK`）。
- 这条链路走的是 Maxma → magpie 本地网关 → spark-x2.6，不是直连 curl 的旁路验证。

**验收中发现的真实故障与纠错**

1. **动态 chunk 加载失败（首次验收）**
   - 现象：页面错误卡 `Failed to fetch dynamically imported module: http://127.0.0.1:8001/assets/MarkdownImpl-CZkdWzQA.js`。
   - 原因：浏览器标签页仍持有上一次 `web/dist` 构建的 index，重新构建后带 hash 的 chunk 已改名；服务与代码本身正常。
   - 处理：刷新页面重新加载新 index 后消失；后续验收未再出现。记录为“构建后旧标签页需硬刷新”的运行期注意事项，不改代码。
2. **内置渠道凭据解密为空（真实模型首次请求）**
   - 现象：选择 spark 后报 `No API key for magpie/loomy/spark-x2.6`；`GET /api/providers` 却显示 `api_key_configured:true`。
   - 根因：当前 `api/data/providers.yaml` 的 `encv1:` 密文与当前 `api/data/credential.key` 不匹配。用同一 key 解密 magpie/opencode-zen/kilo-free 均返回空串；备份目录里旧 `providers.yaml` 的密文可用当前 key 解密，说明是数据目录/密钥被替换后的**凭据不匹配**，不是 pi 或 MCP 继承代码回归。
   - 处理：先备份 `api/data/providers.yaml` 为临时文件，再用当前 `credential.key` 重新加密三个内置渠道的既有常量（magpie/opencode-zen/kilo-free）；不修改用户自定义渠道，不在报告中复述密钥值。修复后三者在运行时均可解密，spark 真实请求通过；临时备份在验证通过后已删除。
   - 后续建议：启动时对加密凭据做一次“可解密”自检，失败则在 `/api/providers` 与聊天错误里明确提示“凭据密钥不匹配，请重新填写/迁移 credential.key”，避免只显示刺眼的 `No API key`。本次只做数据修复，未把自检加进代码，避免扩大 R9 范围。

**产物与证据**

- 导出验收文件：`dev_docs/validation/2026-12-13/pi-inheritance-audit/evidence/pi-session-2026-12-13T16-51-38-491Z_01a27051-2f7a-72e0-b7b6-97e3e01f0d67.html`（561,166 字节，12 entry，含验收标记）
- `dev_docs/validation/2026-12-13/pi-inheritance-audit/evidence/session-2026-12-13T16-52-31-434Z.jsonl`（13 行）
- 测试克隆会话 `01a27051…` 已在验收后删除；原始会话 `01a1cb99…` 保留。
- 8001 日志：`server-8001.out.log` / `server-8001.err.log`（运行期文件，未纳入代码提交）。

**仍保留的非阻塞项**

- 第三方 MCP OAuth 真实账号授权：按用户要求继续暂缓，未做，也不标记为已验证。
- H1 的“加载更早”按钮尚未在 >500 条消息的真实会话中点击；接口分页与前端单测已覆盖，构造超长会话成本高，留作后续真机回归。
- S3 的“加载更多历史”按钮尚未在 >50 条历史会话中点击；服务端 offset/query 分页已用真实 API 验证。
- 内置渠道凭据自检尚未代码化，仅完成本次数据修复；后续如再遇到数据目录迁移，应优先实现该诊断。

## 30. P0/P1/P2：凭据自检、原生图片、shell/队列停止、@ 文件与 MCP 暴露（2026-12-14）

**范围**

- P0：`/api/providers` 的凭据状态从“密文存在即已配置”改为“能解密才算已配置”，并在 Web 渠道卡显示 `decrypt_failed` 诊断。
- P1：原生图片消息链路（composer 图片 → uploads 路径 → pi `ImageContent`），以及用户图片在历史气泡中的缩略图回显。
- P1：用户 shell 的 `abort_bash` 与 steer/followUp 队列清空/回填；停止按钮不再只对模型流生效。
- P2：`@` 补全同时搜索工作区文件与工具；MCP 表单支持 `exposure` / `tool_exposure` / `protocol` 并透传落盘。
- 未做：第三方 MCP OAuth 真实账号授权（按用户要求继续暂缓）。

**实现**

- P0 凭据自检
  - `bun-backend/src/routes/providers/store.ts` 新增 `ProviderCredentialStatus = "ok" | "missing" | "decrypt_failed"` 与 `providerCredentialStatus()`；`publicProvider()` 返回 `api_key_configured = status === "ok"` 与 `api_key_status`。
  - `web/src/views/ProvidersView.tsx` 渠道卡区分“已配置凭据 / 未配置 Key / 凭据不可解密”；后者提示“密文存在，但当前 credential.key 解不开；请重新填写 API Key。”
  - 单测覆盖加密 Key、换 `credential.key` 导致解密失败、空 Key 三条路径。
- P1 原生图片
  - 新增 `bun-sidecar/src/kernel/prompt-images.ts`：只接受 `MAXMA_DATA_DIR/uploads` 内、`realpath` 校验通过的文件；png/jpg/jpeg/webp/gif；单图 ≤12MB、单轮 ≤24MB、最多 8 张；错误为明确中文。
  - `prompt` / `steer` / `follow_up` 的 RPC 支持 `images?: string[]`，`orchestratePiPrompt` 透传 `PromptOptions.images`。
  - 后端 `chat/client-messages.ts` 只传图片路径，不传 base64；`supports_vision` 从 provider 透传到 `MaxmaModelParams`，模型 `input` 在开启时为 `["text","image"]`。
  - Web `ChatTurn.images` 保存本轮图片：实时轮用 composer 的 blob 预览，历史轮从 pi human message 的 `image` block 还原 data URL；`ChatWindow` 在用户气泡内渲染缩略图；纯图片消息回退显示“（图片）”。
- P1 shell/队列
  - sidecar 新增 `abort_bash` RPC（`session.abortBash()`），后端 `POST /api/sessions/:sessionId/shell/abort`。
  - `useChat.cancel()` 在 `shellRunning` 时走 abortShell，否则先清空 steer/followUp 队列再发 `cancel`；`clearQueuedMessages()` 把清掉的文本通过 `maxma:append-composer` 回填输入框。
  - `SteeringWindow` 增加“清空排队”；`ChatInput`/`ChatView` 在 shell 运行期间也显示停止按钮并拦截发送。
- P2 `@` 文件搜索
  - `ChatInput` 打开 `@` 时同时请求工具与工作区根；按根 120ms 防抖搜索，文件项排在工具项前；键盘上下/Enter/Tab 统一走 `insertAtMention()`。
  - 关闭 `@` 菜单后重置“根已请求”标记，用户新加工作区根后无需刷新页面。
- P2 MCP 暴露策略
  - Web 类型/表单/列表增加 `exposure`（codemode/deferred/direct/hidden）、`tool_exposure`（JSON 覆盖，支持 `*`）、`protocol`（auto/2026-07-28）。
  - 后端校验非法值返回 422 `literal_error`，合法值写入 YAML；编辑回填、保存后列表徽标同步。
- 契约
  - `docs/contracts/agent-rpc.md` 补 `prompt/steer/follow_up` 的 `images`、`abort_bash`、`clear_queue`。

**真实验收（8001，Spark X2.6 直连）**

- 新建 `spark-direct` 渠道：`base_url=https://maas-api.cn-huabei-1.xf-yun.com/v2`、`model=spark-x2.6`、`supports_vision=false`；`GET /api/providers` 返回 `api_key_status:"ok"`、`api_key_configured:true`。
- 文本：经 Maxma WS 真实发送“只回复：MAXMA_R10_REAL_OK”，模型返回 `MAXMA_R10_REAL_OK`；会话 `ba8fbf8e…`，`done` 正常，证据 `evidence/spark-direct-r10-text.jsonl`。
- shell abort：`POST /api/sessions/:id/shell` 执行 `bun -e "await Bun.sleep(30000)"`，1.8s 后 `POST /shell/abort` 返回 `aborted:true`；原 shell 请求返回 `cancelled:true`，未等到 30s。
- 队列：Spark 回合进行中发送 `follow_up`，随后 `POST /api/sessions/:id/queue/clear` 返回 `cleared:1`；回合正常 `done`，排队内容未被注入。
- @ 文件搜索：临时注册 `D:\Maxma\MaxmaHere` 根，`GET /api/workspace/search?q=ChatInput` 返回命中文件；UI 在输入框键入 `@ChatInput` 后补全列表出现“文件”项 `web/src/components/chat/ChatInput.tsx`，截图 `evidence/r10-at-file-search.png`；验收后已删除临时根。
- MCP 暴露：临时创建 disabled 的 stdio server，PUT `exposure:"deferred"`、`tool_exposure:{"read_file":"direct"}`、`protocol:"2026-07-28"`，GET 回读一致，DELETE 清理；未触发真实 MCP 连接。
- UI：Providers 页显示 `Spark X2.6 直连` 与绿色“已配置凭据”，URL 正确；截图已留存 `evidence/r10-providers-spark.png`。

**回归**

- sidecar：476 pass / 0 fail（基线 470 + 图片 3 + bridge 3）。
- backend：654 pass / 0 fail（基线 653 + 凭据状态 1；全量运行不再出现单文件 `EBUSY`）。
- web：323 pass / 0 fail（基线 322 + human image block 1）。
- 三端 `tsc --noEmit` 0 错；`web build` 成功（仅既有 chunk 体积 warning）。
- 8001 服务已用最新代码重启，PID 15112；`/api/health` 200。

**仍保留的非阻塞项**

- Spark X2.6 直连是文本模型：直接向 `maas-api.cn-huabei-1.xf-yun.com/v2` 发送 `image_url` 时模型回复“文本模型无法读取图片”。R11 补充实测：`supports_vision=true` 时 `get_messages` 能取回 human image block，刷新后 ChatWindow 能渲染 `<img>`，但 Spark 仍无法识别；`supports_vision=false` 时图片会被内核按 input 丢弃，模型回复“图没传到我这儿”。因此“不支持视觉的模型仍允许附图”是本轮发现的产品缺口，见 §31。
- 插件 provider（`bun-backend/src/plugins/dsh/pi-providers.ts`）仍写死 `input:["text"]`，插件渠道的视觉能力未接。
- `@` 文件项目前是文本 `@relative/path` 提及，模型需用 `read` 工具读取；尚未生成附件 chip，也不是 pi CLI 的自动文件注入。
- MCP 暴露字段只做了路由/YAML 往返，没有用真实 MCP server 验证 `exposure` 对工具可见性的影响；已知 `MCP filesystem` 真实连接仍有 `MCP connection closed` 的独立问题。
- `tool_exposure` UI 是 JSON 文本编辑，不是键值编辑器；对普通用户不够友好。

## 31. R11 可优化点审计（待排期，2026-12-14）

本轮只做只读审计与一次图片能力实测，未改代码。按优先级：

1. **P0 图片/附件单独发送被输入框拦截**
   - `web/src/components/chat/ChatInput.tsx:477-479` 在 `text.trim()` 为空时直接 return；`:648` 的 `canSubmit` 也要求文本非空。用户只贴图或只挂文件时，发送按钮不可用/点击无效。
   - 即使绕过前端，`web/src/utils/references.ts:143-147` 的 `buildFlatMessage()` 在空文本时仍会生成“时间戳 + refs”，模型收到一条没有正文的提示。
   - 建议：`submit`/`canSubmit` 允许“无正文但有 refs”；`buildFlatMessage` 在空正文时省略时间尾缀；补 `buildFlatMessage('', refs)` 与图片单独发送测试。

2. **P0 不支持视觉的模型仍允许附图，图片被静默丢弃**
   - 实测：`spark-direct / spark-x2.6` 在 `supports_vision=false` 时附图，模型回复“图没传到我这儿～”；`supports_vision=true` 时同一张图能进 pi/history，但 Spark 仍说“文本模型无法读取图片”。
   - 前端目前不知道当前选中模型的 `supportsVision`，附图后没有发前提示或拦截；用户会以为图已发送。
   - 建议：在 composer 发送前按当前模型 capability 校验；不支持时明确提示并阻止发送（或提供“仅发文字”选项）。模型目录 API 需把 `supportsVision` 暴露到 Web。

3. **P0 凭据不可解密提示没有 UI 修复入口**
   - `ProvidersView` 的渠道卡在 `decrypt_failed` 时提示“请重新填写 API Key”，但“更多”菜单只有拉取模型/检测/删除；创建表单有 `api_key`，编辑路径不存在（`ProvidersView.tsx` 只对 `models`/`enabled` 调 `updateProvider`）。
   - 用户实际只能删除渠道重建，和诊断文案不一致。
   - 建议：增加“编辑渠道”抽屉/对话框，复用创建表单；`api_key` 留空表示保留原密文，填写则重新加密；同时支持修改 `base_url`/`models`/`reasoning`/`supports_vision`。

4. **P1 `supports_vision` 是渠道级，不是模型级**
   - `bun-sidecar/src/kernel/model.ts:71-82` 与 `:124-132` 把 `entry.supportsVision` 应用到该渠道全部模型；一个渠道混有文本模型和视觉模型时无法表达。
   - 建议：provider 配置增加 `model_capabilities` / `vision_models`，注册时按 model id 决定 `input`；保留渠道级开关作为默认值。

5. **P1 插件 provider 的视觉能力仍写死**
   - `bun-backend/src/plugins/dsh/pi-providers.ts:90-98` 的 `models.map` 固定 `input:["text"]`；`resolveModelInfo()` 只取 context/maxTokens/reasoning，没有输入模态。
   - 建议：让 DSH model info 暴露 `input`/`modalities`，或在插件渠道配置中增加按模型的视觉覆盖。

6. **P1 `@` 文件只有文本提及，不是 pi 的 `@file` 内容注入**
   - 当前 `ChatInput.insertAtMention()` 插入 `@relative/path` 文本；模型必须再调用 `read`，多一轮工具往返。
   - pi 的 CLI `file-processor.js` 会把 `@file` 展开成 `<file>` 文本和图片附件，但 pi RPC mode 明确不支持 `@file` 参数（`main.js` 报错），所以 Maxma 需要自己实现安全展开，不能直接复用 CLI 入口。
   - 建议：在 sidecar 增加受限的 `expandAtFiles`（只允许 session cwd/workspace root 内、文本上限、二进制/图片分流），由 prompt 前处理调用；若不做，至少把“模型需自行 read”写进 UI 提示。

7. **P2 历史图片 base64 随 `get_messages` 全量下发，上传目录无回收**
   - `get_messages` 的 human/tool image block 是 base64；长会话截图会放大历史响应、前端 state 和 localStorage。`uploads/` 也没有按会话删除或过期清理。
   - 建议：历史接口返回图片 URL/缩略图（或按需拉取），上传文件记录引用计数；会话删除时清理无引用文件。

8. **P2 MCP 真实 stdio 连接诊断不足 + 配置可用性**
   - `api/data/mcp_servers.yaml` 的 filesystem 仍用 `command: npx`；pi 的 `StdioTransport` 用 `cross-spawn`，理论上支持 Windows `.cmd`，但当前真实验收仍出现 `MCP connection closed`，UI 只显示通用失败，没把 pi 的 `stderrTail` 暴露出来。
   - 建议：MCP 测试/连接失败时回传 `stderrTail` 与解析后的 command/args/cwd；在 Windows 上显式解析 `npx.cmd`，并给冷启动（首次 npx 下载）更长超时。

9. **P2 交互与质量小项**
   - `@` 路径含空格时 `insertAtMention()` 的 `prev.replace(/@\S*$/, ...)` 只替换到第一个空格，路径插入后可能留下残词。
   - `abort_bash` 立即回 `running:true`（真实测试），前端只依赖 `aborted`，语义容易误读。
   - `web` lint 仍有 1 个 `ChatWindow` exhaustive-deps warning；`lint:colors`/`lint:spacing` 有 3 处既有 `PackagesPanel`/`ExtensionUiChrome` 违规，和本轮改动无关。


## 32. R11 实现与真实验收（2026-12-14）

§31 的八项已全部落地；真实链路又抓出三处只看单测发现不了的问题，一并修复。第三方 MCP OAuth 仍按用户要求暂缓。

**实现**

- R11-1 图片/附件单独发送：`buildFlatMessage()` 空正文时不拼时间戳；`ChatInput` 的 `submit` / `canSubmit` 允许“无正文但有 refs/图片”。`web/tests/references.test.ts` 覆盖。
- R11-2 视觉能力预检：`ModelInfo.supportsVision` 从 provider 的 `supports_vision` / `vision_models` 派生；当前模型未声明视觉时，附图发送前直接拦截并提示。真实 UI 已验证：Spark X2.6（`supports_vision=false`）附图发送，消息不落库、提示“当前模型不支持图片输入”。
- R11-3 渠道编辑：新增 `ProviderEditDialog`，支持 label / provider_type / base_url / api_key（留空保留密文）/ models / reasoning / supports_vision / vision_models；内置 provider 禁止编辑。真实 UI 保存返回“渠道已更新”。
- R11-4 模型级视觉：`ModelInfo` / `resolvePiModel` 增加 `visionModels`；`vision_models` 非空白名单时按模型 id 覆盖渠道级开关，空数组回退总开关。sidecar / backend 均有单测。
- R11-5 插件视觉：`pi-bridge.ts` 保留 `inputModalities`，`modelInput()` 只有含 `image` 才返回 `["text","image"]`；`/api/plugins/:name/models` 给模型附加 `supportsVision`。真实 API：`opencode` 的 `big-pickle`、`mimo-v2.6-flash-free` 为 true，`nemotron-3.5-lightning-free` 不带该字段。
- R11-6 `@file` 内容注入：新增 `bun-sidecar/src/kernel/at-files.ts`，只扫描 `__refs__` 之前的正文；支持 `@path` 与 `@"path with spaces"`；只允许会话 cwd 与 uploads 内的真实文件（realpath）；文本 `<file>` 包装、图片进 `PromptImage`；单文件 64KB / 总文本 256KB / 10 文件 / 单图 12MB / 总图 24MB / 8 图。`prompt` 与 `steer` 已接入。
- R11-7 历史图片与上传回收：`get_messages` 对 >8KB 的图片只回 `image_ref`（human 与 toolResult 都覆盖），新增 `get_message_image` RPC 与 `GET /api/sessions/:id/message-image`；前端 `HistoryImage` 按需拉取，工具卡也接 `imageRefs`。`POST /api/uploads/gc?days=` 按 `uploaded_at` 回收旧上传，Settings 维护区新增“回收旧上传”。
- R11-8 MCP stdio 诊断：`mcp-test` 改为真实 MCP 握手（initialize → initialized → tools/list），返回 `tool_count` / `server_name` / `protocol_version` / `stderr_tail` / `hint`；超时 20s + 10s。UI 显示握手结果与 stderr 折叠块。

**真实验收（8001，Spark X2.6 直连）**

- 历史图片：用 640×640 随机 PNG（1.6MB）发起一轮，`get_messages` 返回 `image_ref`（不再内联 base64）；`GET /message-image` 返回原图 JSON；UI 刷新后先显示“正在加载图片…”，约 2.5s 后渲染 640×640 `<img>`。会话 `6c979650b45b4e02b51aeef0f603c6e2`。
- `@file` 纯路径：消息“文件里写了什么？只回答标记本身，不要调用工具：@D:\Maxma\MaxmaHere\at-file-probe.txt”，模型原样回答 `ATFILE_MARKER_R11=zebra-731`；pi JSONL 的 human content 里确认是 `<file name="D:\Maxma\MaxmaHere\at-file-probe.txt">…</file>`。会话 `7d4c31614b6b40a8a521e9ddfce654b0`。
- `@file` 引号路径：`@"D:\...\at probe.txt"`，模型回答 `ATFILE_SPACE_MARKER_R11=quokka-842`。会话 `878a1b252a4c4e23bf90a0c7803b7cab`。
- MCP filesystem：真实 `npx -y @modelcontextprotocol/server-filesystem D:/Maxma` 握手成功，`tool_count=14`、`server_name=secure-filesystem-server`、`protocol_version=2025-06-18`；证据 `evidence/r11-mcp-filesystem.json`，UI“测试连接”显示“MCP 握手正常 · 14 个工具”。
- 视觉预检：Spark X2.6 附图发送被拦截，未产生新消息；恢复 `supports_vision=false` 后状态正确。
- 插件视觉：`GET /api/plugins/codearts-auth/models` 返回的 `opencode` 三个模型中，仅前两个带 `supportsVision:true`。

**验收中抓到的真实问题与纠错**

1. **`@` 前面是中文冒号时不展开**
   - 首轮真实验收消息写成“看这个：@D:\...”，`expandAtFiles` 只认行首/空白，导致文件没注入、模型收到字面路径。
   - 修复：`tokenRe` 边界加入 `([{（【「『:：,，;；、`；裸路径末尾的中文句号/逗号在解析前剥掉，避免把“。”当文件名。新增单测；纯路径与引号路径都已真机通过。
2. **历史气泡和会话标题露出 `<file>` 正文**
   - `@file` 展开后 pi 把 `<file name="...">内容</file>` 写进 human message；刷新后用户自己的气泡显示整段文件内容，标签页标题也被截成 `<file name=...`。
   - 修复：`stripAtFileMarkers()` 把完整块还原成 `@路径`（带空格加引号，展开失败附原因）；`chatTurns` 只对 human 消息调用；`sessionPreview()` 处理 pi 自动会话名和截断预览。真实 UI 已确认气泡显示“看这个：@D:\...”，标签页显示“文件里写了什么？…”。
3. **Windows `.cmd` 被 cmd.exe 二次包裹后无法启动**
   - 第一版 MCP 深诊断用 `cmd.exe /d /s /c "npx.cmd" ...`，真实探测报 `'"C:\...\npx.cmd"' is not recognized`；fixture 测试发现不了。
   - 修复：Bun.spawn 在 Windows 上可直接执行 `.cmd`（实测 `npx.cmd --version` 正常）， `spawnArgv()` 改为直接 `[resolved, ...args]`，不再套 cmd.exe。真实 filesystem server 随即握手成功。
4. **backend 幂等测试被 MCP 通知误伤**
   - `chat-ws-2.3` 的“重复 client_msg_id 不触发 prompt”用 `sent.length` 判零，但 MCP 连接失败的 `extension_ui_request` 会异步到达，导致 1 fail。
   - 修复：测试只统计 `turn_start/token/answer/done/error/tool_start` 这类 prompt 生命周期事件，不再把无关通知算成起轮。

**回归**

- sidecar：485 pass / 0 fail（含新增 `at-files` 5、`history-image` 3）。
- backend：657 pass / 0 fail（含 MCP 握手 11、upload-gc 1；`chat-ws-2.3` 已加固）。
- web：332 pass / 0 fail（含 references 6、sessionMeta 7、工具结果 image_ref 1）。
- 三端 `tsc --noEmit` 0 错；`web build` 成功（仅既有 chunk 体积 warning）。
- 8001 已用最新代码重启；`/api/health` 200；运行时 token 以 `GET /api/auth/token` 为准（`auth_token.yaml` 可能与运行时不一致，验收脚本已改为取运行时 token）。

**仍保留的非阻塞项**

- 第三方 MCP OAuth 真实账号授权：按用户要求继续暂缓。
- 上传回收只在单测与 UI 入口验证，未在真实用户上传目录执行“回收旧上传”（避免误删历史文件）；`days` 默认 30、范围 1–365。
- 历史图片接口返回 base64 JSON（体积比原始字节多约 1/3），2MB 图在本地浏览器约 2.5s 解码；后续可考虑 raw bytes + `Content-Type`。
- 渠道编辑目前不支持删除单个模型/拖拽排序，models 仍是逗号/换行文本。

---

## §33 验收后补丁：历史里的行为偏好注入清理

**发现**：真机验收历史图片时，用户气泡与会话标签页出现后端追加的内部文本：
`[Maxma 行为偏好：仅以下与本次请求相关的长期偏好适用] ...`。
这是 `enrichWithEvolutionContext()` 为模型追加的上下文，不应作为用户原话展示。

**修复**：
- `web/src/utils/references.ts` 新增 `stripInjectedContext()`，只切第一个注入头，保留用户真正输入的前缀。
- `chatTurns.ts` 对 human 历史先 `stripAtFileMarkers()` 再 `stripInjectedContext()`。
- `sessionMeta.ts` 的标题/预览同样清洗，pi 自动会话名不再带内部规则。
- 新增 `references.test.ts` 2 例、`sessionMeta.test.ts` 1 例。

**真机确认**：8001 刷新后，历史图片会话标签页与正文气泡都只显示“收到图片请只回复 OK，不要描述图片内容。”，图片缩略图正常，内部偏好文本不再出现。

**回归**：web `tsc --noEmit` 0 错；`bun test` 335 pass / 0 fail；`bun run build` 成功。
