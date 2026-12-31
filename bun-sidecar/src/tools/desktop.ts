/**
 * tools/desktop.ts — 桌面原生控制工具（desktop_observe / desktop_act）。
 *
 * 设计原则（对标 controls-first 方案）：默认只回 UIA 控件文本表（省 Token、低延迟、不依赖多模态看图），
 * 优先 invoke / UIA ValuePattern 原生调用，坐标点击仅作兜底；绝不自动循环截图。
 * 回环 HTTP 调用主进程 desktop-agent-server（配置在 <data>/api/data/desktop-agent.json，pid 存活校验）。
 */

import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import * as crypto from "node:crypto";

import type { MaxmaToolDescriptor, MaxmaToolContent, MaxmaToolResult } from "./descriptor";
import { maxmaDataRoot } from "../kernel/project-paths";

export interface DesktopToolContext {
  sessionId?: string;
  getPermissionMode?: () => string;
}

interface DesktopConfig {
  port: number;
  secret: string;
  pid: number;
}

function configPath(): string {
  return path.join(maxmaDataRoot(), "api", "data", "desktop-agent.json");
}

export function isDesktopAgentAvailable(): boolean {
  if (process.env.MAXMA_DESKTOP_CONTROL === "off") return false;
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(), "utf8")) as Partial<DesktopConfig>;
    if (typeof raw.port !== "number" || !Number.isInteger(raw.port) || raw.port <= 0 || raw.port > 65535) return false;
    if (typeof raw.secret !== "string" || raw.secret.length < 32) return false;
    if (typeof raw.pid !== "number" || !Number.isInteger(raw.pid) || raw.pid <= 0) return false;
    try { process.kill(raw.pid, 0); } catch { return false; }
    return true;
  } catch {
    return false;
  }
}

async function readConfig(): Promise<DesktopConfig | null> {
  try {
    const raw = JSON.parse(await fsp.readFile(configPath(), "utf8")) as Partial<DesktopConfig>;
    if (typeof raw.port !== "number" || typeof raw.secret !== "string") return null;
    return { port: raw.port, secret: raw.secret, pid: Number(raw.pid) || 0 };
  } catch {
    return null;
  }
}

function sha(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex");
}

function fail(code: string, message: string, kind: "retryable" | "invalid_input" | "unavailable" | "needs_confirmation", hint: string): MaxmaToolResult {
  return {
    content: [{
      type: "text",
      text: JSON.stringify({ ok: false, failureKind: kind, code, error: message.slice(0, 600), retryable: kind === "retryable", needsUser: kind === "needs_confirmation", hint }),
    }],
    details: { ok: false, failureKind: kind, code },
  };
}

interface ServerReply {
  ok?: boolean;
  data?: Record<string, unknown>;
  code?: string;
  error?: string;
  hint?: string;
}

async function callServer(cfg: DesktopConfig, action: string, args: Record<string, unknown>, requestId: string, timeoutMs: number, externalSignal?: AbortSignal): Promise<ServerReply> {
  const res = await fetch(`http://127.0.0.1:${cfg.port}/execute`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-maxma-desktop-secret": cfg.secret },
    body: JSON.stringify({ action, args, request_id: requestId }),
    signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(externalSignal ? [externalSignal] : [])]),
  });
  const json = (await res.json().catch(() => null)) as ServerReply | null;
  if (!json) return { ok: false, code: "outcome_unknown", error: `HTTP ${res.status} 无有效 JSON 响应` };
  return json;
}

