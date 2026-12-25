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

// 由莫比乌斯带参数方程 x=(R+v cos(u/2))cos(u), z=v sin(u/2) 离线生成：倾斜投影、深度排序、双面银灰金属光照。
// 面片外接半径 27.2/64（最大边界距球心严格受限），绕中心 50% 50% 旋转 360° 不会戳出或偏心。
export function OrbView({ status = 'idle', orbAnchor = { x: 0, y: 0 }, onExpand, onMenu, onHoldLive, onDragStart, onDragMoveNative, onDragEnd }: OrbViewProps) {
  const dragRef = useRef<{ startX: number; startY: number; baseX: number; baseY: number; moved: boolean } | null>(null)
  const holdTimerRef = useRef<number | null>(null)
  const holdFiredRef = useRef(false)
  const [holding, setHolding] = useState(false)

  const cancelHold = () => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current)
      holdTimerRef.current = null
    }
    setHolding(false)
  }

  return (
    <div className="relative flex select-none items-center justify-center" style={{ width: 72, height: 72 }}>
      <button
        type="button"
        data-companion-hitbox="orb"
        data-voice-active={status === 'listening' || status === 'speaking' ? '1' : '0'}
        data-holding={holding ? '1' : '0'}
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
          // 长按 550ms 直达实时语音：单击仍是展开小窗，按住在原地不动才触发，一移动就取消。
          if (onHoldLive) {
            setHolding(true)
            holdTimerRef.current = window.setTimeout(() => {
              holdTimerRef.current = null
              holdFiredRef.current = true
              setHolding(false)
              onHoldLive()
            }, 550)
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
        <div className="companion-mobius-shadow" aria-hidden="true">
          <svg className="companion-mobius-svg" viewBox="0 0 64 64" width="52" height="52" aria-hidden="true">
            
              <polygon key={0} className="mob-shade-3" points="28.19,45.74 29.36,49.26 30.75,48.67 30.66,45.91" />
              <polygon key={1} className="mob-shade-3" points="30.52,45.91 30.67,48.71 31.98,48.03 33.03,45.92" />
              <polygon key={2} className="mob-shade-3" points="25.92,45.42 27.98,49.74 29.44,49.23 28.33,45.75" />
              <polygon key={3} className="mob-shade-3" points="32.88,45.92 31.91,48.07 33.14,47.32 35.41,45.78" />
              <polygon key={4} className="mob-shade-3" points="23.72,44.96 26.54,50.11 28.06,49.71 26.05,45.44" />
              <polygon key={5} className="mob-shade-3" points="35.27,45.79 33.08,47.36 34.22,46.54 37.79,45.48" />
              <polygon key={6} className="mob-shade-3" points="21.63,44.37 25.05,50.39 26.63,50.09 23.85,44.99" />
              <polygon key={7} className="mob-shade-3" points="37.65,45.50 34.16,46.59 35.21,45.71 40.13,45.02" />
              <polygon key={8} className="mob-shade-3" points="19.64,43.66 23.53,50.56 25.14,50.38 21.75,44.41" />
              <polygon key={9} className="mob-shade-7" points="40.00,45.05 35.15,45.76 36.10,44.82 42.43,44.41" />
              <polygon key={10} className="mob-shade-3" points="17.79,42.83 21.98,50.62 23.62,50.55 19.76,43.70" />
              <polygon key={11} className="mob-shade-7" points="42.29,44.45 36.05,44.88 36.91,43.90 44.65,43.66" />
              <polygon key={12} className="mob-shade-3" points="16.07,41.89 20.42,50.56 22.08,50.62 17.89,42.88" />
              <polygon key={13} className="mob-shade-7" points="44.52,43.71 36.87,43.96 37.63,42.94 46.77,42.76" />
              <polygon key={14} className="mob-shade-3" points="14.51,40.87 18.86,50.38 20.52,50.57 16.17,41.95" />
              <polygon key={15} className="mob-shade-7" points="46.64,42.82 37.59,43.00 38.25,41.96 48.77,41.73" />
              <polygon key={16} className="mob-shade-3" points="13.11,39.76 17.32,50.07 18.95,50.39 14.60,40.93" />
              <polygon key={17} className="mob-shade-7" points="48.65,41.80 38.22,42.02 38.78,40.95 50.63,40.58" />
              <polygon key={18} className="mob-shade-3" points="11.88,38.59 15.80,49.64 17.41,50.09 13.19,39.83" />
              <polygon key={19} className="mob-shade-7" points="50.52,40.65 38.76,41.01 39.23,39.92 52.33,39.31" />
              <polygon key={20} className="mob-shade-3" points="10.82,37.36 14.33,49.08 15.89,49.67 11.95,38.66" />
              <polygon key={21} className="mob-shade-8" points="52.23,39.39 39.20,39.99 39.58,38.89 53.85,37.93" />
              <polygon key={22} className="mob-shade-3" points="9.94,36.09 12.92,48.39 14.42,49.11 10.88,37.44" />
              <polygon key={23} className="mob-shade-8" points="53.77,38.02 39.57,38.95 39.85,37.85 55.18,36.47" />
              <polygon key={24} className="mob-shade-3" points="9.25,34.80 11.59,47.57 13.01,48.43 9.99,36.17" />
              <polygon key={25} className="mob-shade-8" points="55.11,36.56 39.84,37.91 40.04,36.80 56.30,34.94" />
              <polygon key={26} className="mob-shade-3" points="8.73,33.49 10.36,46.64 11.67,47.63 9.28,34.88" />
              <polygon key={27} className="mob-shade-8" points="56.24,35.03 40.03,36.87 40.15,35.76 57.19,33.34" />
              <polygon key={28} className="mob-shade-3" points="8.38,32.18 9.23,45.58 10.43,46.70 8.75,33.57" />
              <polygon key={29} className="mob-shade-9" points="57.15,33.44 40.15,35.82 40.18,34.72 57.86,31.71" />
              <polygon key={30} className="mob-shade-3" points="8.21,30.88 8.22,44.41 9.29,45.65 8.40,32.26" />
              <polygon key={31} className="mob-shade-9" points="57.83,31.81 40.18,34.79 40.13,33.70 58.28,30.05" />
              <polygon key={32} className="mob-shade-3" points="8.21,29.60 7.36,43.14 8.28,44.48 8.22,30.96" />
              <polygon key={33} className="mob-shade-9" points="58.26,30.15 40.14,33.76 40.02,32.68 58.46,28.38" />
              <polygon key={34} className="mob-shade-3" points="8.37,28.36 6.65,41.76 7.41,43.22 8.21,29.68" />
              <polygon key={35} className="mob-shade-10" points="58.46,28.48 40.03,32.74 39.83,31.68 58.39,26.72" />
              <polygon key={36} className="mob-shade-6" points="8.68,27.16 6.10,40.30 6.68,41.85 8.35,28.43" />
              <polygon key={37} className="mob-shade-10" points="58.40,26.82 39.84,31.74 39.57,30.69 58.07,25.10" />
              <polygon key={38} className="mob-shade-5" points="9.13,26.02 5.73,38.76 6.13,40.39 8.65,27.23" />
              <polygon key={39} className="mob-shade-10" points="58.10,25.19 39.59,30.75 39.25,29.73 57.50,23.51" />
              <polygon key={40} className="mob-shade-5" points="9.71,24.94 5.54,37.15 5.74,38.85 9.10,26.09" />
              <polygon key={41} className="mob-shade-10" points="57.54,23.61 39.27,29.79 38.87,28.78 56.69,22.00" />
              <polygon key={42} className="mob-shade-4" points="10.42,23.93 5.55,35.49 5.55,37.25 9.67,25.00" />
              <polygon key={43} className="mob-shade-10" points="56.75,22.08 38.89,28.84 38.42,27.86 55.65,20.56" />
              <polygon key={44} className="mob-shade-4" points="11.23,23.00 5.76,33.79 5.54,35.59 10.37,23.99" />
              <polygon key={45} className="mob-shade-23" points="38.45,27.92 55.72,20.64 54.39,19.21 37.92,26.97" />
              <polygon key={46} className="mob-shade-3" points="12.14,22.14 6.17,32.07 5.74,33.90 11.18,23.05" />
              <polygon key={47} className="mob-shade-23" points="37.95,27.02 54.47,19.29 52.91,17.98 37.35,26.10" />
              <polygon key={48} className="mob-shade-3" points="13.14,21.38 6.79,30.34 6.14,32.17 12.09,22.19" />
              <polygon key={49} className="mob-shade-23" points="37.39,26.15 53.00,18.05 51.23,16.87 36.73,25.26" />
              <polygon key={50} className="mob-shade-3" points="14.21,20.70 7.61,28.61 6.74,30.44 13.08,21.42" />
              <polygon key={51} className="mob-shade-23" points="36.77,25.31 51.34,16.93 49.37,15.90 36.05,24.46" />
              <polygon key={52} className="mob-shade-3" points="15.34,20.12 8.64,26.90 7.56,28.71 14.14,20.74" />
              <polygon key={53} className="mob-shade-21" points="36.09,24.51 49.49,15.95 47.35,15.07 35.31,23.69" />
              <polygon key={54} className="mob-shade-3" points="16.51,19.63 9.87,25.24 8.58,27.01 15.27,20.15" />
              <polygon key={55} className="mob-shade-19" points="35.35,23.74 47.48,15.11 45.19,14.40 34.51,22.96" />
              <polygon key={56} className="mob-shade-3" points="17.73,19.24 11.30,23.62 9.79,25.34 16.44,19.66" />
              <polygon key={57} className="mob-shade-17" points="34.56,23.01 45.32,14.43 42.91,13.89 33.66,22.28" />
              <polygon key={58} className="mob-shade-3" points="18.97,18.94 12.90,22.08 11.21,23.72 17.66,19.26" />
              <polygon key={59} className="mob-shade-16" points="33.72,22.32 43.05,13.91 40.53,13.55 32.76,21.64" />
              <polygon key={60} className="mob-shade-3" points="20.23,18.73 14.68,20.62 12.80,22.17 18.90,18.95" />
              <polygon key={61} className="mob-shade-16" points="32.82,21.67 40.67,13.56 38.07,13.38 31.81,21.05" />
              <polygon key={62} className="mob-shade-3" points="21.49,18.61 16.62,19.27 14.57,20.71 20.15,18.74" />
              <polygon key={63} className="mob-shade-15" points="31.87,21.08 38.22,13.39 35.56,13.39 30.80,20.51" />
              <polygon key={64} className="mob-shade-10" points="22.75,18.58 18.71,18.02 16.50,19.34 21.41,18.61" />
              <polygon key={65} className="mob-shade-15" points="30.87,20.54 35.71,13.38 33.03,13.57 29.75,20.03" />
              <polygon key={66} className="mob-shade-11" points="23.99,18.63 20.92,16.90 18.58,18.09 22.67,18.58" />
              <polygon key={67} className="mob-shade-14" points="29.82,20.05 33.18,13.56 30.49,13.93 28.66,19.61" />
              <polygon key={68} className="mob-shade-12" points="25.22,18.77 23.24,15.92 20.78,16.97 23.92,18.63" />
              <polygon key={69} className="mob-shade-14" points="28.73,19.63 30.64,13.90 27.97,14.45 27.52,19.25" />
              <polygon key={70} className="mob-shade-12" points="26.42,18.98 25.65,15.09 23.10,15.98 25.15,18.76" />
              <polygon key={71} className="mob-shade-13" points="27.59,19.27 28.12,14.41 25.50,15.13 26.35,18.97" />
          </svg>
        </div>
      </button>
    </div>
  )
}
