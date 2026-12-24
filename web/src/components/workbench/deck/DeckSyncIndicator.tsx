import { useState } from 'react'
import type { DeckSyncStatus } from './deckSync'

export function DeckSyncIndicator({ status, acceptRemote, setError }: {
  status: DeckSyncStatus
  acceptRemote: () => Promise<boolean>
  setError: (message: string) => void
}) {
  const [recovering, setRecovering] = useState(false)

  function recover() {
    if (!window.confirm('要放弃当前演示文稿中尚未同步的本地修改，并载入服务器版本吗？')) return
    setRecovering(true)
    setError('')
    void acceptRemote().catch(() => false).then((accepted) => {
      if (!accepted) setError('未能载入服务器版本，本地修改未被丢弃。')
    }).finally(() => setRecovering(false))
  }

  return (
    <>
      <span role="status" className="shrink-0 text-micro text-muted-foreground empty:absolute">
        {status === 'pending' ? '待同步' : status === 'conflict' ? '同步冲突' : null}
      </span>
      {status === 'conflict' && (
        <button
          type="button"
          disabled={recovering}
          className="shrink-0 text-micro text-link underline disabled:opacity-50"
          onClick={recover}
        >
          {recovering ? '正在载入…' : '使用服务器版本'}
        </button>
      )}
    </>
  )
}
