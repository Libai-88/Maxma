import { useState } from 'react'
import { LibraryBig } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { saveWorkspaceEntryToLibrary, workspaceAssetSourceKey } from '@/lib/assetActions'
import { usePluginRegistryState } from '@/lib/pluginRegistry'
import { useAssetStore } from '@/stores/assets'
import { showFileJourney, useFileJourney, type FileJourney } from '@/stores/fileJourney'
import { useSessionStore } from '@/stores/session'
import { FileSourceSlip, ReturnToOriginal } from './FileSourceSlip'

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
    <FileSourceSlip
      data-chat-file-journey
      className="mb-2"
      journey={journey}
      label="来自原件"
      actions={(
        <>
          <ReturnToOriginal journey={journey} />
          {!disabledPanes.includes('materials') && (
            <Button variant="outline" size="xs" disabled={saving} onClick={() => void openMaterials()}>
              <LibraryBig aria-hidden />{saving ? '正在准备资料…' : saved ? '查看收藏' : '收藏到资料'}
            </Button>
          )}
        </>
      )}
      detail={error
        ? <span role="alert" className="text-destructive">{error}</span>
        : journey.unsavedDraft ? '本次引用指向原文件，未保存的改动仍留在编辑器。' : null}
    />
  )
}
