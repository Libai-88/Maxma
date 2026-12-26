/**
 * 动效与交互回归守卫。
 * 锁住本轮建立的机制：自定义浮层统一走 Presence、工作台切换/拖拽走本地预览、
 * 窄窗抽屉与内容切换有明确动效，并且减少动态效果时全局兜底。
 */
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')
const failures = []
const require = (label, condition) => {
  if (!condition) failures.push(label)
}

const motionCss = read('src/motion.css')
for (const token of [
  '.motion-presence',
  '.motion-presence[data-presence-state="closed"]',
  '.motion-presence-pop',
  '.motion-presence-drawer-left',
  '.motion-presence-drawer-right',
  '.workbench-pane-enter',
  '.workbench-sheet-in',
  '.content-swap-in',
  '.turn-enter',
  '.trace-icon-enter',
]) {
  require(`motion.css 缺少 ${token}`, motionCss.includes(token))
}

const indexCss = read('src/index.css')
require('index.css 缺少 prefers-reduced-motion 全局降级', /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*animation:\s*none\s*!important/.test(indexCss))

const overlays = [
  ['src/components/layout/SessionDrawer.tsx', '会话抽屉'],
  ['src/components/layout/GlobalCommandPalette.tsx', '全局命令面板'],
  ['src/components/workbench/WorkbenchOverlays.tsx', '工作台浮层'],
  ['src/components/workbench/design/CanvasCardsDrawer.tsx', '画布资料抽屉'],
  ['src/components/chat/ConversationRoute.tsx', '对话航迹面板'],
]
for (const [rel, label] of overlays) {
  const src = read(rel)
  require(`${label} 未接入 usePresence`, src.includes('usePresence'))
  require(`${label} 缺少 data-presence-state`, src.includes('data-presence-state'))
}

const shell = read('src/components/workbench/WorkbenchPaneShell.tsx')
require('工作台面板缺少浮出/停靠 FLIP', shell.includes('el.animate(') && shell.includes('wasFloatingRef'))
require('工作台面板缺少拖拽本地预览', shell.includes('pendingRectRef') && shell.includes('onFloatingPreview'))
require('工作台面板缺少切换入场', shell.includes('workbench-pane-enter'))

const host = read('src/components/workbench/WorkbenchHost.tsx')
require('工作台宽度拖拽未做 rAF 合并', host.includes('resizeFrameRef') && host.includes('pendingWidthRef'))
require('工作台懒加载未使用骨架占位', host.includes('WorkbenchPaneSkeleton'))
require('工作台窄窗未接入滑入过渡', host.includes('workbench-sheet-in'))

const deckStage = read('src/components/workbench/deck/DeckStage.tsx')
require('演示舞台拖拽未使用本地预览', deckStage.includes('previewFrameRef') && deckStage.includes('schedulePreview'))
require('演示舞台拖拽仍在逐帧写历史', !deckStage.includes('onBeginHistory'))

const splitFrame = read('src/components/workbench/SplitFrame.tsx')
require('分栏拖拽未做 rAF 合并', splitFrame.includes('pendingRef') && splitFrame.includes('frameRef'))

const sidebar = read('src/components/layout/Sidebar.tsx')
const dialog = read('src/components/ui/dialog.tsx')
require('移动端导航抽屉未使用左侧滑入', sidebar.includes('motionVariant="drawer-left"') && dialog.includes('slide-in-from-left-8'))

const filePreview = read('src/components/workbench/FilePreview.tsx')
require('文件预览缺少内容切换过渡', filePreview.includes('content-swap-in'))
require('文件预览加载态未做延迟显示', filePreview.includes('useDelayedFlag'))

// tw-animate-css 的 exit keyframes 没有显式 0% 帧：若同挂 data-closed:opacity-0，会把隐式起点压成 0 导致关闭淡出失效（0→0）并残留隐形遮挡。
for (const f of ['dialog.tsx', 'alert-dialog.tsx', 'popover.tsx', 'tooltip.tsx', 'dropdown-menu.tsx']) {
  const src = read(`src/components/ui/${f}`)
  require(`${f} 不得将 data-closed:opacity-0 与 fade-out 同挂导致关闭淡出起点为 0`, !src.includes('data-closed:opacity-0'))
}

if (failures.length > 0) {
  console.error(`✗ 动效守卫失败（${failures.length} 项）：`)
  for (const item of failures) console.error(`  - ${item}`)
  process.exit(1)
}
console.log(`✓ 动效守卫通过：${overlays.length} 个浮层接入 Presence，工作台/拖拽/窄窗/内容切换机制齐备`)
