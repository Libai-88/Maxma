/**
 * 全站一套的交互类名。
 *
 * 之前 focus ring 有三种写法（`ring-3`、`ring-2 ring-ring/60`、干脆没有），
 * 键盘走一遍能看到焦点在跳。这里收成一套：2px 环、55% 的 ring 色、不偏移
 * （玻璃面上 offset 会画出一条缝）。
 *
 * 时长与曲线来自 `solid-glass.css` 的 `--motion-*` 与 `--ease-*`：
 * 只换颜色 → `fast`；要位移或改尺寸 → `base` + quint 曲线。
 */
export const focusRing = "outline-none focus-visible:ring-2 focus-visible:ring-ring/55"

/**
 * 同一套环，画在元素内侧。
 * 给被 `overflow-x-auto` 夹住的元素用——会话标签条就是：外侧环会被滚动容器裁掉，
 * 键盘走过去只剩一条边亮。inset 环不会被裁，颜色与粗细仍与 `focusRing` 一致。
 */
export const focusRingInset = "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/55"

/** 只变颜色/背景的过渡（hover、选中态）。 */
export const interactive = "transition-colors duration-fast ease-standard"
