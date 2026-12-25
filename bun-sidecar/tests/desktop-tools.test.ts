import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";

import { buildDesktopToolDescriptors, isDesktopAgentAvailable } from "../src/tools/desktop";
import { evaluateCapabilities } from "../src/kernel/capability-registry";
import { buildSessionCustomTools } from "../src/kernel/tools";

let tmpDir = "";
let server: http.Server | null = null;
let port = 0;
let received: Array<{ action: string; args: Record<string, unknown>; request_id: string }> = [];
let modeForNext: "normal" | "timeout" | "window_changed" = "normal";
let deltaModeNext: "none" | "delta" | "unchanged" = "none";
let verifyNext: { changed: boolean; by: string; ms: number } | null = null;
let prefetchNext: { fromPrefetch: boolean; prefetchAgeMs: number } | null = null;
let numberedNext = false;
let controlsNext: Array<Record<string, unknown>> | null = null;
const prevDataDir = process.env.MAXMA_DATA_DIR;
const prevSwitch = process.env.MAXMA_DESKTOP_CONTROL;

function writeCfg(pid = process.pid) {
  const dir = path.join(tmpDir, "api", "data");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "desktop-agent.json"), JSON.stringify({ version: 1, port, secret: "s".repeat(64), pid }));
}

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-tools-"));
  process.env.MAXMA_DATA_DIR = tmpDir;
  delete process.env.MAXMA_DESKTOP_CONTROL;
  received = [];
  modeForNext = "normal";
  deltaModeNext = "none";
  verifyNext = null;
  prefetchNext = null;
  controlsNext = null;
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => {
      const b = JSON.parse(body || "{}");
      received.push({ action: b.action, args: b.args, request_id: b.request_id });
      if (modeForNext === "window_changed") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, code: "window_changed", error: "前台窗口不符" }));
        return;
      }
      if (modeForNext === "timeout") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, code: "outcome_unknown", error: "命令超时" }));
        return;
      }
      if (b.action === "snapshot") {
        if (deltaModeNext !== "none") {
          const baseData = deltaModeNext === "unchanged"
            ? { fullSnapshot: false, delta: { fullSnapshot: false, unchanged: true, winChanged: false, lines: [] } }
            : { fullSnapshot: false, delta: { fullSnapshot: false, unchanged: false, winChanged: false, lines: ["+ d1|button|新按钮|12,34"], added: 1 } };
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true, data: { window: { hwnd: 321, pid: 456, title: "记事本", processName: "notepad" }, epoch: 8, controls: [{ id: "d1", name: "新按钮", role: "button", centerX: 12, centerY: 34 }], ...baseData } }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, data: { window: { hwnd: 123, pid: 456, title: "记事本", processName: "notepad" }, epoch: 7, controls: controlsNext ?? [{ id: "abc123def4567890", name: "保存", role: "button", centerX: 120, centerY: 60, ...(numberedNext ? { n: 12 } : {}) }], ...(prefetchNext ?? {}) } }));
        return;
      }
      if (b.action === "screenshot") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, data: { data: Buffer.from("fake-jpeg").toString("base64"), width: 100, height: 80, originX: 0, originY: 0, annotated: numberedNext, marked: numberedNext ? 3 : 0 } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, data: { clicked: true, invoked: b.action === "invoke", method: "uia-value-set", ...(verifyNext ? { verify: verifyNext } : {}) } }));
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  port = (server.address() as { port: number }).port;
  writeCfg();
});