function describeServerFailure(r: ServerReply, action: string): MaxmaToolResult {
  const code = r.code || "command_failed";
  const msg = r.error || "桌面动作失败";
  if (code === "outcome_unknown") {
    return fail("outcome_unknown", msg, "retryable", "禁止自动重试本动作：先用 desktop_observe 查看屏幕真实状态，确认未生效再重新发起。");
  }
  if (code === "desktop_not_running" || code === "asr_timeout") {
    return fail("desktop_not_running", msg, "unavailable", "桌面助手未运行或已断开：告知用户检查桌面端是否开启，不要连续重试写操作。");
  }
  if (code === "approval_denied" || code === "approval_required") {
    return fail(code, msg, "needs_confirmation", "需要用户在原生确认窗/审批中处理：不要代点或用脚本绕过确认窗。");
  }
  if (code === "stale_target" || code === "window_changed" || code === "target_not_found") {
    return fail(code, msg, "invalid_input", "目标控件或前台窗口已变化：先重新 desktop_observe 获取最新 targetId 与 expectedWindow。");
  }
  if (code === "physical_input_detected" || code === "emergency_stopped") {
    return fail(code, msg, "invalid_input", "用户已接管键鼠或急停：停止桌面操作序列，向用户汇报并等待指示。");
  }
  if (code === "unauthorized") return fail(code, msg, "unavailable", "桌面控制未获授权或已关闭。");
  void action;
  return fail(code, msg, "invalid_input", "参数或目标不合法：修正参数后重试，或换用 desktop_observe 查看可用控件。");
}

function controlRef(c: Record<string, unknown>): string {
  const n = Number(c.n);
  return Number.isInteger(n) && n > 0 ? String(n) : String(c.id);
}

function compactControlTable(data: Record<string, unknown>, maxControls: number, filter?: string): string {
  const win = (data.window || {}) as Record<string, unknown>;
  const controls = Array.isArray(data.controls) ? data.controls as Array<Record<string, unknown>> : [];
  const needle = (filter || "").trim().toLowerCase();
  const numbered = controls.some((c) => Number(c.n) > 0);
  const lines: string[] = [];
  for (const c of controls) {
    if (needle && !String(c.name || "").toLowerCase().includes(needle)) continue;
    const name = String(c.name || "").replace(/[|\r\n]/g, " ").slice(0, 44);
    const cx = Math.round(Number(c.centerX) || 0), cy = Math.round(Number(c.centerY) || 0);
    // 第 5 列（可选，只在有信息时出现，省 token）：
    // v=编辑框当前内容；on/off=勾选；sel=已选中；exp=已展开；dis=禁用；ro=只读；foc=键盘焦点；out=屏外（编号仍可 invoke，助手会自动滚入）
    // 标记顺序与 UiaControls.cs 的 stateSummary 一致，增量行与全量表同词表。
    const flags: string[] = [];
    if (c.state === true) flags.push("on");
    else if (c.state === false) flags.push("off");
    if (c.selected === true) flags.push("sel");
    if (c.expanded === true) flags.push("exp");
    if (c.disabled === true) flags.push("dis");
    if (c.readonly === true) flags.push("ro");
    if (c.focus === true) flags.push("foc");
    if (c.offscreen === true) flags.push("out");
    // 只读编辑框（资源管理器单元格的日期/类型/大小、记事本状态栏）内容不影响选控件，不输出 v 省 token
    const val = typeof c.value === "string" && c.readonly !== true ? c.value.replace(/[|\r\n]/g, " ").trim().slice(0, 40) : "";
    const tail: string[] = [];
    if (val) tail.push(`v=${val}`);
    if (flags.length) tail.push(...flags);
    lines.push(`${controlRef(c)}|${String(c.role)}|${name}|${cx},${cy}${tail.length ? `|${tail.join(",")}` : ""}`);
    if (lines.length >= maxControls) break;
  }
  const refCol = numbered ? "编号" : "id";
  const header = `hwnd=${String(win.hwnd || "")} proc=${String(win.processName || "")} title=${String(win.title || "").replace(/[\r\n]/g, " ").slice(0, 36)} epoch=${String(data.epoch || "")} truncated=${String(Boolean(data.truncated))} (格式 ${refCol}|role|name|centerXY物理像素[|v=编辑值 on/off勾选 sel选中 exp展开 dis禁用 ro只读 foc焦点 out屏外]；targetId 填首列${numbered ? "编号" : "id"}；优先 invoke 原生触发，勿为确认按钮反复截图；滚动用 desktop_act scroll：delta>0 向上/前、delta<0 向下/后，一屏≈±720，勿点滚动条)`;
  let body = lines.length ? lines.join("\n") : "(未匹配到可交互控件，可换关键词 filter 或指定其它窗口)";
  const out = `${header}\n${body}`;
  return out.length > 2320 ? `${out.slice(0, 2300)}\n…(已按预算截断，请用 filter 缩小范围)` : out;
}

