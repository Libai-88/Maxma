/**
 * kernel/bridge/session-tree.ts — 会话树导航类 RPC。
 *
 * 从 `kernel/bridge-pi.ts` 拆出（体量棘轮）。各 RPC 分发方法对应 `rpcX(ctx)`。
 * 注：RT-07 修复了 `rpcUndo` 只移动 sessionManager 叶指针却未同步 `agent.state.messages` 的存量缺陷
 * （统一经 `switchBranchAndSyncMessages` 走公开 API 精确设叶并重建运行时消息投影）。
 *
 * 为什么这四个在一起：`get_tree` / `navigate_tree` / `fork_session` / `undo`
 * 都操作官方 `sessionManager` 的条目树与叶指针。树形状、叶指针移动、
 * 分叉语义只有一份定义，拆开就会出现「读树用一个理解、改树用另一个理解」。 */

import { SessionManager } from "@earendil-works/pi-coding-agent";

import { normalizeSessionId } from "../session-catalog";
import { MAX_TOOL_CALLS_PER_TURN } from "./shared";
import type { RpcContext } from "./shared";

// ---- undo ----
/**
 * 精确设置会话分支叶并同步运行时消息上下文（公开 API：branch/resetLeaf + buildSessionProjection）。
 * 修复存量隐患：此前只调 sm.branch()/resetLeaf() 而未同步 agent.state.messages，
 * 导致 undo / checkpoint restore 返回成功但 session.messages（模型下一轮上下文与 /messages 拉取源）仍是旧分支内容。
 */
export function switchBranchAndSyncMessages(session: RpcContext["record"]["session"], targetLeafId: string | null): void {
  const sm = session.sessionManager;
  if (targetLeafId === null) sm.resetLeaf();
  else sm.branch(targetLeafId);
  session.agent.state.messages = sm.buildSessionProjection().messages as typeof session.agent.state.messages;
}

export async function rpcUndo(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    // 官方会话语义：会话 append-only（条目不可改/删），"回退"= 把叶指针移到更早条目并同步上下文。
    const steps: number = Math.max(1, Number(params?.steps) || 1);
    const sm = record.session.sessionManager;
    const branch = sm.getBranch() as Array<{ id?: string; type?: string; parentId?: string | null; message?: { role?: string } }>;
    let turns = 0;
    let targetParentId: string | null | undefined;
    for (let i = branch.length - 1; i >= 0; i--) {
      const entry = branch[i]!;
      if (entry.type === "message" && entry.message?.role === "user") {
        turns += 1;
        if (turns >= steps) {
          targetParentId = entry.parentId ?? null;
          break;
        }
      }
    }
    if (targetParentId === undefined) {
      io.send(id, { removed: 0, turns_removed: 0, detail: "no turns to undo" });
      return;
    }
    const before = sm.getBranch().length;
    switchBranchAndSyncMessages(record.session, targetParentId);
    const after = sm.getBranch().length;
    io.send(id, { removed: Math.max(0, before - after), turns_removed: turns });
    return;
  }

// ---- get_tree ----
  // ── 会话树（TREE-001）──
  //
  // pi 把会话存成**树**（append-only entry + 活动 leaf），但此前 Maxma 只用过
  // `getBranch()` 与 `getLeafId()`，整棵树从未暴露，用户看不到"分过哪些支"。
  // 这里只做**只读投影**：把官方 SessionTreeNode 压成前端能直接渲染的形状，
  // 不透传原始 entry——它含前端不消费的字段且随 pi 版本变化（前端只认 Maxma 契约）。
