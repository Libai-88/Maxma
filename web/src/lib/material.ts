/**
 * 界面材质：paper（默认，Night Desk 纸面）/ liquid（液态玻璃）。
 *
 * 为什么是"材质"而不是"主题"：
 * 主题（`lib/theme.ts`）只管**颜色**——五套家族的语义 token。
 * 材质管的是**表面怎么被画出来**：透明度、模糊、边缘光、阴影。
 * 两者正交：任何一套主题都能配任意一种材质。把材质塞进主题列表会
 * 让用户以为"切主题"在换颜色，实际换了表面规则，命名会误导。
 *
 * 与密度同构：读 / 写 / 应用 / 启动恢复都在这一个文件里，组件只调 `setMaterial`。
 *
 * CSS 侧靠 `<html data-material="liquid">` 生效，见 `liquid-glass.css`。
 * 默认（paper）不写属性，样式保持现状——没有 `data-material` 时
 * liquid-glass.css 的规则一条都不命中，等于零影响。
 */

export type MaterialId = 'paper' | 'liquid'

export const MATERIAL_STORAGE_KEY = 'maxma.material'

export const DEFAULT_MATERIAL: MaterialId = 'paper'

/** 存储里可能是任意字符串（旧版本、手改、被别的工具写坏），一律收敛到已知值。 */
export function normalizeMaterial(value: unknown): MaterialId {
  return value === 'liquid' || value === 'paper' ? value : DEFAULT_MATERIAL
}

export function readMaterial(): MaterialId {
  try {
    return normalizeMaterial(globalThis.localStorage?.getItem(MATERIAL_STORAGE_KEY))
  } catch {
    return DEFAULT_MATERIAL
  }
}

/** 写 `data-material`：CSS 侧据此切换材质。paper 时移除属性，保持旧样式。 */
export function applyMaterial(material: MaterialId): void {
  if (typeof document === 'undefined') return
  const next = normalizeMaterial(material)
  const root = document.documentElement
  if (next === 'paper') root.removeAttribute('data-material')
  else root.setAttribute('data-material', next)
}

export function persistMaterial(material: MaterialId): void {
  try {
    globalThis.localStorage?.setItem(MATERIAL_STORAGE_KEY, normalizeMaterial(material))
  } catch {
    /* 忽略持久化失败（隐私模式 / 存储被禁用） */
  }
}

export function setMaterial(material: MaterialId): void {
  applyMaterial(material)
  persistMaterial(material)
}

export function restoreMaterial(): MaterialId {
  const material = readMaterial()
  applyMaterial(material)
  return material
}