const OBSERVE_PARAMS = {
  type: "object",
  additionalProperties: false,
  properties: {
    mode: { type: "string", enum: ["controls", "screenshot", "both"], description: "默认 controls（纯文本控件表，最省 token）；screenshot 会在图上标控件编号" },
    maxControls: { type: "integer", minimum: 1, maximum: 128, description: "最多返回控件数，默认 64" },
    hwnd: { type: "integer", minimum: 1, description: "已知目标窗口句柄时可直接观察该窗口" },
    filter: { type: "string", maxLength: 60, description: "可选控件名称过滤子串" },
    exactName: { type: "string", minLength: 1, maxLength: 96, description: "已知完整控件名称时走 Windows 原生定向查找。返回同名控件的编号，用于后续原生操作或确认是否出现。" },
    sinceSnapshot: { type: "boolean", description: "默认 true：同窗口重复观察只回变化增量，省 token" },
  },
} as const;

/** 把 helper 返回的全量或增量快照压缩为发给模型的短文本（增量只回变化，无变化回极短 UNCHANGED）。 */
function formatObserveText(data: Record<string, unknown>, maxControls: number, filter?: string): string {
  const win = (data.window || {}) as Record<string, unknown>;
  const hwnd = String(win.hwnd || "");
  const epoch = String(data.epoch || "");
  const delta = data.delta as Record<string, unknown> | undefined;
  let base: string;
  if (delta && delta.fullSnapshot === false) {
    const lines = Array.isArray(delta.lines) ? (delta.lines as string[]) : [];
    if (delta.unchanged === true && delta.winChanged !== true && lines.length === 0) {
      return `UNCHANGED hwnd=${hwnd} epoch=${epoch}`;
    }
    const head = `hwnd=${hwnd} proc=${String(win.processName || "")} title=${String(win.title || "").replace(/[\r\n]/g, " ").slice(0, 30)} epoch=${epoch} 增量(+新 ~改 -删，未列出的沿用上次表；歧义传 sinceSnapshot=false 看全量)`;
    base = [head, ...lines].join("\n");
  } else {
    base = compactControlTable(data, maxControls, filter);
    if (data.fullSnapshot === true) base += "\nfullSnapshot: true（全量基线刷新）";
  }
  const extras: string[] = [];
  if (typeof data.tableSummary === "string" && data.tableSummary.trim()) extras.push(data.tableSummary);
  if (typeof data.docText === "string" && data.docText.trim()) extras.push("正文摘要: " + data.docText);
  for (const ex of extras) {
    if (base.length + ex.length + 1 <= 2250) base += "\n" + ex;
  }
  const controlsArr = Array.isArray(data.controls) ? data.controls : [];
  if (controlsArr.length === 0 && !(delta && Array.isArray(delta.lines) && (delta.lines as string[]).length > 0)) {
    base += "\nhint: 控件树稀疏，可在需要时显式用 mode='screenshot'";
  }
  return base.length > 2320 ? base.slice(0, 2310) + "\n…(已截断)" : base;
}

const ACT_PARAMS = {
  type: "object",
  additionalProperties: false,
  required: ["requestKey"],
  properties: {
    action: { type: "string", enum: ["focus", "invoke", "click", "scroll", "type", "press", "wait", "stop", "open_app", "navigate_folder", "maximize", "restore"] },
    requestKey: { type: "string", minLength: 6, maxLength: 80 },
    targetId: { type: "string", description: "observe 表首列的控件编号（或旧 id）；click/invoke/type 通用" },
    x: { type: "number", description: "click 坐标；给了 targetId 可省" }, y: { type: "number" },
    button: { type: "string", enum: ["left", "right"] },
    delta: { type: "number" },
    text: { type: "string", maxLength: 4000 },
    keys: { type: "array", items: { type: "string" }, maxItems: 4 },
    ms: { type: "integer", minimum: 50, maximum: 3000 },
    appName: { type: "string", maxLength: 60 },
    expectedWindow: { type: "integer" },
    folderPath: { type: "string", maxLength: 1024, description: "navigate_folder 使用的绝对本地文件夹路径，同时指定现有资源管理器 expectedWindow" },
    expectVisible: { type: "string", minLength: 1, maxLength: 96, description: "invoke 后需在同一窗口确认可见的控件完整名称" },
    riskLevel: { type: "string", enum: ["normal", "send", "delete", "payment"] },
    steps: { type: "array", maxItems: 4, description: "宏2-4步,每项{action,targetId,text,keys,ms}", items: { type: "object" } },
  },
} as const;

