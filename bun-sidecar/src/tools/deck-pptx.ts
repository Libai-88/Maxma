/**
 * 从工作台 DeckDoc 导出原生可编辑 PPTX。
 *
 * 与旧 write_office_file 的固定封面+要点模板不同，这里按元素坐标映射：
 * 文本框、形状、图片、表格、图表都落成 PowerPoint 原生对象，文字可继续编辑。
 */
import PptxGenJS from "pptxgenjs";
import { normalizePhotoPosition, photoCrop, photoSize } from "../../../web/src/lib/deckPhoto";
import { normalizeDeckDoc } from "../../../web/src/lib/deckLayouts";
import { deckDeliveryCheck } from "../../../web/src/lib/deckComposition";
import { verifyPromotionPackage } from "./deck-promotion-package";

import { sanitizePptxPackage } from "./pptx";
import { loadMaterialImage } from "./material";

const MAX_SLIDES = 80;
const MAX_ELEMENTS = 80;
const MAX_IMAGE_CHARS = 8_000_000;
const DEFAULT_THEME = {
  background: "#0F172A",
  surface: "#1E293B",
  text: "#F8FAFC",
  muted: "#CBD5E1",
  accent: "#2DD4BF",
  accentSoft: "#134E4A",
  accentText: "#042F2E",
  border: "#334155",
  chart: ["#2DD4BF", "#60A5FA", "#FBBF24", "#FB7185", "#34D399"],
};

interface DeckElementLike {
  id?: string;
  type?: string;
  name?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotation?: number;
  opacity?: number;
  hidden?: boolean;
  [key: string]: unknown;
}

interface DeckSlideLike {
  id?: string;
  background?: string;
  notes?: string;
  hidden?: boolean;
  elements?: DeckElementLike[];
}

interface DeckLike {
  title?: string;
  aspect?: string;
  themeId?: string;
  slides?: DeckSlideLike[];
}

const HEX_RE = /^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3}(?:[0-9a-fA-F]{2})?)?$/;

function color(value: unknown, fallback: string): string {
  return typeof value === "string" && HEX_RE.test(value.trim()) ? value.trim() : fallback;
}

function hex(value: unknown, fallback = "000000"): string {
  const raw = color(value, `#${fallback}`);
  const stripped = raw.replace(/^#/, "");
  if (stripped.length === 3) return stripped.split("").map((ch) => ch + ch).join("").toUpperCase();
  return stripped.slice(0, 6).toUpperCase();
}

function clamp(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, n));
}

function inch(px: number): number {
  return Math.round((px / 96) * 1000) / 1000;
}

function point(px: number): number {
  return Math.max(4, Math.round(px * 0.75));
}

function textValue(value: unknown, max = 8000): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function addTextElement(
  pptx: PptxGenJS,
  slide: PptxGenJS.Slide,
  element: DeckElementLike,
  theme: typeof DEFAULT_THEME,
): void {
  const x = inch(clamp(element.x, 0, -2000, 6000));
  const y = inch(clamp(element.y, 0, -2000, 6000));
  const w = inch(clamp(element.width, 300, 8, 4000));
  const h = inch(clamp(element.height, 80, 8, 4000));
  const fill = typeof element.fill === "string" && element.fill.startsWith("#")
    ? { color: hex(element.fill, "FFFFFF"), transparency: Math.round((1 - clamp(element.opacity, 1, 0, 1)) * 100) }
    : undefined;
  const borderColor = typeof element.borderColor === "string" && element.borderColor.startsWith("#") ? element.borderColor : "";
  const borderWidth = clamp(element.borderWidth, 0, 0, 20);
  const padding = clamp(element.padding, 0, 0, 80);
  const align = element.align === "center" || element.align === "right" ? element.align : "left";
  const valign = element.valign === "middle" ? "middle" : element.valign === "bottom" ? "bottom" : "top";
  const text = textValue(element.text, 8000) || " ";
  slide.addText(text, {
    x, y, w, h,
    fontFace: typeof element.fontFace === "string" ? element.fontFace : "Microsoft YaHei",
    fontSize: point(clamp(element.fontSize, 24, 8, 200)),
    bold: (clamp(element.fontWeight, 400, 100, 900) as number) >= 600,
    italic: element.italic === true,
    color: hex(element.color, "FFFFFF"),
    align,
    valign,
    margin: Math.round(padding * 0.75),
    lineSpacingMultiple: clamp(element.lineHeight, 1.3, 0.8, 3),
    charSpacing: clamp(element.letterSpacing, 0, -2, 12),
    fit: "shrink",
    ...(fill ? { fill } : {}),
    ...(borderColor && borderWidth > 0 ? { line: { color: hex(borderColor), width: Math.max(0.25, borderWidth * 0.75) } } : {}),
    ...(element.rotation ? { rotate: clamp(element.rotation, 0, -360, 360) } : {}),
  });
}

