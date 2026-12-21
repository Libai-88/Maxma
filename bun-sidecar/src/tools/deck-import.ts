/**
 * 基础 PPTX → DeckDoc 导入器。
 *
 * 目标是把常见原生元素（文本框、形状、图片、表格）读成可编辑元素；
 * SmartArt、组合、动画、媒体等复杂对象不做静默降级，计入警告交给界面提示。
 * 只依赖 OOXML 的常见结构，不启动 LibreOffice，保持便携包轻量。
 */
import { strFromU8, unzipSync } from "fflate";

const MAX_SLIDES = 80;
const MAX_ELEMENTS = 80;
const MAX_IMAGE_CHARS = 8_000_000;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const STAGE_WIDTH = 1280;
const EMU_PER_INCH = 914400;

type AnyRecord = Record<string, unknown>;

function xmlText(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function clip(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function attr(tag: string, name: string): string {
  const match = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  return match?.[1] ?? "";
}

function hexColor(value: string, fallback: string): string {
  const cleaned = value.replace(/[^0-9a-fA-F]/g, "");
  if (cleaned.length === 6 || cleaned.length === 3) return `#${cleaned.toUpperCase()}`;
  return fallback;
}

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

function resolveZipPath(baseDir: string, target: string): string {
  if (!target) return "";
  if (target.startsWith("/")) return target.slice(1);
  const parts = baseDir.split("/").filter(Boolean);
  for (const piece of target.split("/")) {
    if (!piece || piece === ".") continue;
    if (piece === "..") parts.pop();
    else parts.push(piece);
  }
  return parts.join("/");
}

function parseRelationships(files: Record<string, Uint8Array>, relPath: string): Map<string, string> {
  const map = new Map<string, string>();
  const data = files[relPath];
  if (!data) return map;
  const xml = strFromU8(data);
  for (const match of xml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(match[0], "Id");
    const target = attr(match[0], "Target");
    if (id && target) map.set(id, target);
  }
  return map;
}

function orderedSlides(files: Record<string, Uint8Array>): string[] {
  const presentation = files["ppt/presentation.xml"];
  const rels = parseRelationships(files, "ppt/_rels/presentation.xml.rels");
  const ordered: string[] = [];
  if (presentation) {
    const xml = strFromU8(presentation);
    for (const match of xml.matchAll(/<p:sldId\b[^>]*>/g)) {
      const rid = attr(match[0], "r:id");
      const target = rels.get(rid);
      if (!target) continue;
      const path = resolveZipPath("ppt", target);
      if (files[path]) ordered.push(path);
    }
  }
  if (ordered.length > 0) return ordered.slice(0, MAX_SLIDES);
  return Object.keys(files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .slice(0, MAX_SLIDES);
}

function slideAspect(files: Record<string, Uint8Array>): "16:9" | "4:3" {
  const presentation = files["ppt/presentation.xml"];
  if (!presentation) return "16:9";
  const xml = strFromU8(presentation);
  const match = /<p:sldSz\b[^>]*>/.exec(xml);
  if (!match) return "16:9";
  const cx = Number(attr(match[0], "cx"));
  const cy = Number(attr(match[0], "cy"));
  if (cx > 0 && cy > 0 && Math.abs(cx / cy - 4 / 3) < 0.06) return "4:3";
  return "16:9";
}

function slideBackground(xml: string, fallback: string): string {
  const bg = /<p:bg\b[^>]*>([\s\S]*?)<\/p:bg>/.exec(xml);
  if (!bg) return fallback;
  const color = /<a:srgbClr\b[^>]*val="([0-9a-fA-F]{3,6})"/.exec(bg[1] ?? "");
  return color ? hexColor(color[1] ?? "", fallback) : fallback;
}

interface ParsedText {
  text: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  align?: "left" | "center" | "right";
}

function parseTextBody(xml: string): ParsedText | null {
  const body = /<p:txBody\b[^>]*>([\s\S]*?)<\/p:txBody>/.exec(xml);
  if (!body) return null;
  const paragraphs: string[] = [];
  let fontSize: number | undefined;
  let color: string | undefined;
  let bold = false;
  let italic = false;
  let align: ParsedText["align"];
  for (const para of (body[1] ?? "").matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
    const paraXml = para[1] ?? "";
    const pPr = /<a:pPr\b[^>]*>/.exec(paraXml);
    const algn = pPr ? attr(pPr[0], "algn") : "";
    if (!align && (algn === "ctr" || algn === "r")) align = algn === "ctr" ? "center" : "right";
    const runs: string[] = [];
    for (const run of paraXml.matchAll(/<a:r\b[^>]*>([\s\S]*?)<\/a:r>/g)) {
      const runXml = run[1] ?? "";
      const textMatch = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/.exec(runXml);
      if (!textMatch) continue;
      runs.push(xmlText(textMatch[1] ?? ""));
      const rPr = /<a:rPr\b[^>]*>/.exec(runXml);
      if (rPr) {
        if (fontSize === undefined) {
          const sz = Number(attr(rPr[0], "sz"));
          if (sz > 0) fontSize = Math.round((sz / 100) * (4 / 3) * 10) / 10;
        }
        if (attr(rPr[0], "b") === "1") bold = true;
        if (attr(rPr[0], "i") === "1") italic = true;
        if (!color) {
          const clr = /<a:srgbClr\b[^>]*val="([0-9a-fA-F]{3,6})"/.exec(rPr[0]);
          if (clr) color = hexColor(clr[1] ?? "", "#111111");
        }
      }
    }
    const joined = runs.join("").trim();
    if (joined) paragraphs.push(joined);
  }
  if (paragraphs.length === 0) return null;
  return {
    text: paragraphs.join("\n"),
    ...(fontSize !== undefined ? { fontSize } : {}),
    ...(bold ? { bold: true } : {}),
    ...(italic ? { italic: true } : {}),
    ...(color ? { color } : {}),
    ...(align ? { align } : {}),
  };
}

function xfrmBox(xml: string): { x: number; y: number; width: number; height: number } | null {
  const xfrm = /<a:xfrm\b[^>]*>([\s\S]*?)<\/a:xfrm>/.exec(xml) ?? /<p:xfrm\b[^>]*>([\s\S]*?)<\/p:xfrm>/.exec(xml);
  if (!xfrm) return null;
  const body = xfrm[1] ?? "";
  const off = /<a:off\b[^>]*>/.exec(body);
  const ext = /<a:ext\b[^>]*>/.exec(body);
  if (!off || !ext) return null;
  const x = Number(attr(off[0], "x"));
  const y = Number(attr(off[0], "y"));
  const cx = Number(attr(ext[0], "cx"));
  const cy = Number(attr(ext[0], "cy"));
  if (![x, y, cx, cy].every(Number.isFinite)) return null;
  return { x, y, width: cx, height: cy };
}

function scaleBox(box: { x: number; y: number; width: number; height: number }, scaleX: number, scaleY: number) {
  return {
    x: Math.round(box.x * scaleX * 100) / 100,
    y: Math.round(box.y * scaleY * 100) / 100,
    width: Math.max(8, Math.round(box.width * scaleX * 100) / 100),
    height: Math.max(8, Math.round(box.height * scaleY * 100) / 100),
  };
}

function mimeForExt(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "gif") return "image/gif";
  if (ext === "webp") return "image/webp";
  if (ext === "svg") return "image/svg+xml";
  return "image/png";
}

interface ImportWarning {
  slide: number;
  kind: string;
}

function parseSlide(
  files: Record<string, Uint8Array>,
  slidePath: string,
  slideIndex: number,
  scaleX: number,
  scaleY: number,
  defaultTextColor: string,
  warnings: ImportWarning[],
): AnyRecord {
  const xml = strFromU8(files[slidePath]!);
  const slideDir = slidePath.slice(0, slidePath.lastIndexOf("/"));
  const relsPath = `${slideDir}/_rels/${slidePath.slice(slidePath.lastIndexOf("/") + 1)}.rels`;
  const rels = parseRelationships(files, relsPath);
  const elements: AnyRecord[] = [];
  const used = () => elements.length >= MAX_ELEMENTS;

  // 背景与复杂对象计数
  const background = slideBackground(xml, "#FFFFFF");
  if (/<p:timing\b|<p:transition\b/.test(xml)) warnings.push({ slide: slideIndex + 1, kind: "动画/切换" });
  if (/<p:grpSp\b/.test(xml)) warnings.push({ slide: slideIndex + 1, kind: "组合形状" });
  if (/<p:graphicFrame\b[^>]*>[\s\S]*?<a:graphicData\b[^>]*uri="[^"]*(?:diagram|smartart|ole|chart)/i.test(xml)) {
    warnings.push({ slide: slideIndex + 1, kind: "SmartArt/图表/OLE" });
  }

  // 普通形状与文本框
  for (const match of xml.matchAll(/<p:sp\b[^>]*>([\s\S]*?)<\/p:sp>/g)) {
    if (used()) break;
    const shapeXml = match[0];
    const box = xfrmBox(shapeXml);
    if (!box) continue;
    const scaled = scaleBox(box, scaleX, scaleY);
    const nv = /<p:cNvPr\b[^>]*>/.exec(shapeXml);
    const name = nv ? xmlText(attr(nv[0], "name")) : "";
    const ph = /<p:ph\b[^>]*>/.exec(shapeXml);
    const phType = ph ? attr(ph[0], "type") : "";
    const text = parseTextBody(shapeXml);
    const geom = /<a:prstGeom\b[^>]*prst="([^"]+)"/.exec(shapeXml);
    const geomType = geom?.[1] ?? "";
    const fillMatch = /<p:spPr\b[^>]*>[\s\S]*?<a:solidFill>[\s\S]*?<a:srgbClr\b[^>]*val="([0-9a-fA-F]{3,6})"/.exec(shapeXml);
    const lineMatch = /<a:ln\b[^>]*>[\s\S]*?<a:srgbClr\b[^>]*val="([0-9a-fA-F]{3,6})"/.exec(shapeXml);
    const isLine = geomType === "line" || geomType === "straightConnector1";
    if (text) {
      const role = phType === "title" || phType === "ctrTitle"
        ? "title"
        : phType === "subTitle"
          ? "subtitle"
          : phType === "body" || phType === "obj"
            ? "body"
            : name.toLowerCase().includes("title") ? "title" : "text";
      const fontSize = text.fontSize ?? (role === "title" ? 40 : role === "subtitle" ? 24 : 22);
      const fillColor = fillMatch ? hexColor(fillMatch[1] ?? "", "") : "";
      elements.push({
        id: newId("el"),
        type: "text",
        name: name || role,
        role,
        ...scaled,
        rotation: 0,
        opacity: 1,
        text: clip(text.text, 8000),
        fontSize: Math.max(8, Math.min(200, Math.round(fontSize * 10) / 10)),
        fontWeight: text.bold ? 700 : 400,
        fontFamily: "sans",
        color: text.color ?? defaultTextColor,
        align: text.align ?? "left",
        valign: "top",
        lineHeight: 1.3,
        letterSpacing: 0,
        ...(fillColor ? { fill: fillColor } : {}),
        ...(lineMatch ? { borderColor: hexColor(lineMatch[1] ?? "", ""), borderWidth: 1 } : {}),
      });
    } else if (fillMatch || isLine || geomType) {
      const shape = isLine
        ? "line"
        : geomType === "ellipse" ? "ellipse"
          : geomType === "roundRect" ? "roundRect" : "rect";
      elements.push({
        id: newId("el"),
        type: "shape",
        name: name || "形状",
        ...scaled,
        rotation: 0,
        opacity: 1,
        shape,
        fill: fillMatch ? hexColor(fillMatch[1] ?? "", "transparent") : "transparent",
        stroke: lineMatch ? hexColor(lineMatch[1] ?? "", "transparent") : isLine ? "#64748B" : "transparent",
        strokeWidth: lineMatch ? 2 : isLine ? 2 : 0,
      });
    }
  }

  // 图片
  for (const match of xml.matchAll(/<p:pic\b[^>]*>([\s\S]*?)<\/p:pic>/g)) {
    if (used()) break;
    const picXml = match[0];
    const box = xfrmBox(picXml);
    if (!box) continue;
    const blip = /<a:blip\b[^>]*r:embed="([^"]+)"/.exec(picXml);
    if (!blip) continue;
    const target = rels.get(blip[1] ?? "");
    if (!target) continue;
    const mediaPath = resolveZipPath(slideDir, target);
    const media = files[mediaPath];
    if (!media) continue;
    const mime = mimeForExt(mediaPath);
    const base64 = Buffer.from(media).toString("base64");
    if (base64.length + 32 > MAX_IMAGE_CHARS) {
      warnings.push({ slide: slideIndex + 1, kind: "过大图片" });
      continue;
    }
    const nv = /<p:cNvPr\b[^>]*>/.exec(picXml);
    const alt = nv ? xmlText(attr(nv[0], "descr") || attr(nv[0], "name")) : "";
    elements.push({
      id: newId("el"),
      type: "image",
      name: alt || "图片",
      ...scaleBox(box, scaleX, scaleY),
      rotation: 0,
      opacity: 1,
      src: `data:${mime};base64,${base64}`,
      alt: clip(alt, 200),
      fit: "contain",
    });
  }

  // 表格
  for (const match of xml.matchAll(/<p:graphicFrame\b[^>]*>([\s\S]*?)<\/p:graphicFrame>/g)) {
    if (used()) break;
    const frameXml = match[0];
    if (!/<a:tbl\b/.test(frameXml)) continue;
    const box = xfrmBox(frameXml);
    if (!box) continue;
    const rows: string[][] = [];
    for (const rowMatch of frameXml.matchAll(/<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/g)) {
      const cells: string[] = [];
      for (const cellMatch of (rowMatch[1] ?? "").matchAll(/<a:tc\b[^>]*>([\s\S]*?)<\/a:tc>/g)) {
        const texts = [...(cellMatch[1] ?? "").matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)]
          .map((item) => xmlText(item[1] ?? ""));
        cells.push(clip(texts.join(""), 400));
      }
      if (cells.length > 0) rows.push(cells.slice(0, 12));
      if (rows.length >= 30) break;
    }
    if (rows.length === 0) continue;
    elements.push({
      id: newId("el"),
      type: "table",
      name: "表格",
      ...scaleBox(box, scaleX, scaleY),
      rotation: 0,
      opacity: 1,
      rows,
      fontSize: 18,
      color: defaultTextColor,
      headerFill: "#0F766E",
      headerColor: "#FFFFFF",
      borderColor: "#D1D5DB",
      headerRow: true,
    });
  }

  // 备注
  let notes = "";
  for (const [rid, target] of rels) {
    if (!target.includes("notesSlide")) continue;
    void rid;
    const notesPath = resolveZipPath(slideDir, target);
    const notesData = files[notesPath];
    if (!notesData) continue;
    const notesXml = strFromU8(notesData);
    const parsed = parseTextBody(notesXml);
    if (parsed?.text) {
      notes = clip(parsed.text, 5000);
      break;
    }
  }

  return {
    id: newId("slide"),
    layout: elements.some((element) => element.type === "table") ? "table" : elements.length > 0 ? "imported" : "blank",
    background,
    elements: elements.slice(0, MAX_ELEMENTS),
    notes,
  };
}

