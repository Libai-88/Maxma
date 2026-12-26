import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { confirmAction } from '@/components/common/ConfirmDialog'
import type { PortableBackupPreview } from '@/types/desktop'

export function PortableBackupSection() {
  const bridge = window.maxmaDesktop?.backup
  const [credentials, setCredentials] = useState(false)
  const [busy, setBusy] = useState('')
  const [preview, setPreview] = useState<PortableBackupPreview | null>(null)
  const [notice, setNotice] = useState(() => {
    try { return sessionStorage.getItem('maxma.backup.restore-receipt') ?? '' } catch { return '' }
  })
  const [error, setError] = useState('')
  if (!bridge) return null

  async function perform(label: string, run: () => Promise<void>) {
    setBusy(label)
    setNotice('')
    setError('')
    try { await run() } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
    finally { setBusy('') }
  }

  return (
    <section className="settings-ops-card" aria-label="备份与迁移">
      <div className="settings-ops-head">
        <div>
          <p className="settings-ops-title">备份与迁移</p>
          <p className="settings-ops-desc">将会话、记忆、设置、画布、演示文稿和 Cowork 任务保存为本地备份文件夹。</p>
        </div>
      </div>
      <label className="flex items-center gap-2 text-ui">
        <input type="checkbox" checked={credentials} disabled={Boolean(busy)} onChange={(event) => setCredentials(event.target.checked)} />
        包含模型渠道及凭据
      </label>
      {credentials && <p className="settings-ops-desc">备份会携带模型密钥和解密所需文件，请放在私密位置。</p>}
      <div className="settings-ops-actions">
        <Button variant="outline" size="sm" disabled={Boolean(busy)} onClick={() => void perform('正在创建备份…', async () => {
          const { capturePortableBrowserState } = await import('@/lib/portableBackupStorage')
          const result = await bridge.export({ includeCredentials: credentials, browserState: await capturePortableBrowserState() })
          if (result) setNotice(`已备份 ${result.files} 个文件 · ${result.path}`)
        })}>创建备份</Button>
        <Button variant="outline" size="sm" disabled={Boolean(busy || preview)} onClick={() => void perform('正在校验备份…', async () => {
          setPreview(await bridge.inspect())
        })}>选择备份</Button>
      </div>
      {preview && (
        <div className="grid gap-2">
          <p className="text-ui">{new Date(preview.createdAt).toLocaleString()} · Maxma {preview.version} · {preview.files} 个文件</p>
          <p className="settings-ops-desc">{preview.credentials ? '包含模型渠道及凭据。' : '模型渠道与凭据沿用本机配置。'} 恢复的定时任务需要重新启用。</p>
          <div className="settings-ops-actions">
            <Button size="sm" variant="destructive" disabled={Boolean(busy)} onClick={() => void perform('正在恢复…', async () => {
              const confirmed = await confirmAction({
                title: '恢复 Maxma 备份',
                message: '将覆盖备份涵盖的数据并重启应用。恢复前的数据会单独保存。',
                danger: true,
                confirmText: '恢复并重启',
              })
              if (confirmed) {
                const { capturePortableBrowserState } = await import('@/lib/portableBackupStorage')
                await bridge.restore(preview.id, await capturePortableBrowserState())
              }
            })}>恢复并重启</Button>
            <Button size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => void perform('正在取消…', async () => {
              await bridge.discard(preview.id)
              setPreview(null)
            })}>取消</Button>
          </div>
        </div>
      )}
      {(busy || notice) && <p role="status" className="settings-ops-desc break-all">{busy || notice}</p>}
      {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
    </section>
  )
}
