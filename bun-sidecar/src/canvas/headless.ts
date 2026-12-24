/**
 * 画布的无面板基础执行器：文字、形状、画板与元素元数据可在 Bun 中完成。
 * 图片渲染/资源落库仍明确要求面板在线；文档事实源负责跨窗口和重启恢复。
 */
import crypto from "node:crypto";

import { docStoreEnabled, loadDocument, saveDocument } from "../store/doc-store";
import { applyRunbookOperation, createRunbookState, normalizeRunbookState, RUNBOOK_OPERATIONS, type RunbookState } from "../../../web/src/lib/runbook";

const MAX_ELEMENTS = 200;
const MAX_TEXT = 20_000;
const SHAPES = new Set(["rect", "ellipse", "line"]);

type Project = {
  version: 1;
  name: string;
  artboard: { width: number; height: number; background: string; [key: string]: unknown };
  elements: Array<Record<string, unknown>>;
  updatedAt: number;
  runbook?: RunbookState;
};

export interface CanvasHeadlessContext {
  sessionId: string;
  sendEvent: (sessionId: string, event: { type: string; payload: Record<string, unknown> }) => void;
}

function id(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function numberOf(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? value : Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
}

function stringOf(value: unknown, fallback: string, max: number): string {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : fallback;
}

function defaultProject(): Project {
  return {
    version: 1,
    name: "未命名设计",
    artboard: { width: 1080, height: 1080, background: "#FFFFFF" },
    elements: [],
    updatedAt: Date.now(),
    runbook: createRunbookState(),
  };
}

function normalizeProject(value: unknown): Project {
  const raw = record(value);
  const board = record(raw.artboard);
  const elements = Array.isArray(raw.elements)
    ? raw.elements.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item)).slice(0, MAX_ELEMENTS)
    : [];
  const project = defaultProject();
  return {
    ...project,
    name: stringOf(raw.name, project.name, 80),
    artboard: {
      width: numberOf(board.width, 1080, 64, 4096),
      height: numberOf(board.height, 1080, 64, 4096),
      background: stringOf(board.background, "#FFFFFF", 40),
      ...(board.gradient !== undefined ? { gradient: board.gradient } : {}),
    },
    elements,
    updatedAt: numberOf(raw.updatedAt, Date.now(), 0, Number.MAX_SAFE_INTEGER),
    runbook: normalizeRunbookState({ version: 1, ...record(raw.runbook) }) ?? project.runbook,
  };
}

function loadProject(sessionId: string): { project: Project; revision: number } {
  const document = docStoreEnabled() ? loadDocument(sessionId, "canvas") : null;
  if (!document) return { project: defaultProject(), revision: -1 };
  return { project: normalizeProject(document.payload), revision: document.revision };
}

function elementBase(operation: Record<string, unknown>, project: Project, type: string, name: string) {
  const width = numberOf(operation.width, type === "text" ? Math.min(720, project.artboard.width) : 320, 8, project.artboard.width);
  const height = numberOf(operation.height, type === "line" ? 4 : type === "text" ? Math.min(220, project.artboard.height) : 220, 1, project.artboard.height);
  return {
    id: id("el"),
    type,
    name: stringOf(operation.name, name, 80),
    x: numberOf(operation.x, Math.round(project.artboard.width * 0.07), 0, Math.max(0, project.artboard.width - width)),
    y: numberOf(operation.y, Math.round(project.artboard.height * 0.09), 0, Math.max(0, project.artboard.height - height)),
    width,
    height,
    rotation: numberOf(operation.rotation, 0, -360, 360),
    opacity: typeof operation.opacity === "number" ? Math.min(1, Math.max(0, operation.opacity)) : 1,
    locked: false,
    hidden: false,
  };
}