afterEach(async () => {
  if (server) { server.close(); server = null; }
  if (prevDataDir === undefined) delete process.env.MAXMA_DATA_DIR; else process.env.MAXMA_DATA_DIR = prevDataDir;
  if (prevSwitch === undefined) delete process.env.MAXMA_DESKTOP_CONTROL; else process.env.MAXMA_DESKTOP_CONTROL = prevSwitch;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("desktop_observe / desktop_act 工具契约", () => {
  it("isDesktopAgentAvailable 校验 pid 存活、端口与 MAXMA_DESKTOP_CONTROL=off", () => {
    expect(isDesktopAgentAvailable()).toBe(true);
    writeCfg(99999999);
    expect(isDesktopAgentAvailable()).toBe(false);
    writeCfg(process.pid);
    process.env.MAXMA_DESKTOP_CONTROL = "off";
    expect(isDesktopAgentAvailable()).toBe(false);
    delete process.env.MAXMA_DESKTOP_CONTROL;
    fs.rmSync(path.join(tmpDir, "api", "data", "desktop-agent.json"));
    expect(isDesktopAgentAvailable()).toBe(false);
  });

  it("默认观察只读 UIA 控件文本表：绝不调用 screenshot、不含图片块、文本受 2400 预算约束", async () => {
    const [obs] = buildDesktopToolDescriptors({ sessionId: "s1" });
    expect(obs.approval).toBe("read");
    expect(obs.resultBudget?.maxChars).toBe(2400);
    const res = await obs.execute("t1", {}, undefined);
    expect(received.map((r) => r.action)).toEqual(["snapshot"]);
    expect(res.content.some((b) => b.type === "image")).toBe(false);
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain("abc123def4567890|button|保存");
    expect(text.length).toBeLessThanOrEqual(2400);

    received = [];
    const shotRes = await obs.execute("t2", { mode: "screenshot" }, undefined);
    // 截图也要先快照一次：桌面控制层据此登记编号→控件，且截图标注复用这次控件行
    expect(received.map((r) => r.action)).toEqual(["snapshot", "screenshot"]);
    expect((received[1].args as Record<string, unknown>).annotate).toBe(true);
    expect(shotRes.content.some((b) => b.type === "image")).toBe(true);
  });

  it("request_id 稳定幂等：同 requestKey 同参数复用同一 request_id；同 requestKey 异参数拒绝且不发请求", async () => {
    const [, act] = buildDesktopToolDescriptors({ sessionId: "s1" });
    expect(act.approval).toBe("write");
    const p = { action: "click", requestKey: "click-save-1", x: 10, y: 20 };
    const r1 = await act.execute("c1", p, undefined);
    const r2 = await act.execute("c2", p, undefined);
    expect((r1.details as { ok?: boolean }).ok).toBe(true);
    expect((r2.details as { ok?: boolean }).ok).toBe(true);
    expect(received.length).toBe(2);
    expect(received[0].request_id).toBe(received[1].request_id);
    expect(received[0].request_id).toMatch(/^[A-Za-z0-9_-]{8,128}$/);

    const conflict = await act.execute("c3", { ...p, x: 99 }, undefined);
    const payload = JSON.parse((conflict.content[0] as { text: string }).text);
    expect(payload.ok).toBe(false);
    expect(payload.code).toBe("invalid_input");
    expect(received.length).toBe(2);
  });

  it("参数校验、只读权限模式拦截、outcome_unknown 不自动重试、超时窗口变化提示重新观察", async () => {
    const [, act] = buildDesktopToolDescriptors({ sessionId: "s1", getPermissionMode: () => "read-only" });
    const ro = await act.execute("c1", { action: "click", requestKey: "ro-click-01", x: 1, y: 2 }, undefined);
    expect(JSON.parse((ro.content[0] as { text: string }).text).code).toBe("approval_denied");
    expect(received.length).toBe(0);

    const [, actNormal] = buildDesktopToolDescriptors({ sessionId: "s1", getPermissionMode: () => "auto" });
    const badKey = await actNormal.execute("c2", { action: "click", requestKey: "abc", x: 1, y: 2 }, undefined);
    expect(JSON.parse((badKey.content[0] as { text: string }).text).code).toBe("invalid_args");

    modeForNext = "timeout";
    const tOut = await actNormal.execute("c3", { action: "click", requestKey: "timeout-key1", x: 5, y: 5 }, undefined);
    const pOut = JSON.parse((tOut.content[0] as { text: string }).text);
    expect(pOut.code).toBe("outcome_unknown");
    expect(pOut.hint).toContain("禁止自动重试");
    expect(received.length).toBe(1);

    modeForNext = "window_changed";
    const wc = await actNormal.execute("c4", { action: "invoke", requestKey: "invoke-key1", targetId: "abc" }, undefined);
    expect(JSON.parse((wc.content[0] as { text: string }).text).code).toBe("window_changed");
    expect(received.length).toBe(2);
  });

  it("MAXMA_DESKTOP_CONTROL=off 时 buildSessionCustomTools 不装配两个工具，开启可用时按条件装配；能力不可用文案为桌面而非浏览器", () => {
    const fakeSession = { sessionId: "s1", sendEvent: () => {} } as never;
    writeCfg();
    const namesOn = buildSessionCustomTools(undefined, undefined, fakeSession, {}).map((t) => t.name);
    expect(namesOn).toContain("desktop_observe");
    expect(namesOn).toContain("desktop_act");

    process.env.MAXMA_DESKTOP_CONTROL = "off";
    const namesOff = buildSessionCustomTools(undefined, undefined, fakeSession, {}).map((t) => t.name);
    expect(namesOff).not.toContain("desktop_observe");
    expect(namesOff).not.toContain("desktop_act");
    process.env.MAXMA_DESKTOP_CONTROL = undefined;
    delete process.env.MAXMA_DESKTOP_CONTROL;

    const offCaps = evaluateCapabilities({ browserAvailable: false, desktopAvailable: false, desktopControlAvailable: false });
    const desktopCap = offCaps.find((c) => c.descriptor.id === "desktop");
    const dtTool = desktopCap?.toolStates.find((t) => t.name === "desktop_act");
    expect(dtTool?.availability).toBe("requires_desktop");
    expect(dtTool?.reason).toContain("桌面");
    expect(dtTool?.reason).not.toContain("内置浏览器工具需要");

    const browserOnly = offCaps.find((c) => c.descriptor.id === "browser")?.toolStates[0];
    expect(browserOnly?.reason).toContain("内置浏览器工具需要桌面端浏览器桥");
  });

  it("RT-04 增量观察：delta 模式只输出变化行、unchanged 返回极短 UNCHANGED 且 sinceSnapshot 参数透传", async () => {
    const [obs] = buildDesktopToolDescriptors({ sessionId: "s-delta" });
    const fullSize = JSON.stringify({ name: obs.name, description: obs.description, parameters: obs.parameters }).length;
    expect(fullSize).toBeLessThanOrEqual(968);

    deltaModeNext = "delta";
    const rDelta = await obs.execute("d1", { sinceSnapshot: true }, undefined);
    const tDelta = (rDelta.content[0] as { text: string }).text;
    expect(tDelta).toContain("+ d1|button|新按钮");
    expect(tDelta.length).toBeLessThan(600);
    expect((received[0].args as Record<string, unknown>).sinceSnapshot).toBe(true);

    received = [];
    deltaModeNext = "unchanged";
    const rSame = await obs.execute("d2", { sinceSnapshot: true }, undefined);
    const tSame = (rSame.content[0] as { text: string }).text;
    expect(tSame.startsWith("UNCHANGED hwnd=321")).toBe(true);
    expect(tSame.length).toBeLessThan(100);
    expect(rSame.content.some((b) => b.type === "image")).toBe(false);

    received = [];
    await obs.execute("d3", { sinceSnapshot: false }, undefined);
    expect((received[0].args as Record<string, unknown>).sinceSnapshot).toBe(false);
  });

  it("原生校验 verify 透传：changed=false 提示先重观察、changed=true 提示已确认；预算内；prefetch 命中写入 details", async () => {
    const [, act] = buildDesktopToolDescriptors({ sessionId: "s-verify" });
    verifyNext = { changed: false, by: "", ms: 151 };
    const rFalse = await act.execute("v1", { action: "invoke", requestKey: "verify-false-1", targetId: "abc" }, undefined);
    const tFalse = (rFalse.content[0] as { text: string }).text;
    expect(tFalse).toContain('"changed":false');
    expect(tFalse).toContain("未检测到变化");
    expect(tFalse).toContain("不要原样重复同一动作");
    expect(tFalse.length).toBeLessThanOrEqual(1600);

    verifyNext = { changed: true, by: "foreground", ms: 37 };
    const rTrue = await act.execute("v2", { action: "invoke", requestKey: "verify-true-01", targetId: "abc" }, undefined);
    const tTrue = (rTrue.content[0] as { text: string }).text;
    expect(tTrue).toContain('"changed":true');
    expect(tTrue).toContain("已确认生效");
    expect(tTrue).toContain("foreground");

    verifyNext = null;
    prefetchNext = { fromPrefetch: true, prefetchAgeMs: 420 };
    const [obs] = buildDesktopToolDescriptors({ sessionId: "s-verify" });
    const rObs = await obs.execute("v3", {}, undefined);
    expect((rObs.details as { fromPrefetch?: boolean }).fromPrefetch).toBe(true);
    expect((rObs.details as { prefetchAgeMs?: number }).prefetchAgeMs).toBe(420);
    expect((rObs.content[0] as { text: string }).text).toContain("abc123def4567890|button|保存");
  });

  it("控件编号（SoM）：有编号时表首列用编号、无编号回退语义 id；截图带标注编号提示；点击可只给编号", async () => {
    numberedNext = true;
    const [obs, act] = buildDesktopToolDescriptors({ sessionId: "s-num" });
    const r = await obs.execute("n1", {}, undefined);
    const text = (r.content[0] as { text: string }).text;
    expect(text).toContain("\n12|button|保存|120,60");
    expect(text).toContain("targetId 填首列编号");
    expect(text).not.toContain("abc123def4567890", "表里不应再出现 16 位 id（省 token、少抄错）");

    // 只截图：提示里告诉模型图上是编号，可直接 targetId=编号
    const shot = await obs.execute("n2", { mode: "screenshot" }, undefined);
    expect((shot.content[0] as { type: string; text: string }).text).toContain("控件编号");
    expect((received[received.length - 1].args as Record<string, unknown>).annotate).toBe(true);

    // click 只给编号（无坐标）：原样下发给桌面控制层，由助手解析控件中心
    received = [];
    const clicked = await act.execute("n3", { action: "click", requestKey: "som-click-0001", targetId: "12" }, undefined);
    expect((clicked.details as { ok?: boolean }).ok).toBe(true);
    expect(received[0].action).toBe("click");
    expect((received[0].args as Record<string, unknown>).targetId).toBe("12");
    expect((received[0].args as Record<string, unknown>).x).toBeUndefined();

    // 无编号（旧助手）退回 16 位 id，表头也随之写 id，不说谎
    numberedNext = false;
    const legacy = await obs.execute("n4", {}, undefined);
    const legacyText = (legacy.content[0] as { text: string }).text;
    expect(legacyText).toContain("abc123def4567890|button|保存");
    expect(legacyText).toContain("targetId 填首列id");
  });

  it("控件表第 5 列状态摘要：勾选/选中/展开/禁用/只读/焦点/屏外与编辑值按固定词表输出，无状态行保持旧格式", async () => {
    controlsNext = [
      { id: "a1", n: 41, name: "自动保存", role: "checkbox", centerX: 10, centerY: 20, state: true },
      { id: "a2", n: 42, name: "详细信息", role: "radio", centerX: 10, centerY: 20, selected: true },
      { id: "a3", n: 43, name: "保存", role: "button", centerX: 10, centerY: 20, disabled: true },
      { id: "a4", n: 44, name: "名称", role: "edit", centerX: 10, centerY: 20, value: "报告.docx", focus: true },
      { id: "a5", n: 45, name: "缩放", role: "combobox", centerX: 10, centerY: 20, expanded: true },
      { id: "a6", n: 46, name: "桌面", role: "listitem", centerX: 10, centerY: 20, offscreen: true },
      { id: "a7", n: 47, name: "名称", role: "header", centerX: 10, centerY: 20 },
      // 只读编辑框（资源管理器单元格日期/类型/大小）：只标 ro，不输出 v（省 token，只读内容不影响选控件）
      { id: "a8", n: 48, name: "修改日期", role: "edit", centerX: 10, centerY: 20, value: "2026/12/25", readonly: true },
    ];
    const [obs] = buildDesktopToolDescriptors({ sessionId: "s-state" });
    const res = await obs.execute("st1", {}, undefined);
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain("\n41|checkbox|自动保存|10,20|on");
    expect(text).toContain("\n42|radio|详细信息|10,20|sel");
    expect(text).toContain("\n43|button|保存|10,20|dis");
    expect(text).toContain("\n44|edit|名称|10,20|v=报告.docx,foc");
    expect(text).toContain("\n45|combobox|缩放|10,20|exp");
    expect(text).toContain("\n46|listitem|桌面|10,20|out");
    // 列标题（header）无状态时保持四列旧格式，不多花 token
    expect(text).toContain("\n47|header|名称|10,20");
    expect(text).not.toContain("47|header|名称|10,20|");
    expect(text).toContain("\n48|edit|修改日期|10,20|ro");
    expect(text).not.toContain("v=2026/12/25");
    // 表头词表里能找到滚动动作的口径（防止再被滚动条小按钮带偏）
    expect(text).toContain("勿点滚动条");
    expect(text.length).toBeLessThanOrEqual(2400);
  });
});
