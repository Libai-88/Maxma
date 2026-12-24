/**
 * tools/browser.ts — 桌面内置浏览器的 Agent 工具（P3）。
 *
 * 工具运行在 sidecar，通过桌面主进程写在 <data>/api/data/browser-agent.json
 * 的 loopback 端口 + 随机 secret 调用浏览器。没有桌面端时返回 desktop_required。
 * 超时返回 outcome_unknown，明确禁止自动重试（动作可能已经生效）。
 */

import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";

import type { MaxmaToolDescriptor, MaxmaToolResult } from "./descriptor";
import { maxmaDataRoot } from "../kernel/project-paths";
import { PathPolicy } from "../kernel/path-policy";
import { addMaterial } from "../store/agent-store";
import { materialReceipt } from "./tool-receipt";
import { startSessionMaterialJob } from "./session-material-jobs";

export interface BrowserToolContext {
  sessionId?: string;
  cwd?: string;
  pathPolicy?: PathPolicy;
}

/** 把浏览器截图 base64 PNG 落到工作区，供演示/画布作为参考图或配图引用。 */
export function saveScreenshotData(data: string, savePath: string, context?: BrowserToolContext): string {
  const base = context?.cwd || process.cwd();
  const checker = context?.pathPolicy ?? new PathPolicy({ cwd: base, roots: [base] });
  const decision = checker.check(savePath, "write");
  if (!decision.allowed) {
    throw new Error(`截图保存路径被拒绝（${decision.code ?? "PATH_OUTSIDE_ROOT"}）：${decision.reason ?? "路径不在授权工作区内"}`);
  }
  const target = decision.resolved ?? (path.isAbsolute(savePath) ? path.resolve(savePath) : path.resolve(base, savePath));
  const raw = data.includes(",") ? data.slice(data.indexOf(",") + 1) : data;
  fsSync.mkdirSync(path.dirname(target), { recursive: true });
  fsSync.writeFileSync(target, Buffer.from(raw, "base64"));
  return target;
}

interface BrowserAgentConfig {
  port: number;
  secret: string;
  pid?: number;
}

function configPath(): string {
  return path.join(maxmaDataRoot(), "api", "data", "browser-agent.json");
}

async function readConfig(): Promise<BrowserAgentConfig | null> {
  try {
    const raw = await fs.readFile(configPath(), "utf8");
    const value = JSON.parse(raw) as Partial<BrowserAgentConfig>;
    if (typeof value.port !== "number" || !Number.isInteger(value.port) || value.port <= 0 || value.port > 65535) return null;
    if (typeof value.secret !== "string" || value.secret.length < 16) return null;
    return { port: value.port, secret: value.secret, pid: value.pid };
  } catch {
    return null;
  }
}

/**
 * 桌面端是否在跑。
 *
 * 内置浏览器由 Electron 主进程提供：它把 loopback 端口 + 随机 secret 写进
 * `browser-agent.json`。没有这个文件（Web 端、纯后端环境）就**不要注册这三个
 * 工具**——它们的描述加起来约 5KB，注册了却只会返回 `desktop_required`，
 * 等于每回合白烧一段上下文。
 *
 * pid 也一并核一下：桌面端崩溃/被关掉时文件会残留，光看文件存在会误判。
 */