function applyOperation(project: Project, operation: Record<string, unknown>, selectedIds: string[], added: string[], changed: string[], removed: string[]): void {
  const op = String(operation.op ?? "");
  if (op === "rename") {
    project.name = stringOf(operation.name, project.name, 80);
    changed.push("project");
    return;
  }
  if (op === "preset") {
    const presets: Record<string, [number, number]> = {
      "social-square": [1080, 1080], "social-story": [1080, 1350], "wide-cover": [1920, 1080],
      "a4-poster": [1240, 1754], "mobile-ui": [390, 844], "web-hero": [1440, 1024],
    };
    const size = presets[String(operation.preset ?? "")];
    if (!size) throw new Error(`未知画板预设 ${String(operation.preset ?? "")}`);
    project.artboard.width = size[0];
    project.artboard.height = size[1];
    changed.push("artboard");
    return;
  }
  if (op === "artboard") {
    project.artboard.width = numberOf(operation.width, project.artboard.width, 64, 4096);
    project.artboard.height = numberOf(operation.height, project.artboard.height, 64, 4096);
    project.artboard.background = stringOf(operation.background, project.artboard.background, 40);
    if (operation.gradient !== undefined) {
      if (operation.gradient === null) delete project.artboard.gradient;
      else project.artboard.gradient = operation.gradient;
    }
    changed.push("artboard");
    return;
  }
  if (op === "add_text") {
    if (project.elements.length >= MAX_ELEMENTS) throw new Error(`画布元素超过上限 ${MAX_ELEMENTS}`);
    const element = {
      ...elementBase(operation, project, "text", "文字"),
      text: stringOf(operation.text, "", MAX_TEXT),
      fontSize: numberOf(operation.fontSize, 56, 6, 600),
      fontWeight: [400, 500, 600, 700].includes(Number(operation.fontWeight)) ? Number(operation.fontWeight) : 700,
      fontFamily: ["sans", "serif", "mono"].includes(String(operation.fontFamily)) ? String(operation.fontFamily) : "sans",
      color: stringOf(operation.color, "#16181D", 40),
      align: ["left", "center", "right"].includes(String(operation.align)) ? String(operation.align) : "left",
      lineHeight: typeof operation.lineHeight === "number" ? Math.min(4, Math.max(0.6, operation.lineHeight)) : 1.15,
      letterSpacing: numberOf(operation.letterSpacing, 0, -20, 120),
    };
    if (!element.text) throw new Error("add_text 需要非空 text");
    project.elements.push(element);
    added.push(element.id);
    selectedIds.splice(0, selectedIds.length, element.id);
    return;
  }
  if (op === "add_shape") {
    const shape = String(operation.shape ?? "");
    if (!SHAPES.has(shape)) throw new Error("add_shape 的 shape 必须是 rect/ellipse/line");
    if (project.elements.length >= MAX_ELEMENTS) throw new Error(`画布元素超过上限 ${MAX_ELEMENTS}`);
    const element = {
      ...elementBase(operation, project, shape, shape === "rect" ? "矩形" : shape === "ellipse" ? "椭圆" : "线条"),
      fill: stringOf(operation.fill, shape === "line" ? "transparent" : "#C96F4A", 40),
      stroke: stringOf(operation.stroke, shape === "line" ? "#16181D" : "transparent", 40),
      strokeWidth: numberOf(operation.strokeWidth, shape === "line" ? 4 : 0, 0, 240),
      radius: shape === "rect" ? numberOf(operation.radius, 12, 0, 4096) : 0,
      ...(operation.gradient ? { gradient: operation.gradient } : {}),
      ...(operation.shadow ? { shadow: operation.shadow } : {}),
    };
    project.elements.push(element);
    added.push(element.id);
    selectedIds.splice(0, selectedIds.length, element.id);
    return;
  }
  if (op === "add_image") throw new Error("无面板画布暂不落图片资源，请打开画布面板后使用 materialId 插入图片");
  if (op === "update") {
    const target = project.elements.find((item) => item.id === String(operation.id ?? ""));
    if (!target) throw new Error(`找不到元素 ${String(operation.id ?? "")}`);
    const patch = record(operation.patch);
    if (patch.type !== undefined && patch.type !== target.type) throw new Error("update 不允许改变元素 type");
    Object.assign(target, patch, { id: target.id, type: target.type });
    changed.push(String(target.id));
    return;
  }
  if (op === "remove") {
    const targetId = String(operation.id ?? "");
    if (!project.elements.some((item) => item.id === targetId)) throw new Error(`找不到元素 ${targetId}`);
    project.elements = project.elements.filter((item) => item.id !== targetId);
    removed.push(targetId);
    const index = selectedIds.indexOf(targetId);
    if (index >= 0) selectedIds.splice(index, 1);
    return;
  }
  if (op === "clear") {
    removed.push(...project.elements.map((item) => String(item.id)));
    project.elements = [];
    selectedIds.splice(0, selectedIds.length);
    return;
  }
  if (op === "select") {
    const ids = Array.isArray(operation.ids) ? operation.ids : operation.id === null ? [] : [operation.id];
    selectedIds.splice(0, selectedIds.length, ...ids.filter((item): item is string => typeof item === "string" && project.elements.some((element) => element.id === item)));
    return;
  }
  if (RUNBOOK_OPERATIONS.has(op)) {
    project.runbook = applyRunbookOperation(project.runbook, operation);
    return;
  }
  throw new Error(`无面板画布不支持操作 ${op}`);
}

