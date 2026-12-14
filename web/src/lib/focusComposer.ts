/**
 * 把光标送回输入框末尾。
 *
 * 用在一键填充之后：chips 只是候选，用户多半要改一改再发，焦点掉到 body 上
 * 就得再点一次输入框。两个坑：
 * - **点击按钮会抢焦点**：所以 chips 的按钮自己 `onMouseDown` preventDefault；
 * - **chips 卸载时焦点会迁到 body**，可能晚于这里的 focus()，所以短轮询几次，
 *   直到 textarea 真的成了 activeElement（最多 ~450ms）。
 */
export function focusComposerAtEnd(): void {
  let tries = 0
  const attempt = () => {
    const el = document.querySelector<HTMLTextAreaElement>('#composer-textarea')
    if (el) {
      if (document.activeElement !== el) el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
      if (document.activeElement === el) return
    }
    tries += 1
    if (tries < 6) setTimeout(attempt, 90)
  }
  requestAnimationFrame(attempt)
}