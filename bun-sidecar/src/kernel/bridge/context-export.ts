/**
 * kernel/bridge/context-export.ts — 上下文、消息与导出类 RPC。
 *
 * 从 `kernel/bridge-pi.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家：
 * 每个 `if (method === "x") { ... }` 的方法体原样复制进 `rpcX(ctx)`，
 * 分发器里对应位置改写成一行调用。
 *
 * 为什么这七个在一起：都是「读/改会话的上下文与消息」，或把会话导出成外部格式。
 * 它们共享 `record.session.sessionManager` 这一份消息存储，拆开会让同一份
 * 消息的读写规则分到多个文件。 */

import * as fs from "node:fs";
import * as path from "node:path";

import { generateSummary } from "@earendil-works/pi-coding-agent";

import { applyGoalAction } from "../goal";
import { resolveProjectTrust } from "../project-trust";
import { importSessionContent } from "../session-import";
import type { RpcContext } from "./shared";

// ---- abort_compaction ----
  // ── 会话重命名 / 统计 / 导出（TREE-004）──
  //
  // 都是 pi 的 AgentSession 直接能力，此前一个都没接。
  // ── 取消压缩 / 分支摘要（ABORT-COMPACT-001）──
  //
  // 压缩要调用模型生成摘要。provider 挂了或网络卡住时，压缩会长时间挂着，
  // 而此前 Maxma 只有一个「开始压缩」没有「取消」——用户只能干等或杀进程。
  // pi 有 `abortCompaction()` / `abortBranchSummary()`，接上即可。
export async function rpcAbortCompaction(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    const what = params?.what === "branch_summary" ? "branch_summary" : "compaction";
    try {
      if (what === "branch_summary") record.session.abortBranchSummary();
      else record.session.abortCompaction();
      io.send(id, { ok: true, aborted: what, compacting: record.session.isCompacting });
    } catch (error) {
      io.sendError(id, `取消压缩失败：${error instanceof Error ? error.message : String(error)}`);
    }
    return;
  }

// ---- get_thinking_levels ----
  // ── 思考档位能力（THINKING-CAP-001）──
  //
  // pi 按**当前模型**裁剪可用思考档位（`getAvailableThinkingLevels()`），
  // 不支持的档位会被静默钳到最接近的值。此前 Maxma 的档位选择器无条件列出
  // 全部 7 档——用户选 `max`、实际跑的是 `medium`，界面上没有任何提示。
export async function rpcGetThinkingLevels(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    io.send(id, {
      available: record.session.getAvailableThinkingLevels(),
      current: record.session.thinkingLevel,
    });
    return;
  }

// ---- get_context_usage ----
  // ── 上下文用量（CTX-USAGE-001）──
  //
  // pi 有**权威**的 `getContextUsage()`，返回 `{tokens, contextWindow, percent}`
  // （压缩后到下一次 assistant 响应前 tokens/percent 为 null，这是官方语义）。
  //
  // 此前 Maxma 没用它：后端拿 `get_messages` 自己按"字符数/2"估——
  // 中文场景下这个比例与真实分词差得很远，用户看到的上下文环（与"快满了会压缩"
  // 的提示）其实不是引擎认为的数字。这条 RPC 把权威值透出来，后端优先用它。
export async function rpcGetContextUsage(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    const usage = record.session.getContextUsage();
    io.send(id, {
      usage: usage ?? null,
      // 引擎返回 undefined 表示"当前不可知"（如压缩进行中），调用方据此决定是否回落。
      known: usage !== undefined,
    });
    return;
  }

// ---- reload_session_resources ----
  // ── 资源热重载（RELOAD-001）──
  //
  // `session.reload()` 重新加载扩展、技能、提示词模板、主题与上下文文件，
  // **不重建会话**（历史与活动分支都保留）。此前 Maxma 只能靠"新建会话"让
  // 新装的技能/模板生效——而新建会话意味着丢上下文。
  //
  // 与既有的 `reload_mcp_for_session` 不是一回事：那条只针对 MCP 且恒 noop
  // （MCP 清单由后端在 create_session 时装配），这条是引擎级的全量资源重载。
