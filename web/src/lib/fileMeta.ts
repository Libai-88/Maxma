/**
 * lib/fileMeta.ts — 文件名 / 体积的小工具。
 *
 * 这几个函数在 workbench 三个面板与 cowork 里各抄了一份（`extOf` 三份、
 * 字节格式化四份，逻辑逐字相同）。合并的理由不是省行数：体积格式一旦分叉，
 * 同一份文件在文件树里显示 1.5 MB、在预览区显示 1.50 MB，用户会当成 bug。
 */

/** 取扩展名（小写，不含点）；没有扩展名时返回空串。 */
export function extOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : ''
}

/** 人类可读体积：B / KB / MB，保留一位小数。 */
export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}