export interface ImportedDeckResult {
  deck: AnyRecord;
  warnings: string[];
  stats: { slides: number; elements: number; skipped: number };
}

/** 解析 PPTX 字节并返回可写入工作台存储的 DeckDoc 结构。 */
export function importPptxToDeck(bytes: Uint8Array, fileName = "导入的演示"): ImportedDeckResult {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw new Error("PPTX 文件为空");
  if (bytes.length > MAX_FILE_BYTES) throw new Error("PPTX 文件超过 20 MB 限制");
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    throw new Error("无法解析 PPTX（不是有效的 Office Open XML 文件）");
  }
  const slidePaths = orderedSlides(files);
  if (slidePaths.length === 0) throw new Error("PPTX 中没有可读取的幻灯片");
  const aspect = slideAspect(files);
  const stageHeight = aspect === "4:3" ? 960 : 720;
  const presentation = files["ppt/presentation.xml"];
  const presXml = presentation ? strFromU8(presentation) : "";
  const sldSz = /<p:sldSz\b[^>]*>/.exec(presXml);
  const slideCx = sldSz ? Number(attr(sldSz[0], "cx")) : 0;
  const slideCy = sldSz ? Number(attr(sldSz[0], "cy")) : 0;
  const safeScaleX = slideCx > 0 ? STAGE_WIDTH / slideCx : STAGE_WIDTH / (13.333 * EMU_PER_INCH);
  const safeScaleY = slideCy > 0 ? stageHeight / slideCy : stageHeight / ((aspect === "4:3" ? 10 : 7.5) * EMU_PER_INCH);

  const warnings: ImportWarning[] = [];
  const slides = slidePaths.map((slidePath, index) => parseSlide(
    files,
    slidePath,
    index,
    safeScaleX,
    safeScaleY,
    "#1F2937",
    warnings,
  ));
  const elementCount = slides.reduce((sum, slide) => sum + (Array.isArray(slide.elements) ? slide.elements.length : 0), 0);
  const warningCounts = new Map<string, number>();
  for (const warning of warnings) warningCounts.set(warning.kind, (warningCounts.get(warning.kind) ?? 0) + 1);
  const warningText = [...warningCounts.entries()].map(([kind, count]) => `${kind} ×${count}`);
  const summary = warningText.length > 0
    ? `已导入 ${slides.length} 页、${elementCount} 个可编辑元素；以下复杂对象未导入：${warningText.join("、")}。原文件未改动。`
    : `已导入 ${slides.length} 页、${elementCount} 个可编辑元素。`;
  const now = Date.now();
  const title = clip(fileName.replace(/\.pptx$/i, ""), 160) || "导入的演示";
  const deck: AnyRecord = {
    version: 1,
    id: newId("deck"),
    title,
    aspect,
    themeId: "paper",
    slides,
    revision: 0,
    createdAt: now,
    updatedAt: now,
    importWarnings: [summary],
  };
  return {
    deck,
    warnings: [summary],
    stats: { slides: slides.length, elements: elementCount, skipped: warnings.length },
  };
}