export async function rpcReloadSessionResources(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    try {
      // W0b：信任改变后不能只 reload——SettingsManager 还保留着旧 trust 状态，
      // reload() 会继续按旧状态加载项目资源。这里按当前信任存储重新判定一次。
      if (record.cwd && record.agentDir) {
        const trust = await resolveProjectTrust(record.cwd, record.agentDir, record.session.settingsManager);
        record.session.settingsManager.setProjectTrusted(trust.trusted);
        // M4：信任从 false → true 时，当前会话的 loader 构造时并没有把
        // `<cwd>/.agents/skills` 放进 additionalSkillPaths。仅 reload() 不会
        // 补这个宿主显式路径；官方 `extendResources()` 可以 append 后再重载，
        // 不用重建会话、不丢历史。取消信任不做移除（append-only），提示用户
        // 新建会话才能彻底卸载——这比偷偷保留更可解释。
        if (trust.trusted && record.skillsEnabled !== false) {
          const projectSkills = path.join(record.cwd, ".agents", "skills");
          if (fs.existsSync(projectSkills)) {
            record.session.resourceLoader.extendResources({
              skillPaths: [{
                path: projectSkills,
                metadata: { source: "project", scope: "project", origin: "top-level" },
              }],
            });
          }
        }
      }
      await record.session.reload();
      const templates = record.session.promptTemplates.length;
      const tools = record.session.getAllTools().length;
      io.send(id, {
        ok: true,
        templates,
        tools,
        // 让“扩展加载了但模型看不到工具”可被真实核对：返回的是活动集，
        // 不是 registry 总数。
        tool_names: record.session.getActiveToolNames(),
        // 诊断用：扩展工具是否注册、来源路径、暴露级别与默认激活标记。
        tool_sources: record.session.getAllTools().map((tool) => ({
          name: tool.name,
          exposure: tool.exposure,
          path: tool.sourceInfo?.path,
          default_active: record.session.getToolDefinition(tool.name)?.defaultActive,
        })),
        project_trusted: record.cwd && record.agentDir
          ? record.session.settingsManager.isProjectTrusted()
          : undefined,
      });
    } catch (error) {
      io.sendError(id, `资源重载失败：${error instanceof Error ? error.message : String(error)}`);
    }
    return;
  }

// ---- context_edit ----
  // ── 上下文编辑（CTX-EDIT-001）──
  //
  // pi 的 `appendContextEdit(targetId, replacement)` 是**只影响未来模型上下文**的
  // 附录式修改：`replacement: null` 让该条 entry 从此不进入模型上下文，
  // 但不删除原始历史、不改界面、不改计费。这是"这条别让模型再看到了"的正确做法，
  // 比真删消息安全得多。
