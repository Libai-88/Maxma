/**
 * tools/ooxml.ts — OOXML 文本处理的最小共享件。
 *
 * 这三个函数原先在 `office.ts` / `office-edit.ts` / `pptx.ts` 里各有一份**逐字相同**
 * 的实现（docx 与 pptx 的 XML 转义规则本就一样）。抽到这里，改一处即三处生效——
 * 尤其是 `decodeXmlText` 的实体表：漏一个实体，读出来的正文就带着 `&amp;` 这种
 * 原始实体，而写入侧（`escapeXml`）是另一份代码，两边不对称会静默损坏文件。
 */

/** 把纯文本转成可安全嵌入 OOXML 的文本节点。 */
export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** 反向：解出 OOXML 文本节点里的实体与 CDATA。 */
export function decodeXmlText(value: string): string {
  return value
    .replace(/<!\[CDATA\[(.*?)\]\]>/gs, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 16)));
}

/**
 * 正则捕获组的取值助手。
 *
 * `match[1]` 在类型上是 `string | undefined`（`noUncheckedIndexedAccess` 下更明确），
 * 直接传给 `decodeXmlText(text: string)` 会报 TS2345。这里统一收口：
 * 捕获组缺失（理论上不应发生，正则里有该组）时退化为空串。
 */
export function capture(match: RegExpMatchArray | RegExpExecArray, index = 1): string {
  return match[index] ?? "";
}

/** 抽取 docx 片段里所有 `<w:t>` 的纯文本（含实体解码）。 */
export function docxPlainText(fragment: string): string {
  return [...fragment.matchAll(/<w:t(?:\s[^>]*)?>(.*?)<\/w:t>/gs)]
    .map((textMatch) => decodeXmlText(capture(textMatch)))
    .join("");
}

/** 0 → A、25 → Z、26 → AA。xlsx 列号与 OOXML 单元格引用共用同一套进制。 */
export function columnName(index: number): string {
  let value = index + 1;
  let name = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}
