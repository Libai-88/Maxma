import { useEffect, useState } from 'react'
import { Switch } from '@/components/ui/switch'
import { Button } from '@/components/ui/button'
import { SettingRow } from './SettingsPrimitives'
import { showToast } from '@/lib/toast'

export function CompanionSettingsRows() {
  const bridge = typeof window !== 'undefined' ? window.maxmaDesktop?.companion : undefined
  const voiceBridge = typeof window !== 'undefined' ? window.maxmaDesktop?.voice : undefined
  const [enabled, setEnabled] = useState(true)
  const [sound, setSound] = useState(() => { try { return localStorage.getItem('maxma_companion_sound') !== '0' } catch { return true } })
  const [reduced, setReduced] = useState(() => { try { return localStorage.getItem('maxma_companion_reduced_motion') === '1' } catch { return false } })
  const [hotkeyOn, setHotkeyOn] = useState(() => { try { return localStorage.getItem('maxma_ptt_hotkey') !== '0' } catch { return true } })
  const [hotkeyState, setHotkeyState] = useState<{ combo: string; hooksActive: boolean; message?: string }>({ combo: 'Ctrl+Alt+Space', hooksActive: false })

  useEffect(() => {
    let alive = true
    void bridge?.getState().then((s) => { if (alive) setEnabled(s.featureEnabled) }).catch(() => {})
    void voiceBridge?.getHotkey?.().then((r) => {
      if (!alive || !r) return
      if (r.combo) setHotkeyState({ combo: r.combo.replace(/\bctrl\b/i, 'Ctrl').replace(/\balt\b/i, 'Alt').replace(/\bspace\b/i, 'Space'), hooksActive: Boolean(r.hooksActive), message: r.message })
    }).catch(() => {})
    return () => { alive = false }
  }, [bridge, voiceBridge])

  if (!bridge) return null

  return (
    <div data-companion-settings="true" className="pt-2">
      <SettingRow
        label="桌面悬浮球"
        description="开启后托盘常驻豆包式悬浮球（默认 Alt+M 显隐），单击小球展开简洁小窗，可一键切到完整应用；关闭主窗口时缩到托盘而不退出。"
        control={
          <Switch
            checked={enabled}
            aria-label="桌面悬浮球开关"
            onCheckedChange={(checked) => {
              setEnabled(checked)
              void bridge.setEnabled(checked).then(() => {
                if (!checked) showToast('悬浮球已关闭，主窗口点 X 将正常退出应用', 'info')
              })
            }}
          />
        }
      />
      <SettingRow
        label="立即显示悬浮球"
        description="在当前屏幕右下角弹出悬浮球（也可以在对话顶栏点圆点图标或用 Alt+M）。"
        control={<Button variant="outline" size="sm" onClick={() => { void bridge.open('orb') }}>打开悬浮球</Button>}
      />
      <SettingRow
        label="「咚」放大音效"
        description="从悬浮球展开到完整应用时，在变大瞬间播放一声很轻的低频鼓点。"
        control={
          <Switch
            checked={sound}
            aria-label="悬浮球音效"
            onCheckedChange={(checked) => {
              setSound(checked)
              try { localStorage.setItem('maxma_companion_sound', checked ? '1' : '0') } catch { /* 隐私模式忽略 */ }
            }}
          />
        }
      />
      <SettingRow
        label={`按住说话（${hotkeyState.combo}）`}
        description={
          hotkeyState.hooksActive
            ? '在任何软件里按住这组键就能直接开口：松开自动把这一句送去识别，不用先开小窗。'
            : '当前用的是降级通道（按下开始、不会随松手收尾）。若这组键被其他软件占用，可在托盘菜单里改用 Alt+M。'
        }
        control={
          <Switch
            checked={hotkeyOn}
            aria-label="按住说话快捷键"
            onCheckedChange={(checked) => {
              setHotkeyOn(checked)
              try { localStorage.setItem('maxma_ptt_hotkey', checked ? '1' : '0') } catch { /* 隐私模式忽略 */ }
              void voiceBridge?.setHotkey?.({ enabled: checked, vk: 0x20, ctrl: true, alt: true }).then((r) => {
                if (!r) return
                setHotkeyState({ combo: (r.combo || 'ctrl+alt+space').replace(/\bctrl\b/i, 'Ctrl').replace(/\balt\b/i, 'Alt').replace(/\bspace\b/i, 'Space'), hooksActive: Boolean(r.hooksActive), message: r.message })
                if (!r.ok) showToast(r.message || '这个组合键没能挂上', 'warning')
                else showToast(checked ? '按住说话已启用' : '按住说话已关闭', 'info')
              }).catch(() => {})
            }}
          />
        }
      />
      <SettingRow
        label="减少悬浮球动效"
        description="开启后三态切换只用 160ms 淡入缩放，不做液滴蠕动、抖动和全屏波浪（系统开启「减少动态效果」时同样自动降级）。"
        control={
          <Switch
            checked={reduced}
            aria-label="减少悬浮球动效"
            onCheckedChange={(checked) => {
              setReduced(checked)
              try { localStorage.setItem('maxma_companion_reduced_motion', checked ? '1' : '0') } catch { /* 隐私模式忽略 */ }
            }}
          />
        }
      />
    </div>
  )
}
