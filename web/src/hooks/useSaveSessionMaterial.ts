import { useCallback, useLayoutEffect, useRef, useState } from 'react'

import { api } from '@/api'
import type { MaterialDraft } from '@/api/materials'
import { prepareAssetImage } from '@/lib/assetImage'
import { notifyMaterialAdded } from '@/lib/materialUpdates'

type CaptureMaterial = () => MaterialDraft | null | Promise<MaterialDraft | null>

export function useSaveSessionMaterial(sessionId?: string) {
  const scopeRef = useRef<{ sessionId: string; busy: boolean } | null>(null)
  const [saving, setSaving] = useState(false)

  useLayoutEffect(() => {
    scopeRef.current = sessionId ? { sessionId, busy: false } : null
    setSaving(false)
    return () => { scopeRef.current = null }
  }, [sessionId])

  const save = useCallback(async (capture: CaptureMaterial) => {
    const scope = scopeRef.current
    if (!sessionId || !scope || scope.sessionId !== sessionId || scope.busy) return null
    const isCurrent = () => scopeRef.current === scope
    scope.busy = true
    setSaving(true)
    try {
      const draft = await capture()
      if (!draft || !isCurrent()) return null
      const content = draft.kind === 'image'
        ? (await prepareAssetImage(draft.content, undefined, { rasterOnly: true })).dataUrl
        : draft.content
      if (!isCurrent()) return null
      const { material } = await api.addMaterial(sessionId, { ...draft, content })
      notifyMaterialAdded(sessionId)
      return isCurrent() ? material : null
    } catch (reason) {
      if (isCurrent()) throw reason
      return null
    } finally {
      if (isCurrent()) {
        scope.busy = false
        setSaving(false)
      }
    }
  }, [sessionId])

  return { saving, save }
}
