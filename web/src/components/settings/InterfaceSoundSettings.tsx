import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import {
  playInterfaceCue, setSoundSetting, soundSettings, SOUND_SETTINGS_CHANGED, SOUND_SETTINGS_KEY,
  type InterfaceCue, type SoundPreference,
} from '@/lib/interfaceSounds'

const rows: Array<{ key: SoundPreference; label: string; description: string }> = [
  { key: 'resume', label: '恢复工作', description: '回到上次写到或读到的地方时，轻响一声。' },
  { key: 'starter', label: '模板加入草稿', description: '模板放进草稿时，轻响一声。' },
  { key: 'attention', label: '需要你处理', description: '有事等你回一句，或回复、会话和资料卡住时提醒你。声音关掉后，通知照常。' },
  { key: 'delivery', label: '前台交付音', description: '有新成果交过来时，同一批只响一声。Maxma 在后台时，用系统通知提醒你。' },
]

export function InterfaceSoundSettings() {
  const [settings, setSettings] = useState(soundSettings)
  const [message, setMessage] = useState('')
  useEffect(() => {
    const sync = () => setSettings(soundSettings())
    const onStorage = (event: StorageEvent) => { if (event.key === SOUND_SETTINGS_KEY || event.key === null) sync() }
    window.addEventListener(SOUND_SETTINGS_CHANGED, sync)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(SOUND_SETTINGS_CHANGED, sync)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  async function preview(cue: InterfaceCue) {
    const played = await playInterfaceCue(cue, true)
    setMessage(played ? '' : '暂时无法播放，可以稍后再试。')
  }

  return (
    <section className="mt-4 border-t border-[var(--nd-rule)] px-1 py-4" aria-label="提示音">
      <h3 className="text-body font-medium text-foreground">提示音</h3>
      <div className="divide-y divide-[var(--nd-rule)]">
        {rows.map(({ key, label, description }) => (
          <div key={key} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
            <div className="min-w-36 flex-1">
              <p className="text-ui">{label}</p>
              <p className="text-caption text-muted-foreground">{description}</p>
            </div>
            <Button variant="ghost" size="xs" aria-label={`试听${label}`} onClick={() => void preview(key)}>试听</Button>
            {key === 'attention' && (
              <Button variant="ghost" size="xs" onClick={() => void preview('interrupted')}>试听中断音</Button>
            )}
            <Switch checked={settings[key]} onCheckedChange={(enabled) => { setSoundSetting(key, enabled); setMessage('') }} aria-label={label} />
          </div>
        ))}
      </div>
      {message && <p role="status" className="text-caption text-muted-foreground">{message}</p>}
    </section>
  )
}
