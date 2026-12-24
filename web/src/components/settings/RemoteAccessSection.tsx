import { useCallback, useEffect, useState } from 'react'
import { Copy, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { getToken } from '@/api'
import { getApiBase } from '@/utils/env'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'

interface RemoteDeviceRow {
  id: string
  label: string
  scopes: string[]
  expiresAt: number
  revokedAt: number | null
}

export function RemoteAccessSection() {
  const [devices, setDevices] = useState<RemoteDeviceRow[]>([])
  const [pairingCode, setPairingCode] = useState('')
  const [expiresAt, setExpiresAt] = useState<number | null>(null)
  const [busy, setBusy] = useState<'code' | 'devices' | null>(null)
  const [message, setMessage] = useState('')

  const authHeaders = useCallback((): Record<string, string> => {
    const token = getToken()
    return token ? { 'X-Maxma-Token': token } : {}
  }, [])

  const loadDevices = useCallback(async () => {
    setBusy('devices')
    try {
      const res = await fetch(`${getApiBase()}/remote/devices`, { headers: authHeaders() })
      if (!res.ok) {
        setMessage('远程设备列表暂不可用（仅本机可管理）')
        return
      }
      const body = await res.json() as { devices?: RemoteDeviceRow[] }
      setDevices(body.devices ?? [])
    } catch {
      setMessage('远程设备列表读取失败')
    } finally {
      setBusy(null)
    }
  }, [authHeaders])

  useEffect(() => { void loadDevices() }, [loadDevices])

  const generateCode = async () => {
    setBusy('code')
    setMessage('')
    try {
      const res = await fetch(`${getApiBase()}/remote/pairing-code`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ scopes: ['runtime:read', 'runtime:write'] }),
      })
      const body = await res.json().catch(() => ({})) as { pairingCode?: string; expiresAt?: number; detail?: string }
      if (!res.ok || !body.pairingCode) {
        setMessage(body.detail ?? '生成配对码失败')
        return
      }
      setPairingCode(body.pairingCode)
      setExpiresAt(body.expiresAt ?? null)
    } catch (error) {
      setMessage(`生成配对码失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(null)
    }
  }

  const revoke = async (id: string) => {
    setMessage('')
    try {
      const res = await fetch(`${getApiBase()}/remote/devices/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: authHeaders(),
      })
      if (!res.ok) {
        setMessage('吊销失败或设备已不存在')
        return
      }
      setMessage('设备已吊销，下一请求立即失效。')
      await loadDevices()
    } catch {
      setMessage('吊销请求失败')
    }
  }

  const copyCode = async () => {
    if (!pairingCode || typeof navigator === 'undefined') return
    await navigator.clipboard?.writeText(pairingCode).catch(() => {})
    setMessage('配对码已复制，请通过安全渠道发送给受信任设备。')
  }

  return (
    <div className="settings-ops-card">
      <div className="settings-ops-head">
        <div>
          <p className="settings-ops-title">远程访问</p>
          <p className="settings-ops-desc">
            默认仅允许本机回环连接。开启 MAXMA_REMOTE_ACCESS 并配置允许主机名后，受信任设备可凭一次性配对码换取限时设备令牌。
          </p>
        </div>
      </div>
      <div className="settings-ops-actions">
        <Button variant="outline" size="sm" disabled={busy === 'code'} onClick={() => void generateCode()}>
          {busy === 'code' ? <Spinner className="size-3" /> : <Plus aria-hidden />}
          生成配对码
        </Button>
        <Button variant="ghost" size="sm" disabled={busy === 'devices'} onClick={() => void loadDevices()}>
          <RefreshCw aria-hidden />
          刷新设备
        </Button>
      </div>
      {pairingCode ? (
        <div className="settings-ops-actions">
          <code>{pairingCode}</code>
          {expiresAt ? <span className="settings-log-size">{new Date(expiresAt).toLocaleTimeString()} 前有效</span> : null}
          <Button variant="ghost" size="sm" onClick={() => void copyCode()}>
            <Copy aria-hidden />
            复制
          </Button>
        </div>
      ) : null}
      {devices.filter((item) => !item.revokedAt).map((item) => (
        <div key={item.id} className="settings-ops-actions">
          <span>{item.label}</span>
          <span className="settings-log-size">{item.scopes.join(' · ')}</span>
          <Button variant="ghost" size="sm" onClick={() => void revoke(item.id)}>
            <Trash2 aria-hidden />
            吊销
          </Button>
        </div>
      ))}
      {message ? <p className="settings-ops-receipt" role="status">{message}</p> : null}
    </div>
  )
}