export async function rpcGetTree(ctx: RpcContext): Promise<void> {
  const { io, record, params, id, sessionId } = ctx;
    const sm = record.session.sessionManager;
    const leafId = sm.getLeafId();

    // 官方 `SessionTreeNode` 是判别联合（SessionEntry 各成员形状不同），
    // 直接当 Record 转会被 tsc 拒绝（TS2352）。这里用 unknown 过渡后按字段读——
    // 我们只取 id/type/timestamp/message.role 这些**所有成员共有**的字段。
    type RawEntry = { id?: string; parentId?: string | null; type?: string; timestamp?: string; message?: { role?: string; content?: unknown } };

    /** 从 entry 里抽一段人类可读预览。 */
    const previewOf = (entry: RawEntry): string => {
      const type = String(entry.type ?? "");
      if (type === "message") {
        const role = String(entry.message?.role ?? "unknown");
        let text = "";
        const content = entry.message?.content;
        if (typeof content === "string") text = content;
        else if (Array.isArray(content)) {
          text = content
            .map((c) => (c && typeof c === "object" && (c as { type?: string }).type === "text"
              ? String((c as { text?: unknown }).text ?? "")
              : ""))
            .join(" ");
        }
        const flat = text.replace(/\s+/g, " ").trim();
        return `${role}: ${flat.length > 80 ? `${flat.slice(0, 80)}…` : flat}`;
      }
      if (type === "compaction") return "(上下文压缩摘要)";
      if (type === "branch_summary") return "(分支摘要)";
      if (type === "model_change") return "(切换模型)";
      if (type === "thinking_level_change") return "(切换思考档位)";
      if (type === "label") return "(书签)";
      return `(${type || "entry"})`;
    };

    interface TreeOut {
      id: string;
      parentId: string | null;
      type: string;
      role: string | null;
      preview: string;
      timestamp: string | null;
      label: string | null;
      isLeaf: boolean;
      children: TreeOut[];
    }

    const project = (node: { entry?: unknown; children?: unknown[]; label?: string }): TreeOut => {
      const entry = (node.entry ?? {}) as RawEntry;
      const id = String(entry.id ?? "");
      return {
        id,
        parentId: entry.parentId ?? null,
        type: String(entry.type ?? ""),
        role: entry.message?.role ? String(entry.message.role) : null,
        preview: previewOf(entry),
        timestamp: entry.timestamp ?? null,
        label: node.label ?? null,
        isLeaf: id === leafId,
        children: (node.children ?? []).map((c) => project(c as never)),
      };
    };

    const rawTree = sm.getTree() as unknown as Array<{ entry?: unknown; children?: unknown[]; label?: string }>;
    io.send(id, {
      session_id: sessionId,
      leaf_id: leafId,
      session_name: sm.getSessionName() ?? null,
      entry_count: sm.getEntryCount(),
      tree: rawTree.map(project),
    });
    return;
  }

// ---- set_tree_label ----
export async function rpcSetTreeLabel(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
  const targetId = typeof params?.target_id === "string" ? params.target_id : "";
  if (!targetId) {
    io.sendError(id, "Missing required parameter: target_id");
    return;
  }
  const raw = typeof params?.label === "string" ? params.label : "";
  const label = raw.trim().slice(0, 120);
  try {
    // 官方 appendLabelChange：label 为空即清除；条目树 append-only，不删历史。
    const entryId = record.session.sessionManager.appendLabelChange(targetId, label || undefined);
    io.send(id, { ok: true, entry_id: entryId, target_id: targetId, label: label || null });
  } catch (error) {
    io.sendError(id, `setTreeLabel failed: ${String(error)}`);
  }
}

// ---- navigate_tree ----
  // ── 树内导航（TREE-002）──
  //
  // 官方 `navigateTree(targetId, {summarize})`：把 leaf 移到某个 entry，
  // 可选对离开的分支生成 LLM 摘要。**不删除任何条目**（append-only）。