function addShapeElement(pptx: PptxGenJS, slide: PptxGenJS.Slide, element: DeckElementLike): void {
  const x = inch(clamp(element.x, 0, -2000, 6000));
  const y = inch(clamp(element.y, 0, -2000, 6000));
  const w = inch(clamp(element.width, 200, 8, 4000));
  const h = inch(clamp(element.height, 80, 8, 4000));
  const kind = String(element.shape ?? "rect");
  const shape = kind === "ellipse"
    ? pptx.ShapeType.ellipse
    : kind === "line"
      ? pptx.ShapeType.line
      : kind === "roundRect"
        ? pptx.ShapeType.roundRect
        : pptx.ShapeType.rect;
  const fillColor = typeof element.fill === "string" ? element.fill : "";
  const strokeColor = typeof element.stroke === "string" ? element.stroke : "";
  const strokeWidth = clamp(element.strokeWidth, 0, 0, 40);
  const options: Record<string, unknown> = {
    x, y, w, h,
    ...(element.rotation ? { rotate: clamp(element.rotation, 0, -360, 360) } : {}),
  };
  if (kind !== "line" && fillColor && fillColor !== "transparent") {
    options.fill = { color: hex(fillColor, "FFFFFF"), transparency: Math.round((1 - clamp(element.opacity, 1, 0, 1)) * 100) };
  }
  if (strokeColor && strokeColor !== "transparent" && strokeWidth > 0) {
    options.line = { color: hex(strokeColor), width: Math.max(0.25, strokeWidth * 0.75) };
  } else if (kind !== "line") {
    options.line = { color: hex(fillColor, "FFFFFF"), transparency: 100 };
  } else {
    options.line = { color: "64748B", width: 1.5 };
  }
  if (kind === "roundRect") {
    const radius = clamp(element.radius, 12, 0, 400);
    options.rectRadius = inch(radius);
  }
  slide.addShape(shape, options as never);
}

async function addImageElement(
  pptx: PptxGenJS,
  slide: PptxGenJS.Slide,
  element: DeckElementLike,
  sessionId?: string,
  strict = false,
): Promise<void> {
  let src = typeof element.src === "string" ? element.src : "";
  if (!src.startsWith("data:image/") && sessionId && typeof element.materialId === "string") {
    const match = /^material:\/\/(mat_[a-z0-9]{1,32})$/.exec(src);
    if (match && match[1] === element.materialId) {
      try {
        src = loadMaterialImage(sessionId, match[1]).dataUrl;
      } catch {
        if (strict) throw new Error("演示引用的图片材料不可用，请补充图片后再导出");
        return;
      }
    }
  }
  if (!src.startsWith("data:image/") || src.length > MAX_IMAGE_CHARS) {
    if (strict) throw new Error("演示图片缺失或超出导出限制");
    return;
  }
  const x = inch(clamp(element.x, 0, -2000, 6000));
  const y = inch(clamp(element.y, 0, -2000, 6000));
  const w = inch(clamp(element.width, 300, 8, 4000));
  const h = inch(clamp(element.height, 180, 8, 4000));
  const fit = element.fit === "contain" ? "contain" : "cover";
  const position = fit === "cover" ? normalizePhotoPosition(element.position) : undefined;
  const size = position && photoSize(src);
  const crop = size && size.width && size.height && position ? photoCrop(size.width, size.height, w, h, position) : null;
  if (crop && size) {
    const scale = w / crop.width;
    slide.addImage({
      data: src.slice(5), x, y, w: size.width * scale, h: size.height * scale,
      sizing: { type: "crop", x: crop.x * scale, y: crop.y * scale, w, h },
      ...(element.rotation ? { rotate: clamp(element.rotation, 0, -360, 360) } : {}),
    } as never);
    return;
  }
  slide.addImage({
    data: src.slice(5),
    x, y, w, h,
    sizing: { type: fit, w, h },
    ...(element.rotation ? { rotate: clamp(element.rotation, 0, -360, 360) } : {}),
  } as never);
}

function addTableElement(pptx: PptxGenJS, slide: PptxGenJS.Slide, element: DeckElementLike): void {
  const rows = Array.isArray(element.rows)
    ? element.rows.slice(0, 30).map((row) => (Array.isArray(row) ? row.slice(0, 12).map((cell) => textValue(cell, 400)) : []))
    : [];
  if (rows.length === 0) return;
  const x = inch(clamp(element.x, 88, -2000, 6000));
  const y = inch(clamp(element.y, 180, -2000, 6000));
  const w = inch(clamp(element.width, 1104, 40, 4000));
  const h = inch(clamp(element.height, 420, 40, 4000));
  const fontSize = point(clamp(element.fontSize, 18, 8, 72));
  const colorHex = hex(element.color, "1F2937");
  const headerFill = hex(element.headerFill, "0F766E");
  const headerColor = hex(element.headerColor, "FFFFFF");
  const borderColor = hex(element.borderColor, "D1D5DB");
  const headerRow = element.headerRow !== false;
  const tableRows = rows.map((row, rowIndex) => row.map((cell) => ({
    text: cell,
    options: {
      fontFace: "Microsoft YaHei",
      fontSize,
      color: headerRow && rowIndex === 0 ? headerColor : colorHex,
      bold: headerRow && rowIndex === 0,
      fill: headerRow && rowIndex === 0 ? { color: headerFill } : undefined,
      valign: "middle" as const,
      margin: 4,
    },
  })));
  slide.addTable(tableRows, {
    x, y, w, h,
    border: { type: "solid", pt: 1, color: borderColor },
    autoPage: false,
  });
}

