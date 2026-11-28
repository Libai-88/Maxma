/**
 * 「新会话」这个按钮什么时候不该真的再开一个。
 *
 * 连点几次「+ 新会话」，会并排出好几个都叫「新会话」的标签：既占满标签栏，
 * 又分不清哪一个是自己要写的那条。人真正想的是"给我一块干净的地方写"——
 * 当前这块本来就空着时，再开一块只是复制了一份空白。
 *
 * 所以入口统一先问这一句：当前会话还没聊过、也没在生成 → 就把光标送回输入框。
 */

export function isEmptySession(
  session: { message_count?: number } | null | undefined,
  streaming = false,
): boolean {
  return !!session && (session.message_count ?? 0) === 0 && !streaming
}

/** 输入框可能不在当前页面（如会话抽屉开着时），找不到就安静地跳过。 */
export function focusComposer(): void {
  if (typeof window === 'undefined') return
  window.setTimeout(() => window.dispatchEvent(new CustomEvent('maxma:focus-composer')), 80)
}
