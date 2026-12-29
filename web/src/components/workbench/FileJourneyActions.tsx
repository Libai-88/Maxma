import { useState } from 'react'
import { ArrowLeft, LibraryBig } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { saveWorkspaceEntryToLibrary, workspaceAssetSourceKey } from '@/lib/assetActions'
import { usePluginRegistryState } from '@/lib/pluginRegistry'
import { useAssetStore } from '@/stores/assets'
import { showFileJourney, useFileJourney, type FileJourney } from '@/stores/fileJourney'
import { useSessionStore } from '@/stores/session'

export function FileJourneyActions({ sessionId }: { sessionId?: string }) {
  const journey = useFileJourney((state) => state.journey?.sessionId === sessionId && state.journey?.destination === 'chat' ? state.journey : null)
  return journey && <ChatFileActions key={`${journey.sessionId}:${journey.root.id}:${journey.file.path}`} journey={journey} />
}

function ChatFileActions({ journey }: { journey: FileJourney }) {
  const { disabledPanes } = usePluginRegistryState()
  const sourceKey = workspaceAssetSourceKey(journey.root.id, journey.file.path)
  const saved = useAssetStore((state) => state.items.some((item) => item.sourceKey === sourceKey))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function openMaterials() {
    setSaving(true)
    setError('')
    try {
      await useAssetStore.getState().load()
      if (!useAssetStore.getState().items.some((item) => item.sourceKey === sourceKey)) {
        await saveWorkspaceEntryToLibrary(journey.root, journey.file)
      }
      if (useFileJourney.getState().journey === journey && useSessionStore.getState().sessionId === journey.sessionId) {
        showFileJourney({ ...journey, destination: 'materials' })
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div data-chat-file-journey className="mb-2 flex flex-wrap items-center gap-1 rounded-md border border-border px-2 py-1">
      <span className="min-w-0 flex-1 truncate text-caption text-muted-foreground" title={journey.file.name}>
        来源文件 · {journey.file.name}
      </span>
      <Button variant="ghost" size="xs" onClick={() => showFileJourney({ ...journey, destination: 'files' })}>
        <ArrowLeft aria-hidden />返回文件
      </Button>
      {!disabledPanes.includes('materials') && (
        <Button variant="outline" size="xs" disabled={saving} onClick={() => void openMaterials()}>
          <LibraryBig aria-hidden />{saving ? '正在打开资料…' : saved ? '查看资料' : '收藏到资料'}
        </Button>
      )}
      {error && <span role="alert" className="basis-full text-caption text-destructive">{error}</span>}
    </div>
  )
}