export function isBrowserAgentAvailable(): boolean {
  try {
    const raw = fsSync.readFileSync(configPath(), "utf8");
    const value = JSON.parse(raw) as { port?: unknown; secret?: unknown; pid?: unknown };
    if (typeof value.port !== "number" || !Number.isInteger(value.port) || value.port <= 0 || value.port > 65535) return false;
    if (typeof value.secret !== "string" || value.secret.length < 16) return false;
    if (typeof value.pid === "number" && Number.isInteger(value.pid) && value.pid > 0) {
      try {
        process.kill(value.pid, 0);
      } catch {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function text(value: string): MaxmaToolResult {
  return { content: [{ type: "text", text: value }] };
}

async function callBrowser(
  action: string,
  args: Record<string, unknown>,
  options?: { saveScreenshotTo?: string; saveMaterial?: boolean; context?: BrowserToolContext; signal?: AbortSignal },
): Promise<MaxmaToolResult> {
  const config = await readConfig();
  if (!config) {
    return text("desktop_required：内置浏览器只在 Maxma 桌面端可用；当前没有发现 browser-agent 配置。");
  }
  let response: Response;
  const requestId = randomUUID();
  const timeout = AbortSignal.timeout(15_000);
  const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  if (options?.signal?.aborted) return text("会话已删除，截图未写入材料库");
  try {
    response = await fetch(`http://127.0.0.1:${config.port}/execute`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-maxma-browser-secret": config.secret,
      },
      body: JSON.stringify({ action, args, request_id: requestId }),
      signal,
    });
  } catch (error) {
    if (options?.signal?.aborted) return text("会话已删除，截图未写入材料库");
    const message = error instanceof Error ? error.message : String(error);
    return text(`outcome_unknown：动作 ${action} 已发出，但未收到浏览器结果（${message}；request_id=${requestId}）。不要自动重试；请先用 browser_read snapshot 确认当前状态。`);
  }
  const payload = await response.json().catch(() => null) as { ok?: boolean; error?: string; result?: Record<string, unknown> } | null;
  if (options?.signal?.aborted) return text("会话已删除，截图未写入材料库");
  if (!response.ok || !payload) {
    return text(`浏览器控制失败：HTTP ${response.status}${payload?.error ? ` — ${payload.error}` : ""}`);
  }
  if (!payload.ok) return text(`浏览器控制失败：${payload.error ?? "unknown"}`);

  const result = payload.result ?? {};
  if (action === "screenshot" && typeof result.data === "string") {
    let savedPath: string | undefined;
    if (options?.saveScreenshotTo) {
      try {
        savedPath = saveScreenshotData(result.data, options.saveScreenshotTo, options.context);
      } catch (error) {
        return text(`浏览器截图已生成但保存失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const summary: Record<string, unknown> = {
      ok: true,
      url: result.url ?? "",
      ...(result.title ? { title: result.title } : {}),
      ...(savedPath ? { path: savedPath } : {}),
    };
    if (options?.saveMaterial) {
      const sessionId = options.context?.sessionId;
      if (!sessionId) return text("截图入库需要当前会话");
      try {
        const data = result.data.replace(/^data:image\/png;base64,/i, "");
        if (data.length > Math.ceil(5 * 1024 * 1024 / 3) * 4 || Buffer.byteLength(data, "base64") > 5 * 1024 * 1024) throw new Error("截图超过 5MB");
        const source = typeof result.url === "string" ? result.url : "";
        const material = addMaterial({ sessionId, kind: "image", title: typeof result.title === "string" ? result.title : "网页截图",
          source, summary: "网页截图", content: `data:image/png;base64,${data}` });
        return { ...text(JSON.stringify({ ...summary, materialId: material.id })), details: materialReceipt([material]) };
      } catch (error) { return text(`截图入库失败：${error instanceof Error ? error.message : String(error)}`); }
    }
    return {
      content: [
        { type: "text", text: JSON.stringify(summary) },
        { type: "image", data: result.data, mimeType: typeof result.mime === "string" ? result.mime : "image/png" },
      ],
      details: { action, url: result.url, title: result.title, ...(savedPath ? { path: savedPath } : {}) },
    };
  }
  const serialized = JSON.stringify(result);
  return text(serialized.length > 20_000 ? `${serialized.slice(0, 20_000)}\n…（已截断）` : serialized);
}

export function browserNavigateTool(): MaxmaToolDescriptor {
  return {
    name: "browser_navigate",
    label: "浏览器打开页面",
    description:
      "在 Maxma 桌面端内置浏览器里打开一个 http/https 页面。默认在当前页签导航；传 newTab 会新建后台页签，返回 tabId，后续 browser_read/browser_act 用它定向操作该页签，避免抢走用户当前页面。这是写动作（会改变页面），审批模式可能要求用户确认。没有桌面端时返回 desktop_required。",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "要打开的 http/https 地址；裸域名或 localhost 也接受，由 UI 归一化。" },
        tabId: { type: "string", description: "要导航的已有页签 id；不传则用当前页签。" },
        newTab: { type: "boolean", description: "新建一个后台页签再导航，不切换用户当前页签。" },
      },
      required: ["url"],
    },
    approval: "write",
    async execute(_id, params) {
      return callBrowser("open", { url: params.url, tab_id: params.tabId, new_tab: params.newTab === true });
    },
  };
}

export function browserReadTool(context?: BrowserToolContext): MaxmaToolDescriptor {
  return {
    name: "browser_read",
    label: "浏览器读页面",
    description:
      "读取或观察 Maxma 内置浏览器：snapshot 返回正文和带 ref 的可操作元素；extract 按 CSS selector 取文本；screenshot 返回 PNG（可传 savePath 存到工作区，供演示/画布引用）；scroll/back/forward；console/network/performance/dialogs/tabs/downloads。只读工具，不提交表单。可用 tabId 定向后台页签。",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["snapshot", "extract", "screenshot", "scroll", "back", "forward", "console", "network", "performance", "dialogs", "tabs", "downloads"], description: "观察动作" },
        tabId: { type: "string", description: "目标页签 id；不传则用当前页签。tabs/downloads 不需要。" },
        selector: { type: "string", description: "extract 使用的 CSS selector" },
        limit: { type: "number", description: "extract 最多返回多少个元素（1-50，默认 20）" },
        dx: { type: "number", description: "scroll 横向位移" },
        dy: { type: "number", description: "scroll 纵向位移" },
        clear: { type: "boolean", description: "console/network/dialogs 读取后是否清空对应缓冲或历史记录" },
        savePath: { type: "string", description: "截图写入工作区路径" },
        saveMaterial: { type: "boolean", description: "截图入当前材料库，仅返回 materialId" },
      },
      required: ["action"],
    },
    approval: "read",
    async execute(_id, params) {
      const action = typeof params.action === "string" ? params.action : "";
      const saveMaterial = action === "screenshot" && params.saveMaterial === true;
      if (saveMaterial && !context?.sessionId) return text("截图入库需要当前会话");
      const job = saveMaterial && context?.sessionId ? startSessionMaterialJob(context.sessionId) : undefined;
      try {
        return await callBrowser(action, {
          tab_id: params.tabId,
          selector: params.selector,
          limit: params.limit,
          dx: params.dx,
          dy: params.dy,
          clear: params.clear,
        }, action === "screenshot" ? {
          saveScreenshotTo: typeof params.savePath === "string" ? params.savePath.trim() : undefined,
          saveMaterial,
          context,
          signal: job?.signal,
        } : undefined);
      } finally {
        job?.release();
      }
    },
  };
}

export function browserActTool(): MaxmaToolDescriptor {
  return {
    name: "browser_act",
    label: "浏览器原生操作",
    description:
      "原生输入与页面等待：click（真实鼠标，可用 ref/selector/坐标）、fill/type、press、hover、select、check/uncheck、drag、upload、scrollIntoView、evaluate（任意页面 JS）、closeTab。wait 支持 selector/text/ms，并通过 state 等待 attached（默认）、visible 或 hidden；waitForNetworkIdle 等待网络请求空闲（默认连续 500ms 无在途请求）；handleDialog 处理页面 alert/confirm/prompt 对话框（accept=true/false，prompt 可带 promptText），不处理时页面会暂时阻塞。多步流程一律用 action=\"batch\"：把 {action,ref,...} 列表放进 batch，一次调用跑完 ≤25 步，比逐步调用省掉几十个回合与上下文；batch 只回每步摘要，要看页面就再加一步 evaluate。",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["click", "fill", "type", "press", "hover", "select", "check", "uncheck", "drag", "upload", "scrollIntoView", "wait", "waitForNetworkIdle", "handleDialog", "evaluate", "closeTab", "batch"],
          description: "原生操作类型",
        },
        tabId: { type: "string", description: "目标页签 id；不传则用当前页签。" },
        ref: { type: "string", description: "snapshot 返回的 ref，例如 e3；页面变化后失效" },
        selector: { type: "string", description: "CSS selector；没有 ref 时可用" },
        text: { type: "string", description: "fill/type 要输入的文本（最长 5000 字符）；wait 时可作为正文等待文本" },
        key: { type: "string", description: "press 的按键，例如 Enter、Tab、Control+A、ArrowDown" },
        value: { type: "string", description: "select 的目标 option value" },
        expression: { type: "string", description: "evaluate 的页面脚本，最长 4000 字符" },
        timeoutMs: { type: "number", description: "wait/waitForNetworkIdle 超时，1-15000 毫秒，默认 5000" },
        ms: { type: "number", description: "wait 固定等待毫秒数" },
        state: { type: "string", enum: ["attached", "visible", "hidden"], description: "wait 的 selector 状态，默认 attached；visible/hidden 需要 selector" },
        idleMs: { type: "number", description: "waitForNetworkIdle 判定空闲的连续无请求时间，100-5000 毫秒，默认 500" },
        accept: { type: "boolean", description: "handleDialog：true 接受对话框，false 取消/关闭" },
        promptText: { type: "string", description: "handleDialog 处理 prompt 对话框时输入的文本" },
        clickCount: { type: "number", description: "click 次数 1-3，默认 1" },
        x: { type: "number", description: "click/drag 起点的视口坐标（CSS px）；与 y 一起用，可替代 ref" },
        y: { type: "number", description: "click/drag 起点的视口坐标（CSS px）" },
        toRef: { type: "string", description: "drag 终点的 ref" },
        toSelector: { type: "string", description: "drag 终点的 CSS selector" },
        toX: { type: "number", description: "drag 终点的视口 X 坐标" },
        toY: { type: "number", description: "drag 终点的视口 Y 坐标" },
        steps: { type: "number", description: "drag 中间移动步数 4-60，默认 20" },
        files: {
          type: "array",
          items: { type: "string" },
          description: "upload 的本机绝对路径，最多 10 个；必须是已存在的普通文件",
        },
        batch: {
          type: "array",
          maxItems: 25,
          description:
            "batch 模式的动作列表：每项 {action, ref?, selector?, text?, key?, value?, ...}，字段同本工具。一次调用最多 25 步，按顺序执行。",
          items: {
            type: "object",
            properties: {
              action: { type: "string" },
              ref: { type: "string" },
              selector: { type: "string" },
              text: { type: "string" },
              key: { type: "string" },
              value: { type: "string" },
              expression: { type: "string" },
              timeoutMs: { type: "number" },
              ms: { type: "number" },
              state: { type: "string", enum: ["attached", "visible", "hidden"] },
              idleMs: { type: "number" },
              accept: { type: "boolean" },
              promptText: { type: "string" },
              clickCount: { type: "number" },
              x: { type: "number" },
              y: { type: "number" },
              toRef: { type: "string" },
              toSelector: { type: "string" },
              toX: { type: "number" },
              toY: { type: "number" },
              files: { type: "array", items: { type: "string" } },
            },
          },
        },
        stopOnError: { type: "boolean", description: "batch 遇到失败是否停下，默认 true" },
      },
      required: ["action"],
    },
    approval: "write",
    async execute(_id, params) {
      const action = typeof params.action === "string" ? params.action : "";
      if (action === "closeTab") {
        return callBrowser("close_tab", { tab_id: params.tabId });
      }
      return callBrowser("act", {
        tab_id: params.tabId,
        action,
        batch: params.batch,
        stopOnError: params.stopOnError,
        ref: params.ref,
        selector: params.selector,
        text: params.text,
        key: params.key,
        value: params.value,
        expression: params.expression,
        timeoutMs: params.timeoutMs,
        ms: params.ms,
        state: params.state,
        idleMs: params.idleMs,
        accept: params.accept,
        promptText: params.promptText,
        clickCount: params.clickCount,
        x: params.x,
        y: params.y,
        toRef: params.toRef,
        toSelector: params.toSelector,
        toX: params.toX,
        toY: params.toY,
        steps: params.steps,
        files: params.files,
      });
    },
  };
}