export async function rpcNavigateTree(ctx: RpcContext): Promise<void> {
  const { io, record, params, id, sessionId } = ctx;
    const targetId = params?.target_id as string | undefined;
    if (!targetId) {
      io.sendError(id, "Missing required parameter: target_id");
      return;
    }
    const summarize = params?.summarize === true;
    const customInstructions = typeof params?.custom_instructions === "string"
      ? params.custom_instructions
      : undefined;
    try {
      const result = await record.session.navigateTree(targetId, {
        ...(summarize ? { summarize: true } : {}),
        ...(customInstructions !== undefined ? { customInstructions } : {}),
      });
      io.send(id, {
        cancelled: result.cancelled,
        aborted: result.aborted === true,
        leaf_id: record.session.sessionManager.getLeafId(),
        ...(result.summaryEntry ? { summary: true } : {}),
        ...(result.editorText !== undefined ? { editor_text: result.editorText } : {}),
      });
    } catch (error) {
      io.sendError(id, `navigateTree failed: ${String(error)}`);
    }
    return;
  }

// ---- clone_session ----
  // ── 克隆当前会话（HIST-CLONE-001）──
  //
  // 与 fork_session 的差别：fork 要指定某个 entry 并收窄到它；clone 复制
  // **当前叶节点为止**的完整历史，不改 leaf。两者都只建磁盘文件，由后端
  // 走 create_session(resume_session_id) 变成活会话。
export async function rpcCloneSession(ctx: RpcContext): Promise<void> {
  const { io, record, id } = ctx;
  const sm = record.session.sessionManager;
  const sourceFile = sm.getSessionFile();
  if (!sourceFile) {
    io.sendError(id, "当前会话未持久化，无法克隆");
    return;
  }
  if (sm.getEntryCount() === 0) {
    io.sendError(id, "这个会话还没有内容，无法克隆");
    return;
  }
  try {
    const cloned = SessionManager.forkFrom(sourceFile, sm.getCwd());
    io.send(id, {
      session_id: normalizeSessionId(cloned.getSessionId()) ?? cloned.getSessionId(),
      session_file: cloned.getSessionFile() ?? null,
      entry_count: cloned.getEntryCount(),
    });
  } catch (error) {
    io.sendError(id, `克隆失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

// ---- fork_session ----
  // ── 分叉（TREE-003）──
  //
  // 从某条 entry 分出新会话。实现路径：
  //   `SessionManager.forkFrom(src, cwd)` 复制整个会话 → `branch(targetId)` 收窄到分叉点。
  // 不走 `AgentSessionRuntime.fork`：那需要改 `record` 的会话持有结构与生命周期，风险高。
  //
  // 注意：fork 出的是**磁盘上的新会话文件**，调用方（后端）负责用它的路径走
  // `create_session(resume_session_id)` 把它变成活会话。这里只建文件、返回 id。
export async function rpcForkSession(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    const entryId = params?.entry_id as string | undefined;
    if (!entryId) {
      io.sendError(id, "Missing required parameter: entry_id");
      return;
    }
    const sm = record.session.sessionManager;
    const sourceFile = sm.getSessionFile();
    if (!sourceFile) {
      // 内存会话（inMemory）没有磁盘文件可复制。
      io.sendError(id, "当前会话未持久化，无法分叉");
      return;
    }
    // 分叉点必须是本会话里真实存在的 entry，否则 branch() 会静默落到根。
    if (!sm.getEntry(entryId)) {
      io.sendError(id, `找不到分叉点 entry: ${entryId}`);
      return;
    }
    // 空会话没有有效 JSONL（pi 在首次追加内容时才落盘），fork 会被引擎拒绝。
    // 提前给出可读原因，而不是把引擎的技术性异常原样抛给界面。
    if (sm.getEntryCount() === 0) {
      io.sendError(id, "这个会话还没有内容，无法分叉");
      return;
    }
    try {
      const forked = SessionManager.forkFrom(sourceFile, sm.getCwd());
      // 收窄到分叉点：forkFrom 复制了整个会话，branch 把 leaf 移过去。
      forked.branch(entryId);
      io.send(id, {
        session_id: normalizeSessionId(forked.getSessionId()) ?? forked.getSessionId(),
        session_file: forked.getSessionFile() ?? null,
        entry_id: entryId,
        entry_count: forked.getEntryCount(),
      });
    } catch (error) {
      io.sendError(id, `分叉失败：${error instanceof Error ? error.message : String(error)}`);
    }
    return;
  }
