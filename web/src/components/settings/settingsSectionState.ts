import type { useSettingsController } from '@/hooks/useSettingsController'
import type { SettingsSectionKey } from '@/lib/settingsCatalog'

export type SettingsController = ReturnType<typeof useSettingsController>

function rowStateForId(controller: SettingsController, id: string) {
  const error = controller.saveErrors[id]
  const modified = controller.changes.some((item) => item.id === id)
  return {
    modified,
    pending: controller.pendingIds.has(id),
    onReset: modified ? () => controller.resetById(id) : undefined,
    error: error
      ? { message: error.message, onRetry: () => controller.retrySave(id) }
      : undefined,
  }
}

export function mainRowState(controller: SettingsController, key: string) {
  return rowStateForId(controller, `setting:${key}`)
}

export function panelRowState(
  controller: SettingsController,
  panel: 'subagent' | 'extUpdates' | 'tts',
  field: string,
) {
  return rowStateForId(controller, `panel:${panel}:${field}`)
}

export function sectionState(controller: SettingsController, section: SettingsSectionKey) {
  const changes = controller.changes.filter((item) => item.section === section)
  return {
    modifiedCount: changes.length,
    onResetSection: () => {
      for (const item of changes) item.reset()
    },
  }
}
