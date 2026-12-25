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

// 悬浮球：液态金属球体（CSS 径向渐变 + 顶部高光斑），不再是 72 个手绘面片的莫比乌斯带。
// 旧实现是一个灰色带子在 22s 内匀速自转，观感接近"加载图标"，且没有任何操作反馈；
// 现在球体静止，反馈只给真正需要反馈的时刻：长按蓄力（550ms 环形进度）与语音激活（外圈呼吸）。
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
        <span className="companion-orb-sheen" aria-hidden="true" />
        <span className="companion-orb-gloss" aria-hidden="true" />
        {voiceActive && <span className="companion-orb-pulse" aria-hidden="true" />}
        <svg className="companion-orb-hold-ring" viewBox="0 0 64 64" aria-hidden="true">
          <circle
            cx="32" cy="32" r="29" fill="none"
            stroke="rgba(122, 214, 255, 0.9)" strokeWidth="2" strokeLinecap="round"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={holding ? 0 : RING_CIRCUMFERENCE}
            style={{ transition: holding ? `stroke-dashoffset ${ORB_HOLD_MS}ms linear` : 'stroke-dashoffset 160ms ease-out' }}
          />
        </svg>
      </button>
    </div>
  )
}
