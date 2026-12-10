/**
 * composerSession — 输入框引用事件里的「这条消息属于哪个会话」。
 *
 * 三个 window 级事件桥（`maxma:add-image-ref` / `maxma:add-file-ref` /
 * `maxma:append-composer`）都带 `sessionId`，输入框只收自己会话的那条。
 *
 * 坑在这里：**两边的「没有会话」写法不一样**。
 * - `useSessionStore` 的空闲值是 `''`（`sessionId: string`，初始 `''`）；
 * - 画布桥用 `currentSessionKey()`，空闲时把它归一成 `'global'`，再发 `undefined`。
 *
 * 直接写 `(detail.sessionId ?? null) !== (sessionId ?? null)`，`''` 与
 * `undefined` 就成了两个不同的会话，事件被静默丢弃——画布「发到对话」没反应、
 * 也没有任何报错，只能靠 60 秒超时发现。这里统一成：空串 / `undefined` /
 * `null` / `'global'` 一律视为「没有具体会话」。
 */

/** 把事件或 prop 里的会话标识归一成同一种写法。 */
export function composerSessionKey(value: unknown): string {
  return typeof value === 'string' && value !== '' && value !== 'global' ? value : ''
}

/** 这条事件是不是发给这个输入框的。 */
export function matchesComposerSession(detailSessionId: unknown, composerSessionId: unknown): boolean {
  return composerSessionKey(detailSessionId) === composerSessionKey(composerSessionId)
}