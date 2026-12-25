import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { TerminalSessionManager } from "../src/tools/terminal";
import { isConPtyUnavailable, ptyHostEnvReason, warnPtySkip } from "./support/pty-env";

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}

const ptyEnv = ptyHostEnvReason();
const ptyTest = ptyEnv ? test.skip : test;

describe("终端宿主进程生命周期回收", () => {
  ptyTest("最后一个终端会话关闭后，pty-host.exe 在空闲阈值后自动关闭并回调清理，0 子进程残留", async () => {
    if (ptyEnv) { warnPtySkip("宿主空闲回收", ptyEnv); return; }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rt-term-idle-"));
    let idleFired = false;
    const mgr = new TerminalSessionManager({ cwd: tmp, idleHostMs: 250, onIdleEmpty: () => { idleFired = true; } });
    try {
      const r = await mgr.execCommand({ cmd: "Write-Output IDLE_HOST_OK", tty: false, yield_time_ms: 10_000 });
      const text = String(r.content[0]?.text ?? "");
      if (isConPtyUnavailable(text)) { warnPtySkip("宿主空闲回收", text.trim()); return; }
      expect(r.details?.ok).toBe(true);
      const sid = r.details?.session_id as number;
      expect(Number.isInteger(sid)).toBe(true);
      expect(mgr.isHostRunning()).toBe(true);
      const client = (mgr as unknown as { client: { getPid(): number | null } }).client;
      const hostPid = client.getPid()!;

      await mgr.killSession(sid);
      expect(idleFired).toBe(false);
      // 空闲阈值后自动 dispose：宿主退出、pty-host 进程消失、回调触发
      const t0 = Date.now();
      while (Date.now() - t0 < 10_000 && (!idleFired || mgr.isHostRunning())) {
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(idleFired).toBe(true);
      expect(mgr.isHostRunning()).toBe(false);
      expect(pidAlive(hostPid)).toBe(false);
    } finally {
      await mgr.dispose();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 60_000);
});