function summary(project: Project, selectedIds: string[]): Record<string, unknown> {
  return {
    name: project.name,
    artboard: project.artboard,
    elementCount: project.elements.length,
    elements: project.elements,
    selectedId: selectedIds.length === 1 ? selectedIds[0] : null,
    selectedIds,
    updatedAt: project.updatedAt,
  };
}

export async function runCanvasHeadless(context: CanvasHeadlessContext, action: "read" | "apply" | "export", args: Record<string, unknown>): Promise<{ ok: true; result: Record<string, unknown> } | { ok: false; error: string }> {
  try {
    if (!docStoreEnabled()) throw new Error("统一文档存储已关闭，画布无面板通路不可用；请开启 MAXMA_DOC_STORE 或打开画布面板");
    if (action === "export") throw new Error("画布导出需要浏览器画布：请打开设计面板后重试");
    const loaded = loadProject(context.sessionId);
    if (action === "read") return { ok: true, result: { ...summary(loaded.project, []), runbook: loaded.project.runbook, revision: Math.max(0, loaded.revision) } };
    const operations = Array.isArray(args.operations) ? args.operations : [];
    if (operations.length === 0 || operations.length > 60) throw new Error("operations 必须包含 1-60 个操作");
    const before = JSON.stringify(loaded.project);
    const baseUpdatedAt = loaded.revision >= 0 ? loaded.project.updatedAt : undefined;
    const selectedIds: string[] = [];
    const added: string[] = [];
    const changed: string[] = [];
    const removed: string[] = [];
    for (const raw of operations) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("operation 必须是对象");
      applyOperation(loaded.project, raw as Record<string, unknown>, selectedIds, added, changed, removed);
    }
    const edited = before !== JSON.stringify(loaded.project);
    const nextRevision = Math.max(0, loaded.revision + (edited ? 1 : 0));
    if (edited) {
      loaded.project.updatedAt = Math.max(Date.now(), loaded.project.updatedAt + 1);
      const saved = saveDocument({ sessionId: context.sessionId, kind: "canvas", payload: loaded.project, revision: nextRevision,
        baseRevision: loaded.revision >= 0 ? loaded.revision : null });
      if (!saved.saved) throw new Error(saved.reason === "conflict" ? `画布版本冲突：当前 revision=${saved.currentRevision ?? "?"}` : "画布文档写入失败");
      context.sendEvent(context.sessionId, { type: "canvas_project_patch", payload: {
        request_id: crypto.randomUUID().replace(/-/g, ""), project: loaded.project, revision: nextRevision,
        ...(baseUpdatedAt === undefined ? {} : { base_updated_at: baseUpdatedAt }),
      } });
    }
    return {
      ok: true,
      result: {
        ...summary(loaded.project, selectedIds),
        project: loaded.project,
        revision: nextRevision,
        changed: edited,
        addedIds: added,
        changedIds: changed,
        removedIds: removed,
        messages: [],
      },
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
