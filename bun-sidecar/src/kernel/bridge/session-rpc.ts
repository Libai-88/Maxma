/**
 * kernel/bridge/session-rpc.ts — pi 引擎 RPC 方法分发表
 *
 * 从 kernel/bridge-pi.ts（902 行）按域搬出（R13 体量棘轮 D3）。逻辑逐字未改，
 * 只把 import 的相对根从 kernel/ 换成 bridge/；对外导出仍由 bridge-pi.ts 门面转出。
 */

import { randomUUID } from "node:crypto";
import {
  AgentSessionRuntime,
  SessionManager,
  getAgentDir,
  type AgentSessionRuntimeDiagnostic,
  type AgentSessionServices,
  type ExtensionCommandContextActions,
} from "@earendil-works/pi-coding-agent";
import type { AgentSession as PiAgentSession } from "@earendil-works/pi-coding-agent";

import { MAXMA_DEFAULT_PI_TOOLS, createMaxmaSession } from "../pi-session";
import { ensureBashOnPath, planFallbackTools } from "../shell-availability";
import { powershellFallbackNote, probeBash, probePowerShell } from "../shell-health";
import { createMaxmaApprovalGate, type MaxmaApprovalGate } from "../approval-gate";
import { createExtensionUiBridge, type ExtensionUiBridge } from "../extension-ui";
import { mapPiAgentEventToMaxma, type PiDoneGuard } from "../events";
import { nonEmptyStringList } from "../path-policy";
import { createRequestFingerprintEpoch, createRequestFingerprintSecret } from "../request-telemetry";

import { resolvePiModel, registerMaxmaModelCatalog, resolveMaxmaModelScope, type MaxmaModelCatalogEntry } from "../model";
import { loadPersonaSystemPrompt } from "../persona-prompt";
import { buildSessionCustomTools } from "../tools";
import { createSubagentTool, type SubagentLimits } from "../subagent";
import { normalizeDisabledExtensionIds } from "../extensions";
import { collectSessionDiagnostics } from "../session-diagnostics";
import { createSubmitPlanTool, rejectPendingPiPlansForSession, type PiPendingPlan } from "../plan";
import { emptyGoalState, restoreGoalState } from "../goal";

/**
 * 再导出：bun-backend 的 server.ts / routes/sessions.ts 需要这个类型来构造
 * hubPlans。此前它们直接 `import { type PiPendingPlan } from ".../bridge-pi"`，
 * 而 bridge-pi 只是**内部 import** 了它 —— 后端 tsc 因此报 TS2459（声明了但未导出）。
 */
export type { PiPendingPlan } from "../plan";
import type { MaxmaPermissionMode, MaxmaSessionOptions } from "../types";
import { MAXMA_PERMISSION_MODES } from "../pi-contract";
import { maxmaProjectRoot } from "../project-paths";
import { findPersistedSession, normalizeSessionId } from "../session-catalog";

// ── 共享类型与常量 ────────────────────────────────────────
// 已抽到 kernel/bridge/shared.ts（体量棘轮）。放在独立文件是为了打断类型环：
// bridge/*.ts 需要 PiSessionRecord，若类型留在这里就会形成
// bridge-pi → bridge/x → bridge-pi。
import { MAX_TOOL_CALLS_PER_TURN } from "./shared";
import type { PiBridgeDeps, PiBridgeIo, PiSessionRecord, RpcContext } from "./shared";
import {
  rpcModelAuthProviders,
  rpcModelAuthStatus,
  rpcModelLogin,
  rpcModelLogout,
} from "./model-auth";