export async function rpcContextEdit(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    const targetId = params?.target_id as string | undefined;
    if (!targetId) {
      io.sendError(id, "Missing required parameter: target_id");
      return;
    }
    const sm = record.session.sessionManager;
    if (!sm.getEntry(targetId)) {
      io.sendError(id, `找不到目标 entry: ${targetId}`);
      return;
    }
    try {
      // 两种形态：omit=true 从上下文移除；否则按文本替换。
      // ⚠️ 替换值的形状是 `{ content: [...] }`，不是裸字符串——
      // 官方校验只接受 null 或含 string/array content 的对象（实测踩过，
      // 传裸字符串会抛 "must be null or contain string/array content"）。
      const omit = params?.omit !== false;
      const replacement = omit
        ? null
        : { content: [{ type: "text" as const, text: String(params?.replacement ?? "") }] };
      const editId = sm.appendContextEdit(targetId, replacement as never);
      io.send(id, { ok: true, edit_id: editId, target_id: targetId, omitted: omit });
    } catch (error) {
      io.sendError(id, `context_edit failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return;
  }

// ---- set_session_name ----
export async function rpcSetSessionName(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    const name = typeof params?.name === "string" ? params.name.trim() : "";
    // 空串 = 清除名称（官方语义：写 undefined）。
    record.session.setSessionName(name);
    io.send(id, { ok: true, name: name || null });
    return;
  }

// ---- list_prompt_templates ----
  // ── Prompt templates（PROMPT-TPL-001）──
  //
  // pi 的 ResourceLoader 本来就会扫 `~/.pi/agent/prompts/*.md` 与 `.pi/prompts/`，
  // `session.promptTemplates` 直接可读。此前 Maxma 既没暴露清单，前端斜杠补全
  // 也只认 10 条硬编码命令——用户放进去的模板等于不存在。
export async function rpcListPromptTemplates(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    const templates = record.session.promptTemplates.map((t) => ({
      name: t.name,
      description: t.description,
      ...(t.argumentHint ? { argument_hint: t.argumentHint } : {}),
      // 不外泄绝对路径：只给来源标签（user/project/package），与技能发现同口径。
      source: (t.sourceInfo as { source?: string } | undefined)?.source ?? "unknown",
    }));
    io.send(id, { templates });
    return;
  }

// ---- get_commands ----
  // pi 扩展通过 `pi.registerCommand()` 注册的命令只在引擎里，前端此前完全看不到；
  // 用户只有盲打 `/name` 才会触发。`extensionRunner.getRegisteredCommands()` 是
  // 官方只读清单，和 promptTemplates 一起构成斜杠菜单的完整数据源。
export async function rpcGetCommands(ctx: RpcContext): Promise<void> {
  const { io, record, id } = ctx;
  const commands = record.session.extensionRunner.getRegisteredCommands().map((command) => ({
    name: command.invocationName ?? command.name,
    ...(command.description ? { description: command.description } : {}),
    source: (command.sourceInfo as { source?: string } | undefined)?.source ?? "extension",
    scope: (command.sourceInfo as { scope?: string } | undefined)?.scope ?? "user",
  }));
  // 与 pi 自己的斜杠清单同构：技能注册为 `skill:<name>`，source 标 skill。
  // 此前只返回扩展命令，`/skill:xxx` 只能盲打（19.2）。
  const skills = record.session.resourceLoader.getSkills().skills.map((skill) => ({
    name: `skill:${skill.name}`,
    description: skill.description,
    source: "skill",
    scope: (skill.sourceInfo as { scope?: string } | undefined)?.scope ?? "user",
  }));
  const seen = new Set<string>();
  io.send(id, {
    commands: [...commands, ...skills].filter((command) => {
      if (seen.has(command.name)) return false;
      seen.add(command.name);
      return true;
    }),
  });
}

// ---- get_entries ----
  // pi 的原始 session entries（append-only 树），与 get_messages 的“当前上下文”
  // 不同：它保留分叉前的废弃分支、压缩摘要与编辑记录，供导入/审计/结构化恢复。
export async function rpcGetEntries(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
  const entries = record.session.sessionManager.getEntries();
  const limit = typeof params?.limit === "number" && params.limit > 0
    ? Math.min(Math.floor(params.limit), 5000)
    : 5000;
  const since = typeof params?.since === "string" && params.since.trim()
    ? params.since.trim()
    : undefined;

  // pi 的 entry id 是 append-only 树上的稳定游标：传上次看到的最后一条 id，
  // 只返回它之后的条目。跨客户端重启仍有效；since 不存在时明确报错，不能
  // 静默退化成“全量”让调用方误以为增量成功。
  let selected = entries;
  if (since) {
    const index = entries.findIndex((entry) => entry.id === since);
    if (index < 0) {
      io.sendError(id, `get_entries: since 未命中任何条目：${since}`);
      return;
    }
    selected = entries.slice(index + 1);
  }

  io.send(id, {
    entries: selected.slice(-limit),
    total: entries.length,
    truncated: selected.length > limit,
    ...(since ? { since } : {}),
    leaf_id: record.session.sessionManager.getLeafId(),
  });
}

// ---- import_session ----
// W6：把导出的 JSONL（或裸 entries）恢复成**新会话**。保留 append-only 树与
// 分叉结构，不覆盖当前会话；后端拿到 session_id 后会走既有 resume 路径。
// 这是全局方法（不依赖已存在的会话），所以单独给 session-bridge 的全局分支用。
export async function handleImportSessionRpc(
  io: { send: (id: number | null, result: unknown) => void; sendError: (id: number | null, message: string) => void },
  params: Record<string, any> | undefined,
  id: number | null,
  defaultCwd: string = process.cwd(),
): Promise<void> {
  const content = typeof params?.content === "string" ? params.content : "";
  if (!content) {
    io.sendError(id, "缺少 content（pi 会话 JSONL）");
    return;
  }
  const cwd = typeof params?.cwd === "string" && params.cwd.trim()
    ? params.cwd
    : defaultCwd;
  try {
    const result = importSessionContent(content, {
      cwd,
      ...(typeof params?.name === "string" ? { name: params.name } : {}),
    });
    io.send(id, result);
  } catch (error) {
    io.sendError(id, `导入会话失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function rpcImportSession(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
  await handleImportSessionRpc(io, params, id, record.cwd ?? process.cwd());
}

// ---- get_session_stats ----
export async function rpcGetSessionStats(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    const stats = record.session.getSessionStats();
    io.send(id, { stats });
    return;
  }

// ---- export_session_jsonl ----
export async function rpcExportSessionJsonl(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    const outputPath = typeof params?.output_path === "string" ? params.output_path : undefined;
    try {
      // 与 HTML 导出的差别：JSONL 是 pi 的**原始会话格式**，可被 /import 读回，
      // 也适合程序处理。HTML 只用于人看。
      const path = record.session.exportToJsonl(outputPath);
      io.send(id, { ok: true, path: path ?? outputPath ?? null });
    } catch (error) {
      io.sendError(id, `export_session_jsonl failed: ${String(error)}`);
    }
    return;
  }

// ---- export_session_html ----
export async function rpcExportSessionHtml(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    const outputPath = typeof params?.output_path === "string" ? params.output_path : undefined;
    try {
      const path = await record.session.exportToHtml(outputPath);
      io.send(id, { ok: true, path: path ?? outputPath ?? null });
    } catch (error) {
      io.sendError(id, `export_session_html failed: ${String(error)}`);
    }
    return;
  }

// ---- clear_messages ----
export async function rpcClearMessages(ctx: RpcContext): Promise<void> {
  const { io, record, params, id, sessionId } = ctx;
    // UX-CLEAR-001（Bun 直译）：清空会话上下文 = 官方 resetLeaf()——
    // 叶指针回到根，后续追加形成全新分支（条目不删除，append-only）。
    record.session.sessionManager.resetLeaf();
    io.sendEvent(sessionId, { type: "notice", payload: { level: "info", message: "会话已清空", source: "session" } });
    io.send(id, { status: "cleared" });
    return;
  }

// ---- get_last_assistant_text ----
/** 取当前分支最后一条 assistant 的纯文本，供 `/copy` 用；不改动会话。 */
export async function rpcGetLastAssistantText(ctx: RpcContext): Promise<void> {
  const { io, record, id } = ctx;
  const messages = record.session.messages as Array<{ role?: string; content?: unknown; timestamp?: unknown }>;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== "assistant") continue;
    let text = "";
    if (typeof m.content === "string") text = m.content;
    else if (Array.isArray(m.content)) {
      text = m.content
        .filter((b: unknown): b is { type: string; text?: string } => (b as { type?: string })?.type === "text")
        .map((b) => b.text ?? "")
        .join("");
    }
    if (text.trim()) {
      io.send(id, { text, timestamp: typeof m.timestamp === "number" ? m.timestamp : null });
      return;
    }
  }
  io.send(id, { text: "", timestamp: null });
}

// ---- get_messages ----
export async function rpcGetMessages(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    // 契约形状与 OMP 版一致：{ messages: [{role, content}], total }（limit<=0 → 空）
    //
    // HISTORY-CURSOR-001：`before` 是**从尾部数的绝对消息下标（不包含）**。
    // 不传 = 取最后 limit 条；传 500 = 取 [start, 500) 这一段，配合
    // start_index/has_more 前端可以一直向前翻到 0。此前只能取尾部 500 条，
    // 长会话在换设备/清缓存后永远看不到更早的历史。
    const limitRaw = Number(params?.limit);
    const limit = Number.isFinite(limitRaw) ? Math.max(0, Math.trunc(limitRaw)) : 50;
    const messages = record.session.messages as Array<{
      role?: string;
      content?: unknown;
      usage?: unknown;
      provider?: unknown;
      model?: unknown;
      timestamp?: unknown;
    }>;
    const total = messages.length;
    const beforeRaw = Number(params?.before);
    const end = Number.isFinite(beforeRaw)
      ? Math.min(Math.max(Math.trunc(beforeRaw), 0), total)
      : total;
    const start = limit <= 0 ? end : Math.max(0, end - Math.min(limit, end));
    const sliced = messages.slice(start, end);
    const result = sliced.map((m, sliceIndex) => {
      let content = "";
      if (typeof m.content === "string") {
        content = m.content;
      } else if (Array.isArray(m.content)) {
        content = m.content
          .filter((b: unknown): b is { type: string; text?: string } => (b as { type?: string })?.type === "text")
          .map((b) => b.text ?? "")
          .join("");
      }
      // pi 的 assistant 消息本来就带 usage/provider/model/timestamp
      // （`pi-ai/dist/types.d.ts: AssistantMessage`）。此前只映射 {role, content}，
      // 于是"每轮用了多少 token、哪个模型"在历史里永久丢失——清掉 localStorage
      // 缓存后脚注就没了。这里原样带上，字段保持可选：老客户端与既有测试不受影响。
      const out: Record<string, unknown> = { role: m.role ?? "unknown", content };
      // 结构化块：工具调用/思考/图片只在 content 数组里，纯文本投影会永久丢失。
      // 保留引擎原形状（只白名单字段，避免把任意内部对象带出去），前端按块重建工具卡。
      if (Array.isArray(m.content)) {
        const blocks: Array<Record<string, unknown>> = [];
        for (let blockIndex = 0; blockIndex < m.content.length; blockIndex += 1) {
          const block = m.content[blockIndex] as Record<string, unknown>;
          switch (block?.type) {
            case "text":
              blocks.push({ type: "text", text: block.text ?? "" });
              break;
            case "thinking":
              blocks.push({ type: "thinking", thinking: block.thinking ?? "", ...(block.redacted ? { redacted: true } : {}) });
              break;
            case "toolCall":
              blocks.push({
                type: "toolCall",
                id: block.id,
                name: block.name,
                arguments: block.arguments ?? {},
                ...(block.namespace ? { namespace: block.namespace } : {}),
              });
              break;
            case "image": {
              // HISTORY-IMAGE-001：一张 4K 截图 base64 常达数 MB，长会话每次
              // get_messages 都把它重新塞进 WebSocket 历史，React state 和
              // localStorage 也跟着膨胀。大图只回“图片引用”，前端按需调用
              // get_message_image 拉取；小图（图标、贴纸）继续内联，少一次往返。
              const data = typeof block.data === "string" ? block.data : "";
              const bytes = Math.max(0, Math.floor(data.length * 0.75));
              const inline = params?.include_images === true || bytes <= 8 * 1024;
              blocks.push({
                type: "image",
                mimeType: block.mimeType,
                bytes,
                ...(inline && data
                  ? { data }
                  : { image_ref: { message: start + sliceIndex, block: blockIndex } }),
              });
              break;
            }
            default:
              break;
          }
        }
        if (blocks.length > 0) out.blocks = blocks;
      }
      // toolResult 的配对键与结果元数据：没有这些，前端无法把结果贴回工具卡。
      if (m.role === "toolResult") {
        const tr = m as unknown as Record<string, unknown>;
        if (typeof tr.toolCallId === "string") out.tool_call_id = tr.toolCallId;
        if (typeof tr.toolName === "string") out.tool_name = tr.toolName;
        if (typeof tr.isError === "boolean") out.is_error = tr.isError;
        if (typeof tr.durationMs === "number") out.duration_ms = tr.durationMs;
      }
      if (m.usage && typeof m.usage === "object" && !Array.isArray(m.usage)) out.usage = m.usage;
      if (typeof m.provider === "string" && m.provider) out.provider = m.provider;
      if (typeof m.model === "string" && m.model) out.model = m.model;
      if (typeof m.timestamp === "number" && Number.isFinite(m.timestamp)) out.timestamp = m.timestamp;
      return out;
    });
    io.send(id, { messages: result, total, start_index: start, has_more: start > 0 });
    return;
  }

// ---- get_message_image ----
  /**
   * HISTORY-IMAGE-001：按 `get_messages` 返回的 image_ref 取单张原图。
   * 只做只读投影，不改变会话；message/block 都是绝对下标，越界即报错。
   */
export async function rpcGetMessageImage(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
  const messageIndex = Number(params?.message);
  const blockIndex = Number(params?.block);
  if (!Number.isInteger(messageIndex) || messageIndex < 0) {
    io.sendError(id, "message 必须是大于等于 0 的整数");
    return;
  }
  if (!Number.isInteger(blockIndex) || blockIndex < 0) {
    io.sendError(id, "block 必须是大于等于 0 的整数");
    return;
  }
  const messages = record.session.messages as Array<{ content?: unknown }>;
  const message = messages[messageIndex];
  if (!message || !Array.isArray(message.content)) {
    io.sendError(id, `找不到消息图片: message=${messageIndex}`);
    return;
  }
  const block = message.content[blockIndex] as Record<string, unknown> | undefined;
  if (!block || block.type !== "image" || typeof block.data !== "string" || !block.data) {
    io.sendError(id, `找不到消息图片: block=${blockIndex}`);
    return;
  }
  io.send(id, {
    data: block.data,
    mimeType: typeof block.mimeType === "string" ? block.mimeType : "image/png",
    bytes: Math.floor(block.data.length * 0.75),
  });
  return;
}

// ---- compact ----
export async function rpcCompact(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    // 官方 AgentSession.compact()：LLM 生成摘要条目替换旧上下文（非消息截断）。
    // pi 语义下原文 entry 不删除，`removed_count` 不再是效果指标；真正的
    // 效果看 tokensBefore / estimatedTokensAfter。保留 removed_count=0 兼容旧客户端。
    try {
      const customInstructions = params?.custom_instructions as string | undefined;
      const result = await record.session.compact(customInstructions);
      io.send(id, {
        compressed: true,
        removed_count: 0,
        tokens_before: result?.tokensBefore ?? null,
        tokens_after: result?.estimatedTokensAfter ?? null,
        detail: `压缩完成（tokens ${result?.tokensBefore ?? "?"} → 约 ${result?.estimatedTokensAfter ?? "?"}）`,
      });
    } catch (err) {
      io.sendError(id, `compact failed: ${String(err)}`);
    }
    return;
  }

// ---- session_recap ----
export async function rpcSessionRecap(ctx: RpcContext): Promise<void> {
  const { io, record, id } = ctx;
  // 会话闲置回顾（GAP-B3-001）：只生成摘要，**不往真实会话里写一轮问答**。
  // 旧实现走 session.prompt，回顾提示与回答会作为 user/assistant 落盘并进入
  // 后续上下文（19.8）；这里改用 pi 的 generateSummary，直接对当前消息做一次性
  // 摘要请求，不 append entry、不发会话事件。
  const messages = record.session.messages;
  if (!Array.isArray(messages) || messages.length === 0) {
    io.send(id, { recap: "" });
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const session = record.session as unknown as {
      _getSummarizationRequestAuth?: (
        model: unknown,
        signal?: AbortSignal,
      ) => Promise<{
        model: unknown;
        apiKey?: string;
        headers?: Record<string, string>;
        env?: Record<string, string>;
        thinkingLevel?: string;
      }>;
      agent?: { streamFunction?: unknown };
      settingsManager?: { getRetrySettings?: () => unknown };
    };
    const request = session._getSummarizationRequestAuth
      ? await session._getSummarizationRequestAuth(record.session.model, controller.signal)
      : { model: record.session.model };
    const recap = await generateSummary(
      messages,
      request.model as never,
      undefined,
      request.apiKey,
      request.headers,
      controller.signal,
      "请简要回顾当前对话：进展、已确认的事实与待办事项，80 字以内。",
      undefined,
      request.thinkingLevel as never,
      session.agent?.streamFunction as never,
      request.env,
    );
    io.send(id, { recap: recap.trim() });
  } catch {
    // 回顾是增强项：失败/超时返回空串，前端静默跳过；绝不影响会话本体。
    io.send(id, { recap: "" });
  } finally {
    clearTimeout(timer);
  }
}
