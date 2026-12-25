import { useRef, useState } from 'react'
import type { CSSProperties } from 'react'

export interface OrbViewProps {
  status?: 'idle' | 'listening' | 'thinking' | 'speaking'
  /** 实时麦克风声压（0..1，来自 voice-service 的 level 事件，100ms 一条）。驱动云体缩放、光晕与波纹速度。 */
  level?: number
  orbAnchor?: { x: number; y: number }
  onExpand: () => void
  onMenu: () => void
  /** 长按直达实时语音：不经过小窗再点按钮，按住 550ms 直接开口说话。 */
  onHoldLive?: () => void
  onDragStart?: () => void
  onDragMoveNative?: (screenX: number, screenY: number) => void
  onDragEnd?: (screenX: number, screenY: number, moved: boolean) => void
}

/** 长按多久直接开麦；与蓄力环的 CSS 过渡时长必须一致，否则环走完了还没触发。 */
export const ORB_HOLD_MS = 550

// 悬浮球 = 一朵有体积的云（v2.8.27 重做，参考 assistant-ui VoiceOrb 的「声压驱动」思路，纯 CSS + 静态 SVG 滤镜）：
// - 三层云体叠出体积：受光面（珠光渐变）→ 底部冷色暗面 → 语音态青色点亮层（透明度过渡），
// - 高光/反光/青色环境光全部是静态元素，动效只走 CSS transform / opacity，常驻不吃 CPU；
// - 麦克风声压通过 --orb-level 注入：云体随说话鼓起、光晕与底部波纹跟着放大，不再只有"开/关"两档。
export function OrbView({
  status = 'idle',
  level = 0,
  orbAnchor = { x: 0, y: 0 },
  onExpand,
  onMenu,
  onHoldLive,
  onDragStart,
  onDragMoveNative,
  onDragEnd,
}: OrbViewProps) {
  const dragRef = useRef<{ startX: number; startY: number; baseX: number; baseY: number; moved: boolean } | null>(null)
  const holdTimerRef = useRef<number | null>(null)
  const holdFiredRef = useRef(false)
  const [holding, setHolding] = useState(false)
  const voiceActive = status === 'listening' || status === 'speaking'
  const speaking = status === 'speaking'
  const lvl = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0))

  const cancelHold = () => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current)
      holdTimerRef.current = null
    }
    setHolding(false)
  }

  // 半径 29 的周长：蓄力环用 stroke-dashoffset 从满到空，视觉上"绕一圈就开麦"。
  const RING_CIRCUMFERENCE = 2 * Math.PI * 29

  return (
    <div className="relative flex select-none items-center justify-center" style={{ width: 72, height: 72 }}>
      <button
        type="button"
        data-companion-hitbox="orb"
        data-voice-active={voiceActive ? '1' : '0'}
        data-speaking={speaking ? '1' : '0'}
        data-holding={holding ? '1' : '0'}
        data-orb-status={status}
        aria-label="Maxma 悬浮球"
        title="Maxma 悬浮球：单击展开小窗，长按直接说话，拖动换位，右键打开菜单"
        className="companion-orb-button"
        style={{ width: 64, height: 64, ['--orb-level' as string]: lvl.toFixed(3) } as CSSProperties}
        onContextMenu={(e) => { e.preventDefault(); onMenu() }}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.currentTarget.setPointerCapture(e.pointerId)
          dragRef.current = { startX: e.screenX, startY: e.screenY, baseX: orbAnchor.x, baseY: orbAnchor.y, moved: false }
          holdFiredRef.current = false
          onDragStart?.()
          // 长按直达实时语音：单击仍是展开小窗，按住在原地不动才触发，一移动就取消。
          if (onHoldLive) {
            setHolding(true)
            holdTimerRef.current = window.setTimeout(() => {
              holdTimerRef.current = null
              holdFiredRef.current = true
              setHolding(false)
              onHoldLive()
            }, ORB_HOLD_MS)
          }
        }}
        onPointerMove={(e) => {
          const d = dragRef.current
          if (!d) return
          const dx = e.screenX - d.startX
          const dy = e.screenY - d.startY
          if (!d.moved && Math.hypot(dx, dy) > 5) {
            d.moved = true
            cancelHold()
          }
          if (d.moved) onDragMoveNative?.(d.baseX + dx, d.baseY + dy)
        }}
        onPointerCancel={() => {
          cancelHold()
          dragRef.current = null
        }}
        onPointerUp={(e) => {
          const d = dragRef.current
          dragRef.current = null
          cancelHold()
          try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* 已释放 */ }
          if (!d) return
          const dx = e.screenX - d.startX
          const dy = e.screenY - d.startY
          if (holdFiredRef.current) { holdFiredRef.current = false; return }
          if (d.moved) onDragEnd?.(d.baseX + dx, d.baseY + dy, true)
          else onExpand()
        }}
      >
        <span className="companion-orb-aura" aria-hidden="true" />
        <span className="companion-cloud" aria-hidden="true">
          <span className="companion-cloud-breathe">
            <svg viewBox="11 11 52 42" className="companion-cloud-svg" focusable="false">
              <defs>
                {/* goo：模糊 → 拉高 alpha 对比，四块形状的边会互相"粘"成一朵，而不是几个圆 */}
                <filter id="companion-cloud-goo" x="-30%" y="-30%" width="160%" height="160%">
                  <feGaussianBlur in="SourceGraphic" stdDeviation="3.6" result="blur" />
                  <feColorMatrix
                    in="blur"
                    mode="matrix"
                    values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9"
                    result="goo"
                  />
                  {/* 柔边：只在大轮廓外侧做一点噪声位移，云边不是数学圆 */}
                  <feTurbulence type="fractalNoise" baseFrequency="0.032" numOctaves="2" seed="11" result="noise" />
                  <feDisplacementMap in="goo" in2="noise" scale="2.4" xChannelSelector="R" yChannelSelector="G" result="soft" />
                  <feColorMatrix in="soft" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 24 -10" />
                </filter>
                <filter id="companion-cloud-soft" x="-40%" y="-40%" width="180%" height="180%">
                  <feGaussianBlur stdDeviation="2.1" />
                </filter>
                {/* 受光面：左上珠光 → 中部暖白 → 右下收进冷灰蓝，深色桌面上有明确的受光方向 */}
                <radialGradient id="companion-cloud-fill" cx="34%" cy="24%" r="88%">
                  <stop offset="0%" stopColor="var(--orb-cloud-hi)" />
                  <stop offset="46%" stopColor="var(--orb-cloud-mid)" />
                  <stop offset="100%" stopColor="var(--orb-cloud-low)" />
                </radialGradient>
                {/* 暗面：只在云体底部加一层冷色，让云"沉"下去有厚度 */}
                <linearGradient id="companion-cloud-shade" x1="0" y1="0.35" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--orb-cloud-shade-clear)" />
                  <stop offset="58%" stopColor="var(--orb-cloud-shade-soft)" />
                  <stop offset="100%" stopColor="var(--orb-cloud-shade-deep)" />
                </linearGradient>
                {/* 语音态点亮层：从顶部月白过渡到云底青色，和声波、光晕同一色相 */}
                <radialGradient id="companion-cloud-tint" cx="42%" cy="22%" r="92%">
                  <stop offset="0%" stopColor="var(--orb-cloud-tint-hi)" />
                  <stop offset="58%" stopColor="var(--orb-cloud-tint-mid)" />
                  <stop offset="100%" stopColor="var(--orb-cloud-tint-low)" />
                </radialGradient>
              </defs>
              {/* 同一组形状画三遍：受光面 / 暗面 / 语音点亮层；形状走 goo 融成一朵 */}
              <g className="companion-cloud-layer companion-cloud-base" filter="url(#companion-cloud-goo)" fill="url(#companion-cloud-fill)">
                <circle cx="26" cy="37" r="12.5" />
                <circle cx="39.5" cy="29.5" r="14.8" />
                <circle cx="52" cy="37" r="11" />
                <rect x="14.5" y="36" width="44" height="14.5" rx="7.25" />
              </g>
              <g className="companion-cloud-layer companion-cloud-shading" filter="url(#companion-cloud-goo)" fill="url(#companion-cloud-shade)">
                <circle cx="26" cy="37" r="12.5" />
                <circle cx="39.5" cy="29.5" r="14.8" />
                <circle cx="52" cy="37" r="11" />
                <rect x="14.5" y="36" width="44" height="14.5" rx="7.25" />
              </g>
              <g className="companion-cloud-layer companion-cloud-tint" filter="url(#companion-cloud-goo)" fill="url(#companion-cloud-tint)">
                <circle cx="26" cy="37" r="12.5" />
                <circle cx="39.5" cy="29.5" r="14.8" />
                <circle cx="52" cy="37" r="11" />
                <rect x="14.5" y="36" width="44" height="14.5" rx="7.25" />
              </g>
              {/* 高光：左上大云团上的一抹椭圆反光 + 右侧小云团上的高光点（都在云体内部，不越界）。
                  旋转放在外层 <g> 上，椭圆自己的 CSS transform 只做轻微游移，不会把旋转覆盖掉。 */}
              <g transform="rotate(-22 34 24.5)">
                <ellipse className="companion-cloud-hi" cx="34" cy="24.5" rx="9.5" ry="4.2" fill="var(--orb-cloud-specular)" filter="url(#companion-cloud-soft)" />
              </g>
              <g transform="rotate(18 49.5 31)">
                <ellipse className="companion-cloud-hi companion-cloud-hi-soft" cx="49.5" cy="31" rx="4.4" ry="2.2" fill="var(--orb-cloud-specular)" filter="url(#companion-cloud-soft)" />
              </g>
            </svg>
          </span>
          <span className="companion-cloud-sheen" aria-hidden="true" />
          <span className="companion-cloud-wisp companion-cloud-wisp-a" aria-hidden="true" />
          <span className="companion-cloud-wisp companion-cloud-wisp-b" aria-hidden="true" />
        </span>
        <span className="companion-orb-gloss" aria-hidden="true" />
        {voiceActive && <span className="companion-cloud-wave" aria-hidden="true" />}
        {voiceActive && <span className="companion-cloud-wave companion-cloud-wave-mid" aria-hidden="true" />}
        {voiceActive && <span className="companion-cloud-wave companion-cloud-wave-delay" aria-hidden="true" />}
        <svg className="companion-orb-hold-ring" viewBox="0 0 64 64" aria-hidden="true">
          <circle
            cx="32" cy="32" r="29" fill="none"
            stroke="var(--orb-ring)" strokeWidth="2.2" strokeLinecap="round"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={holding ? 0 : RING_CIRCUMFERENCE}
            style={{ transition: holding ? `stroke-dashoffset ${ORB_HOLD_MS}ms linear` : 'stroke-dashoffset 160ms ease-out' }}
          />
        </svg>
      </button>
    </div>
  )
}