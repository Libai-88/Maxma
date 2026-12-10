/**
 * windowId — 这个**标签页**的身份（不是浏览器身份）。
 *
 * 两个窗口共享 localStorage/sessionStorage 的 origin 范围，但 sessionStorage 是
 * 每个标签页各一份、刷新后仍在、关掉即失效——正好用来区分"哪个窗口做了这件事"。
 *
 * 用途：
 *  - 输入框草稿按窗口隔离（`maxma.draft.<window>.<sid>`）；
 *  - 画布命令的多窗口去重（"已处理 request_id" 的标记要记下**是谁**处理的，
 *    否则另一个窗口看到标记会误以为"我也处理过了"而跳过，画布内容就同步不过去）。
 */

const STORAGE_KEY = 'maxma.window-id'

let cached: string | null = null

function createId(): string {
  try {
    return globalThis.crypto?.randomUUID().replace(/-/g, '').slice(0, 10) ?? `w${Date.now()}`
  } catch {
    return `w${Date.now()}`
  }
}

/** 当前标签页的 id；拿不到 sessionStorage 时退化成进程内随机值。 */
export function windowId(): string {
  if (cached) return cached
  try {
    const existing = globalThis.sessionStorage?.getItem(STORAGE_KEY)
    if (existing) {
      cached = existing
      return existing
    }
    const created = createId()
    globalThis.sessionStorage?.setItem(STORAGE_KEY, created)
    cached = created
    return created
  } catch {
    cached = createId()
    return cached
  }
}