function addChartElement(pptx: PptxGenJS, slide: PptxGenJS.Slide, element: DeckElementLike, theme: typeof DEFAULT_THEME): void {
  const labels = Array.isArray(element.labels) ? element.labels.slice(0, 30).map((label) => textValue(label, 60)) : [];
  const series = Array.isArray(element.series)
    ? element.series.slice(0, 6).flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const entry = item as Record<string, unknown>;
      const values = Array.isArray(entry.values)
        ? entry.values.slice(0, 30).map((value) => (typeof value === "number" && Number.isFinite(value) ? value : 0))
        : [];
      if (values.length === 0) return [];
      return [{ name: textValue(entry.name, 60) || "系列", labels, values }];
    })
    : [];
  if (labels.length === 0 || series.length === 0) return;
  const chartType = element.chartType === "line" ? "line" : element.chartType === "pie" ? "pie" : "bar";
  const colors = Array.isArray(element.colors) && element.colors.length > 0
    ? element.colors.map((item) => hex(item, "0F766E"))
    : theme.chart.map((item) => hex(item, "0F766E"));
  const x = inch(clamp(element.x, 88, -2000, 6000));
  const y = inch(clamp(element.y, 180, -2000, 6000));
  const w = inch(clamp(element.width, 1104, 40, 4000));
  const h = inch(clamp(element.height, 420, 40, 4000));
  const gapChart = element.role === "gap-chart";
  slide.addChart(chartType, chartType === "pie" ? [series[0]!] : series, {
    x, y, w, h,
    chartColors: colors,
    showLegend: element.showLegend !== false,
    showTitle: false,
    legendPos: "b",
    catAxisLabelColor: "475569",
    valAxisLabelColor: "475569",
    catAxisLabelFontSize: gapChart ? 13 : 10,
    valAxisLabelFontSize: 10,
    ...(gapChart ? { showValue: true, showLegend: false, dataLabelPosition: "outEnd", dataLabelFormatCode: "General", dataLabelColor: "1E293B", dataLabelFontSize: 13 } : {}),
  } as never);
}

/** 校验并导出 DeckDoc；未知/不支持的元素被忽略，不阻断整份导出。 */
export async function exportDeckToPptx(rawDeck: unknown, sessionId?: string): Promise<Buffer> {
  if (!rawDeck || typeof rawDeck !== "object" || Array.isArray(rawDeck)) throw new Error("演示文稿数据格式不正确");
  const deck = rawDeck as DeckLike;
  const promotion = (rawDeck as { promotion?: boolean }).promotion === true ? normalizeDeckDoc(rawDeck) : undefined;
  if (promotion) {
    const [issue] = deckDeliveryCheck(promotion).blockers;
    if (issue) throw new Error(`第 ${issue.slideIndex + 1} 页：${issue.message}`);
  }
  const slides = Array.isArray(deck.slides) ? deck.slides.slice(0, MAX_SLIDES) : [];
  if (slides.length === 0) throw new Error("演示文稿至少需要一张幻灯片");
  const aspect = deck.aspect === "4:3" ? "4:3" : "16:9";
  const width = 1280;
  const height = aspect === "4:3" ? 960 : 720;
  const pptx = new PptxGenJS();
  pptx.defineLayout({ name: "MAXMA_DECK", width: inch(width), height: inch(height) });
  pptx.layout = "MAXMA_DECK";
  pptx.author = "Maxma";
  pptx.company = "Maxma";
  pptx.title = textValue(deck.title, 160) || "演示文稿";
  pptx.subject = "Maxma 工作台演示文稿";

  const theme = DEFAULT_THEME;
  for (const rawSlide of slides) {
    const slide = pptx.addSlide();
    const background = color(rawSlide.background, theme.background);
    slide.background = { color: hex(background, "0F172A") };
    const elements = Array.isArray(rawSlide.elements) ? rawSlide.elements.slice(0, MAX_ELEMENTS) : [];
    for (const element of elements) {
      if (!element || typeof element !== "object" || element.hidden === true) continue;
      if (element.type === "text") addTextElement(pptx, slide, element, theme);
      else if (element.type === "shape") addShapeElement(pptx, slide, element);
      else if (element.type === "image") await addImageElement(pptx, slide, element, sessionId, (rawDeck as { composed?: boolean }).composed === true);
      else if (element.type === "table") addTableElement(pptx, slide, element);
      else if (element.type === "chart") addChartElement(pptx, slide, element, theme);
    }
    if (typeof rawSlide.notes === "string" && rawSlide.notes.trim()) slide.addNotes(rawSlide.notes.slice(0, 5000));
  }
  const data = await pptx.write({ outputType: "nodebuffer" }) as Buffer;
  const bytes = sanitizePptxPackage(new Uint8Array(data));
  if (promotion) verifyPromotionPackage(bytes, promotion);
  return Buffer.from(bytes);
}
