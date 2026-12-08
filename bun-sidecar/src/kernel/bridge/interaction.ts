/**
 * kernel/bridge/interaction.ts — 交互应答类 RPC。
 *
 * 从 `kernel/bridge-pi.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家：
 * 每个 `if (method === "x") { ... }` 的方法体原样复制进 `rpcX(ctx)`，
 * 分发器里对应位置改写成一行调用。
 *
 * 为什么这四个在一起：都是「前端/扩展把一个应答送回内核」，彼此不共享状态，
 * 但都与 approvalGate / extensionUi 这两条应答通道有关。
 */

import { writePermissionMode } from "./permission-write";
import type { RpcContext } from "./shared";

// ---- user_response ----
export async function rpcUserResponse(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    const interactionId: string = params?.interaction_id as string;
    const response = params?.response as string | string[] | undefined;
    if (!interactionId || response === undefined) {
      io.sendError(id, "Missing required parameters: interaction_id, response");
      return;
    }
    record.approvalGate.resolveUserApproval(interactionId, response);
    io.send(id, { ok: true });
    return;
  }

// ---- extension_ui_response ----
export async function rpcExtensionUiResponse(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    const uiId: string = params?.id as string;
    if (!uiId) {
      io.sendError(id, "Missing required parameter: id");
      return;
    }
    const hit = record.extensionUi.resolve(uiId, {
      ...(typeof params?.value === "string" ? { value: params.value } : {}),
      ...(typeof params?.confirmed === "boolean" ? { confirmed: params.confirmed } : {}),
      ...(params?.cancelled === true ? { cancelled: true } : {}),
    });
    // 未命中不报错：对话框可能已超时或被 abort 撤下，前端迟到的应答属正常竞争。
    io.send(id, { ok: true, matched: hit });
    return;
  }

// ---- set_auto_approve ----
export async function rpcSetAutoApprove(ctx: RpcContext): Promise<void> {
  const { io, record, params, id, sessionId } = ctx;
    // 与 OMP 版同语义：true → 全自动（yolo / pi "auto"），false → 逐次审批（"ask"）。
    // 两态覆盖四档是**有意**的：它是"自动执行"开关的链路，改写已选的
    // read_only / operate 就是它的语义（见 dev_docs/permission-modes.md）。
    // 区别只在于现在改完会广播，UI 不再停留在旧档位上自说自话。
    const autoApprove = params?.auto_approve === true;
    writePermissionMode(record, io, sessionId, autoApprove ? "auto" : "ask");
    io.send(id, { ok: true, permission_mode: record.permissionMode });
    return;
  }

// ---- reload_mcp_for_session ----
export async function rpcReloadMcpForSession(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    // 官方语义：MCP 扩展在 session_start 连接服务器，配置变更后需重建会话
    // （与 OMP 版 reload_mcp 的原始语义一致，非热重载）
    io.send(id, { status: "noop", detail: "pi 引擎修改 MCP 配置后请重建会话" });
    return;
  }