// ── 权限模式写入 ──────────────────────────────────────────
// 已抽到 kernel/bridge/permission-write.ts（体量棘轮）。set_auto_approve 与
// set_permission_mode 都要写它，留在任一主题文件里都要跨主题 import。
import { writePermissionMode } from "./permission-write";
import { rpcUserResponse, rpcExtensionUiResponse, rpcSetAutoApprove, rpcReloadMcpForSession } from "./interaction";
import { rpcGetSettings, rpcSetSettings, rpcSetPermissionMode } from "./settings-permission";
import { rpcPrompt, rpcSteer, rpcCancel, rpcDestroySession, rpcGetHealth, rpcGetSessionState, rpcSetThinkingLevel, rpcCycleThinkingLevel, rpcAbortRetry, rpcBash, rpcAbortBash, rpcClearQueue } from "./session-lifecycle";
import { rpcCheckpointAction, rpcSetPlanMode, rpcPlanAction, rpcGoalAction, rpcGetGoalState } from "./plan-goal";
import {
  rpcAbortCompaction, rpcGetThinkingLevels, rpcGetContextUsage, rpcReloadSessionResources,
  rpcContextEdit, rpcSetSessionName, rpcListPromptTemplates, rpcGetCommands, rpcGetSessionStats,
  rpcGetEntries,
  rpcImportSession,
  rpcExportSessionJsonl, rpcExportSessionHtml, rpcClearMessages, rpcGetMessages, rpcGetMessageImage, rpcGetLastAssistantText,
  rpcCompact, rpcSessionRecap,
} from "./context-export";
import { rpcUndo, rpcGetTree, rpcSetTreeLabel, rpcNavigateTree, rpcForkSession, rpcCloneSession } from "./session-tree";
import { rpcCycleModel } from "./model-scope";
import { handlePiPackagesRpc } from "./packages";

/**
 * pi 会话的 RPC 分发（dispatcher 检测到 piSessions 命中后进入）。
 * 支持：prompt / cancel / destroy_session / get_health / user_response /
 * set_auto_approve / reload_mcp_for_session（重建会话语义）。
 * 其余方法显式 unsupported——不允许静默黑洞。
 */
