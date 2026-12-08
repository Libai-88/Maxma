/**
 * kernel/bridge/permission-write.ts — 权限模式的唯一写入点（PERM-ANNOUNCE-001）。
 *
 * 从 `kernel/bridge-pi.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * 独立成文件是因为两个不同主题的 RPC 都写它：
 * `set_auto_approve`（bridge/interaction.ts，两态）与
 * `set_permission_mode`（bridge/settings-permission.ts，四档）。
 * 若留在任一文件里，另一个就要跨主题 import。
 */

import type { MaxmaPermissionMode } from "../types";
import type { PiBridgeIo, PiSessionRecord } from "./shared";

/**
 * 权限模式的**唯一写入点**（PERM-ANNOUNCE-001）。
 *
 * `record.permissionMode` 有两个写入方，语义还不一样：`set_permission_mode` 四档任选，
 * `set_auto_approve` 只有两态（开 → auto，关 → ask）。以前两条链各自只回自己的 RPC
 * 结果，谁都不广播——于是拨完「自动执行」开关，权限选择器仍按自己 GET 到的旧值渲染，
 * 显示的是内核并不在的档位（同一会话的另一个标签页同样看不见）。现在两条写入路径都
 * 经这里，**每次写入广播一次 `permission_mode_updated`**，前端以事件为唯一收敛点。
 */
export function writePermissionMode(
  record: PiSessionRecord,
  io: PiBridgeIo,
  sessionId: string,
  mode: MaxmaPermissionMode,
): void {
  record.permissionMode = mode;
  // 切到自动执行时，之前挂起的审批必须一起放行：模型在上一张卡被批准后
  // 立刻可能发起下一次 tool_call（审批门按旧档位问了一次），如果只改档位，
  // 这张卡永远等不到答复——用户看到「已切自动执行，却还卡着一张批准卡」。
  if (mode === "auto") {
    try {
      const released = record.approvalGate.approveAllPending();
      if (released > 0) {
        console.log(`[approval] auto mode released ${released} pending approval(s)`);
      }
    } catch {
      /* gate 可能未装配 */
    }
  }
  io.sendEvent(sessionId, {
    type: "permission_mode_updated",
    payload: { permission_mode: mode },
  });
}
