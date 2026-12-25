import { useRef, useState } from 'react'

export interface OrbViewProps {
  status?: 'idle' | 'listening' | 'thinking' | 'speaking'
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

// 悬浮球 = 一朵云（DEC-12）。
// 为什么不再是液态金属球：球体只有"体积"，没有"呼吸"；云是软体，边缘可以缓慢起伏，
// 语音态可以整朵亮起来，读起来是"活的"，而不是一个会闪光的按钮。
// 三块圆 + 一条底边在 goo 滤镜里融成一朵，feTurbulence 提供柔和毛边，整个 SVG 只渲染一次滤镜，
// 动效全部走 CSS transform（不重算滤镜），常驻悬浮球不会持续吃 CPU。
export function OrbView({ status = 'idle', orbAnchor = { x: 0, y: 0 }, onExpand, onMenu, onHoldLive, onDragStart, onDragMoveNative, onDragEnd }: OrbViewProps) {
  const dragRef = useRef<{ startX: number; startY: number; baseX: number; baseY: number; moved: boolean } | null>(null)
  const holdTimerRef = useRef<number | null>(null)
  const holdFiredRef = useRef(false)
  const [holding, setHolding] = useState(false)
  const voiceActive = status === 'listening' || status === 'speaking'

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
        data-holding={holding ? '1' : '0'}
        data-orb-status={status}
        aria-label="Maxma 悬浮球"
        title="Maxma 悬浮球：单击展开小窗，长按直接说话，拖动换位，右键打开菜单"
        className="companion-orb-button"
        style={{ width: 64, height: 64 }}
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
        <span className="companion-cloud" aria-hidden="true">
          <svg viewBox="0 0 72 72" className="companion-cloud-svg" focusable="false">
            <defs>
              {/* goo：模糊 → 拉高 alpha 对比，三块形状的边会互相"粘"成一朵，而不是三个圆 */}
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
              {/* 云体不是纯白：顶部偏暖、底部收进一点青，深色桌面上才有"受光"的方向 */}
              <radialGradient id="companion-cloud-fill" cx="38%" cy="26%" r="82%">
                <stop offset="0%" stopColor="var(--orb-cloud-hi)" stopOpacity="0.98" />
                <stop offset="52%" stopColor="var(--orb-cloud-mid)" stopOpacity="0.94" />
                <stop offset="100%" stopColor="var(--orb-cloud-low)" stopOpacity="0.9" />
              </radialGradient>
            </defs>
            <g filter="url(#companion-cloud-goo)" fill="url(#companion-cloud-fill)">
              <circle cx="28" cy="38" r="12.5" />
              <circle cx="41" cy="31" r="14.5" />
              <circle cx="52" cy="38" r="10.5" />
              <rect x="17" y="36" width="38" height="14" rx="7" />
            </g>
          </svg>
          <span className="companion-cloud-sheen" aria-hidden="true" />
        </span>
        <span className="companion-orb-gloss" aria-hidden="true" />
        {voiceActive && <span className="companion-cloud-wave" aria-hidden="true" />}
        {voiceActive && <span className="companion-cloud-wave companion-cloud-wave-delay" aria-hidden="true" />}
        <svg className="companion-orb-hold-ring" viewBox="0 0 64 64" aria-hidden="true">
          <circle
            cx="32" cy="32" r="29" fill="none"
            stroke="var(--orb-ring)" strokeWidth="2" strokeLinecap="round"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={holding ? 0 : RING_CIRCUMFERENCE}
            style={{ transition: holding ? `stroke-dashoffset ${ORB_HOLD_MS}ms linear` : 'stroke-dashoffset 160ms ease-out' }}
          />
        </svg>
      </button>
    </div>
  )
}