export async function handlePiSessionRpc(
  deps: PiBridgeDeps,
  method: string,
  sessionId: string,
  params: Record<string, any>,
  id: number | null,
): Promise<void> {
  const io = deps.io;
  const record = deps.sessions.get(sessionId);
  // 复活/重连后的会话由别的通道创建：事件出口换绑到当前 RPC 的 io。
  if (record) record.io = io;
  if (!record) {
    io.sendError(id, `pi session not found: ${sessionId}`);
    return;
  }
  const ctx: RpcContext = { deps, io, record, method, sessionId, params, id };

  if (method === "prompt") { return rpcPrompt(ctx); }

  if (method === "steer" || method === "follow_up") { return rpcSteer(ctx); }

  if (method === "cancel") { return rpcCancel(ctx); }

  // 用户 shell 模式：pi CLI 的 `!` / `!!`。不经过模型，但结果进上下文（或
  // exclude_from_context 时只留在会话历史里）。
  if (method === "bash") { return rpcBash(ctx); }
  if (method === "abort_bash") { return rpcAbortBash(ctx); }

  if (method === "destroy_session") { return rpcDestroySession(ctx); }

  if (method === "get_health") { return rpcGetHealth(ctx); }

  // M3：pi 原生模型 OAuth 登录面（不代理 token，只驱动官方 ModelRuntime）。
  if (method === "model_auth_providers") { return rpcModelAuthProviders(ctx); }
  if (method === "model_auth_status") { return rpcModelAuthStatus(ctx); }
  if (method === "model_login") { return rpcModelLogin(ctx); }
  if (method === "model_logout") { return rpcModelLogout(ctx); }

  // ── 会话状态（STATE-001）──
  //
  // pi 的 `AgentSession` 暴露了一组"当前是什么状态"的只读视图：选中模型、
  // **虚拟模型路由后的实际模型**（`routedModel`）、思考档位、是否空闲、是否在压缩。
  // 此前 Maxma 一个都没读——界面上「模型」显示的是它自己记的那个 id，
  // 引擎实际用谁回的话完全不可见。
  //
  // `routedModel` 尤其重要：选中虚拟模型时（扩展通过 `pi.registerVirtualModel`
  // 注册），`model` 是虚拟选择，`routedModel` 才是**最近一次真正应答的物理模型**。
  // 不暴露它，用户就永远不知道自动路由把他发给了谁。
  if (method === "get_session_state") { return rpcGetSessionState(ctx); }

  // R5：scoped models 的“下一个/上一个模型”。只驱动官方 cycleModel，
  // 不把模型选择写进全局默认（persist:false 由 bridge/model-scope 控制）。
  if (method === "cycle_model") { return rpcCycleModel(ctx); }

  if (method === "user_response") { return rpcUserResponse(ctx); }

  // EXT-UI-001：扩展对话框的应答（select/confirm/input/editor）。
  // 与 user_response 分开：那条走审批门（超时默认拒绝），这条走扩展 UI 桥
  // （超时按官方默认值回填）。混用会让两类超时语义互相污染。
  if (method === "extension_ui_response") { return rpcExtensionUiResponse(ctx); }

  if (method === "set_auto_approve") { return rpcSetAutoApprove(ctx); }

  if (method === "reload_mcp_for_session") { return rpcReloadMcpForSession(ctx); }

  if (method === "undo") { return rpcUndo(ctx); }

  if (method === "get_settings") { return rpcGetSettings(ctx); }

  if (method === "set_settings") { return rpcSetSettings(ctx); }

  if (method === "checkpoint_action") { return rpcCheckpointAction(ctx); }

  if (method === "set_plan_mode") { return rpcSetPlanMode(ctx); }

  if (method === "plan_action") { return rpcPlanAction(ctx); }

  if (method === "goal_action") { return rpcGoalAction(ctx); }

  if (method === "get_goal_state") { return rpcGetGoalState(ctx); }

  // ── 会话树（TREE-001）──
  //
  // pi 把会话存成**树**（append-only entry + 活动 leaf），但此前 Maxma 只用过
  // `getBranch()` 与 `getLeafId()`，整棵树从未暴露，用户看不到"分过哪些支"。
  // 这里只做**只读投影**：把官方 SessionTreeNode 压成前端能直接渲染的形状，
  // 不透传原始 entry——它含前端不消费的字段且随 pi 版本变化（前端只认 Maxma 契约）。
  if (method === "get_tree") { return rpcGetTree(ctx); }
  if (method === "set_tree_label") { return rpcSetTreeLabel(ctx); }

  // ── 树内导航（TREE-002）──
  //
  // 官方 `navigateTree(targetId, {summarize})`：把 leaf 移到某个 entry，
  // 可选对离开的分支生成 LLM 摘要。**不删除任何条目**（append-only）。
  if (method === "navigate_tree") { return rpcNavigateTree(ctx); }

  // ── 分叉（TREE-003）──
  //
  // 从某条 entry 分出新会话。实现路径**实测选定**（见 pi-shell-capability-plan.md §二.3）：
  //   `SessionManager.forkFrom(src, cwd)` 复制整个会话 → `branch(targetId)` 收窄到分叉点。
  // 不走 `AgentSessionRuntime.fork`：那需要改 `record` 的会话持有结构与生命周期，风险高。
  //
  // 注意：fork 出的是**磁盘上的新会话文件**，调用方（后端）负责用它的路径走
  // `create_session(resume_session_id)` 把它变成活会话。这里只建文件、返回 id。
  if (method === "fork_session") { return rpcForkSession(ctx); }
  if (method === "clone_session") { return rpcCloneSession(ctx); }

  // ── 会话重命名 / 统计 / 导出（TREE-004）──
  //
  // 都是 pi 的 AgentSession 直接能力，此前一个都没接。
  // ── 取消压缩 / 分支摘要（ABORT-COMPACT-001）──
  //
  // 压缩要调用模型生成摘要。provider 挂了或网络卡住时，压缩会长时间挂着，
  // 而此前 Maxma 只有一个「开始压缩」没有「取消」——用户只能干等或杀进程。
  // pi 有 `abortCompaction()` / `abortBranchSummary()`，接上即可。
  if (method === "abort_compaction") { return rpcAbortCompaction(ctx); }

  // ── 思考档位能力（THINKING-CAP-001）──
  //
  // pi 按**当前模型**裁剪可用思考档位（`getAvailableThinkingLevels()`），
  // 不支持的档位会被静默钳到最接近的值。此前 Maxma 的档位选择器无条件列出
  // 全部 7 档——用户选 `max`、实际跑的是 `medium`，界面上没有任何提示。
  if (method === "get_thinking_levels") { return rpcGetThinkingLevels(ctx); }
  if (method === "set_thinking_level") { return rpcSetThinkingLevel(ctx); }
  if (method === "cycle_thinking_level") { return rpcCycleThinkingLevel(ctx); }

  // 自动重试可能卡在退避等待；pi CLI 有 abort_retry，RPC 也要有对应入口。
  if (method === "abort_retry") { return rpcAbortRetry(ctx); }

  // ── 上下文用量（CTX-USAGE-001）──
  //
  // pi 有**权威**的 `getContextUsage()`，返回 `{tokens, contextWindow, percent}`
  // （压缩后到下一次 assistant 响应前 tokens/percent 为 null，这是官方语义）。
  //
  // 此前 Maxma 没用它：后端拿 `get_messages` 自己按"字符数/2"估——
  // 中文场景下这个比例与真实分词差得很远，用户看到的上下文环（与"快满了会压缩"
  // 的提示）其实不是引擎认为的数字。这条 RPC 把权威值透出来，后端优先用它。
  if (method === "get_context_usage") { return rpcGetContextUsage(ctx); }

  // ── 资源热重载（RELOAD-001）──
  //
  // `session.reload()` 重新加载扩展、技能、提示词模板、主题与上下文文件，
  // **不重建会话**（历史与活动分支都保留）。此前 Maxma 只能靠"新建会话"让
  // 新装的技能/模板生效——而新建会话意味着丢上下文。
  //
  // 与既有的 `reload_mcp_for_session` 不是一回事：那条只针对 MCP 且恒 noop
  // （MCP 清单由后端在 create_session 时装配），这条是引擎级的全量资源重载。
  if (method === "reload_session_resources") { return rpcReloadSessionResources(ctx); }

  // ── 上下文编辑（CTX-EDIT-001）──
  //
  // pi 的 `appendContextEdit(targetId, replacement)` 是**只影响未来模型上下文**的
  // 附录式修改：`replacement: null` 让该条 entry 从此不进入模型上下文，
  // 但不删除原始历史、不改界面、不改计费。这是"这条别让模型再看到了"的正确做法，
  // 比真删消息安全得多。
  if (method === "context_edit") { return rpcContextEdit(ctx); }

  if (method === "set_session_name") { return rpcSetSessionName(ctx); }

  // ── Prompt templates（PROMPT-TPL-001）──
  //
  // pi 的 ResourceLoader 本来就会扫 `~/.pi/agent/prompts/*.md` 与 `.pi/prompts/`，
  // `session.promptTemplates` 直接可读。此前 Maxma 既没暴露清单，前端斜杠补全
  // 也只认 10 条硬编码命令——用户放进去的模板等于不存在。
  if (method === "list_prompt_templates") { return rpcListPromptTemplates(ctx); }
  if (method === "get_commands") { return rpcGetCommands(ctx); }

  if (method === "get_session_stats") { return rpcGetSessionStats(ctx); }

  if (method === "export_session_jsonl") { return rpcExportSessionJsonl(ctx); }

  if (method === "export_session_html") { return rpcExportSessionHtml(ctx); }

  if (method === "set_permission_mode") { return rpcSetPermissionMode(ctx); }

  if (method === "clear_messages") { return rpcClearMessages(ctx); }

  if (method === "get_messages") { return rpcGetMessages(ctx); }
  if (method === "get_message_image") { return rpcGetMessageImage(ctx); }
  if (method === "get_last_assistant_text") { return rpcGetLastAssistantText(ctx); }
  if (method === "get_entries") { return rpcGetEntries(ctx); }
  if (method === "import_session") { return rpcImportSession(ctx); }
  if (method === "clear_queue") { return rpcClearQueue(ctx); }

  if (method === "compact") { return rpcCompact(ctx); }

  if (method === "session_recap") { return rpcSessionRecap(ctx); }

  io.sendError(id, `pi engine: method "${method}" not yet migrated (see docs/contracts/agent-rpc.md §8)`);
}