export function buildDesktopToolDescriptors(context: DesktopToolContext = {}): MaxmaToolDescriptor[] {
  const seenKeys = new Map<string, { hash: string; at: number }>();

  const desktopObserve: MaxmaToolDescriptor = {
    name: "desktop_observe",
    label: "观察桌面控件",
    description: "用 Windows UIA 读取可交互控件（编号/角色/名称/坐标）。已知完整控件名时优先用 exactName 定向查找。默认纯文本；控件表看不出才用 mode=screenshot（图上标编号）。",
    parameters: OBSERVE_PARAMS as unknown as Record<string, unknown>,
    approval: "read",
    resultBudget: { maxChars: 2400 },
    async execute(_toolCallId, params, signal) {
      const cfg = await readConfig();
      if (!cfg) return fail("desktop_required", "desktop_required：未检测到桌面助手配置（需在 Maxma 桌面端开启桌面控制）", "unavailable", "桌面控制仅在桌面端开启时可用。");
      const mode = params.mode === "screenshot" || params.mode === "both" ? params.mode : "controls";
      const exactName = typeof params.exactName === "string" ? params.exactName : undefined;
      if (exactName !== undefined && (mode !== "controls" || params.filter || !exactName.trim() || exactName.length > 96)) {
        return fail("invalid_args", "exactName 需为 1–96 个字符的完整名称，仅可用于纯控件观察，不能同时指定 filter。", "invalid_input", "用 exactName 定向查找，或单独使用 filter 过滤控件表。");
      }
      const maxControls = Math.min(128, Math.max(1, Math.floor(Number(params.maxControls) || 64)));
      const wantText = mode !== "screenshot";
      const wantShot = mode !== "controls";
      const rid = `do-${sha(`${context.sessionId || "anon"}|observe|${Date.now()}`).slice(0, 32)}`;
      try {
        let text = "";
        let winInfo: Record<string, unknown> = {};
        let prefetchHit: { fromPrefetch: true; prefetchAgeMs: number } | null = null;
        const useDelta = params.sinceSnapshot !== false && !params.filter;
        // 想读文本要快照；只截图也要快照：① 桌面控制层据此登记「编号→控件」（下一步 act 用编号时才过得了缓存校验）
        // ② 截图标注复用这次刚采的控件行（编号与文本表同源），不用再重复采一遍 UIA 树。
        const r = await callServer(cfg, "snapshot", { maxControls: params.filter ? 128 : maxControls, sinceSnapshot: useDelta, ...(exactName !== undefined ? { exactName } : {}), ...(typeof params.hwnd === "number" && params.hwnd > 0 ? { hwnd: params.hwnd } : {}) }, rid, 12_000, signal);
        if (!r.ok || !r.data) return describeServerFailure(r, "snapshot");
        winInfo = (r.data.window || {}) as Record<string, unknown>;
        if (r.data.fromPrefetch === true) prefetchHit = { fromPrefetch: true, prefetchAgeMs: Number(r.data.prefetchAgeMs || 0) };
        if (wantText) text = formatObserveText(r.data, maxControls, typeof params.filter === "string" ? params.filter : undefined);
        const blocks: MaxmaToolContent[] = [];
        if (wantShot) {
          const shotHwnd = Number(winInfo.hwnd || 0);
          const sr = await callServer(cfg, "screenshot", { target: "screen", annotate: true, ...(shotHwnd > 0 ? { hwnd: shotHwnd } : {}) }, `${rid}-s`, 15_000, signal);
          if (!sr.ok || !sr.data) return describeServerFailure(sr, "screenshot");
          const d = sr.data;
          const marked = Number(d.marked || 0);
          blocks.push({ type: "image", data: String(d.data || ""), mimeType: "image/jpeg" });
          if (!text) {
            text = marked > 0
              ? `截图完成（物理像素 ${d.width}x${d.height}，起点 ${d.originX},${d.originY}）：图上琥珀色数字 = 控件编号（已标 ${marked} 个，与文本表同号），直接 desktop_act 用 invoke 或 click（targetId=编号）。`
              : `截图完成（物理像素 ${d.width}x${d.height}，起点 ${d.originX},${d.originY}）。仅视觉场景使用；有控件时优先 desktop_act 的 invoke。`;
          }
        }
        blocks.unshift({ type: "text", text });
        return { content: blocks, details: { ok: true, windowHwnd: Number(winInfo.hwnd || 0), mode, ...(prefetchHit ?? {}) } };
      } catch (err) {
        if (signal?.aborted) return fail("emergency_stopped", "观察已被会话中止", "invalid_input", "会话已停止。");
        return fail("outcome_unknown", `观察请求未返回确定结果：${(err as Error)?.message || err}`, "retryable", "先用只读 desktop_observe 重试一次观察（只读无副作用），不要直接盲写。");
      }
    },
  };

  const desktopAct: MaxmaToolDescriptor = {
    name: "desktop_act",
    label: "原生操作桌面",
    description: "原生桌面动作或 steps 宏。已知本地路径时用 navigate_folder 导航现有资源管理器窗口。控件优先用 invoke/原生设值，targetId 填控件编号。requestKey 幂等。",
    parameters: ACT_PARAMS as unknown as Record<string, unknown>,
    approval: "write",
    resultBudget: { maxChars: 1600 },
    async execute(_toolCallId, params, signal) {
      const isMacro = Array.isArray(params.steps) && params.steps.length > 0;
      const action = isMacro ? 'macro' : String(params.action || "");
      const allowed = new Set(["focus", "invoke", "click", "scroll", "type", "press", "wait", "stop", "open_app", "navigate_folder", "maximize", "restore"]);
      if (!isMacro && !allowed.has(action)) return fail("invalid_action", `非法 action: ${action}`, "invalid_input", "action 只能是白名单内动作，或改用 steps 宏。");
      const requestKey = typeof params.requestKey === "string" ? params.requestKey.trim() : "";
      if (requestKey.length < 6 || requestKey.length > 80) return fail("invalid_args", "requestKey 长度需 6–80 字符", "invalid_input", "为本次意图提供稳定唯一的 requestKey。");
      const mode = context.getPermissionMode?.() || "ask";
      if (mode === "read-only" && !["wait", "stop"].includes(action)) {
        return fail("approval_denied", "只读权限模式下禁止桌面写操作", "needs_confirmation", "请用户在会话设置切换权限模式后再执行桌面操作。");
      }

      const paramsHash = sha(JSON.stringify(params));
      const nowMs = Date.now();
      for (const [k, v] of seenKeys) if (nowMs - v.at > 60_000) seenKeys.delete(k);
      const prev = seenKeys.get(requestKey);
      if (prev && prev.hash !== paramsHash) {
        return fail("invalid_input", `requestKey "${requestKey}" 已被不同参数的动作使用，拒绝执行以防误去重`, "invalid_input", "新意图请换一个新的 requestKey。");
      }
      seenKeys.set(requestKey, { hash: paramsHash, at: prev ? prev.at : nowMs });
      if (seenKeys.size > 500) seenKeys.delete(seenKeys.keys().next().value as string);

      if (action === "invoke" && (typeof params.targetId !== "string" || !params.targetId)) {
        return fail("invalid_args", "invoke 必须提供 targetId（来自 desktop_observe）", "invalid_input", "先调用 desktop_observe 获取控件 id。");
      }

      const cfg = await readConfig();
      if (!cfg) return fail("desktop_required", "desktop_required：未检测到桌面助手配置", "unavailable", "桌面控制仅在桌面端开启时可用。");

      const args: Record<string, unknown> = { permissionMode: mode };
      if (isMacro) args.steps = params.steps;
      for (const k of ["targetId", "x", "y", "button", "delta", "text", "keys", "ms", "appName", "expectedWindow", "hwnd", "riskLevel", "targetLabel", "folderPath", "expectVisible"] as const) {
        if (params[k] !== undefined) args[k] = params[k];
      }
      const reqId = `da-${sha(`${context.sessionId || "anon"}|${requestKey}`).slice(0, 32)}`;

      try {
        const r = await callServer(cfg, action, args, reqId, isMacro ? 40_000 : action === "type" ? 25_000 : 18_000, signal);
        if (!r.ok) return isMacro ? { content: [{ type: "text" as const, text: JSON.stringify({ ok: false, code: r.code || "macro_failed", error: r.error || "宏未完整执行" }) }], details: { ok: false, action: "macro", requestId: reqId, code: r.code || "macro_failed" } } : describeServerFailure(r, action);
        const d = r.data || {};
        const verify = d.verify as { changed?: boolean; by?: string; ms?: number } | undefined;
        const summary = isMacro ? JSON.stringify({ ok: true, macroDone: d.macroDone, completedSteps: d.completedSteps, results: d.results }) : JSON.stringify({ ok: true, action, ...summarizeData(d), ...(verify ? { changed: verify.changed, changedBy: verify.by || undefined } : {}) });
        // 原生动作后校验（本地 UIA 观测，零额外模型调用）：把「有没有变化」作为事实交给模型决定下一步
        let tail = '提示：普通按钮结果已返回，无需截图确认；继续下一步前若目标区域可能变化再 desktop_observe。';
        if (!isMacro && verify && verify.changed === true) tail = `已确认生效：${verify.ms ?? 0}ms 内检测到 ${verify.by || '界面'} 变化。继续下一步前若目标区域可能变化再 desktop_observe。`;
        else if (!isMacro && verify && verify.changed === false) tail = `未检测到变化（${verify.ms ?? 0}ms 内前台窗口/焦点/控件结构均未变）：若预期此动作会开关窗口或切换页面，先 desktop_observe 确认现状，不要原样重复同一动作；若只是勾选/输入类静默生效则忽略本提示继续。`;
        if (action === "navigate_folder") tail = "资源管理器已收到导航请求。需要确认当前位置时，请先观察再决定下一步。";
        const postcondition = d.postcondition as { visible: boolean; name: string; ms: number } | undefined;
        if (postcondition) tail = postcondition.visible
          ? `已在目标窗口确认控件「${postcondition.name}」可见。`
          : `尚未确认控件「${postcondition.name}」可见，请先重新观察，避免重复执行。`;
        return {
          content: [{ type: 'text', text: summary.slice(0, 1380) + '\n' + tail }],
          details: { ok: true, action, requestId: reqId },
        };
      } catch (err) {
        if (signal?.aborted) {
          void callServer(cfg, "stop", {}, `${reqId}-stop`, 1500).catch(() => {});
          return fail("outcome_unknown", `emergency_stopped：动作 ${action} 已发出但会话中止，结果未知`, "retryable", "禁止盲重试：先 desktop_observe 查看屏幕真实状态，并通知用户已执行急停。");
        }
        return fail("outcome_unknown", `动作 ${action} 网络/超时结果未知（${(err as Error)?.message || err}，request_id=${reqId}）`, "retryable", "禁止自动重试：先调 desktop_observe 确认动作是否已生效。");
      }
    },
  };

  return [desktopObserve, desktopAct];
}

function summarizeData(d: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of ["invoked", "pattern", "method", "typed", "pressed", "clicked", "x", "y", "scrolled", "delta", "opened", "stopped", "waited", "hwnd", "title", "processName", "navigationRequested", "postcondition"]) {
    if (d[k] !== undefined) out[k] = typeof d[k] === "string" ? d[k].slice(0, 60) : d[k];
  }
  const w = d.window as Record<string, unknown> | undefined;
  if (w && typeof w === "object") { out.windowHwnd = w.hwnd; if (w.title) out.windowTitle = String(w.title).slice(0, 40); if (w.bounds) out.windowBounds = w.bounds; }
  if (d.bounds) out.bounds = d.bounds;
  return out;
}
