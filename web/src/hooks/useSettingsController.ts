import { useEffect, useRef, useState } from 'react'
import {
  api,
  type ExtensionUpdateConfig,
  type SubAgentConfig,
  type TtsConfig,
} from '@/api'
import {
  EXTENSION_UPDATE_DEFAULTS,
  SETTING_DEFINITIONS,
  SUBAGENT_DEFAULTS,
  TTS_DEFAULTS,
  effectiveSetting,
  formatDelayShort,
  formatIdleDuration,
  formatTokenExact,
  isSettingModified,
  settingDefault,
  settingDefinition,
  type PlainSettings,
  type SettingsSectionKey,
} from '@/lib/settingsCatalog'
import { thinkingLevelLabel } from '@/utils/thinkingLevels'

export type SettingsPanelKey = 'subagent' | 'extUpdates' | 'tts'

export interface SettingsSaveError {
  id: string
  label: string
  message: string
  value: unknown
}

export interface SettingsChangeItem {
  id: string
  section: SettingsSectionKey
  label: string
  valueText: string
  reset: () => void
}

export interface ShellInfo {
  bashOk: boolean
  bashPath?: string
  forced?: string
  fallback?: boolean
}

interface PendingEntry {
  timer: ReturnType<typeof setTimeout>
  value: unknown
  label: string
}

type SettingTarget =
  | { kind: 'setting'; id: string; key: string }
  | { kind: 'panel'; id: string; panel: SettingsPanelKey; field: string }

const SAVE_DEBOUNCE_MS = 400

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function parseSettingTarget(id: string): SettingTarget | null {
  if (id.startsWith('setting:')) {
    return { kind: 'setting', id, key: id.slice('setting:'.length) }
  }

  const [, panel, field] = id.split(':')
  if (
    (panel === 'subagent' || panel === 'extUpdates' || panel === 'tts')
    && field
  ) {
    return { kind: 'panel', id, panel, field }
  }
  return null
}

function panelFieldLabel(panel: SettingsPanelKey, field: string): string {
  const labels: Record<string, string> = {
    'subagent.enabled': '启用子 Agent',
    'subagent.max_concurrent': '最大并行',
    'subagent.timeout_seconds': '单任务超时',
    'extUpdates.check_on_startup': '启动时检查更新',
    'extUpdates.auto_update': '自动安装更新',
    'extUpdates.auto_update_scope': '更新范围',
    'extUpdates.check_interval_minutes': '后台检查间隔',
    'tts.enabled': '语音朗读',
    'tts.auto_read': '自动朗读回复',
  }
  return labels[`${panel}.${field}`] ?? field
}

function describeValue(key: string, value: unknown): string {
  switch (key) {
    case 'cacheWarming':
      return value === 'idle' ? '空闲也预热' : value === 'off' ? '关闭预热' : '运行中预热'
    case 'defaultThinkingLevel':
      return thinkingLevelLabel(String(value))
    case 'steeringMode':
    case 'followUpMode':
      return value === 'all' ? '全部接受' : '逐条处理'
    case 'compaction.reserveTokens':
    case 'compaction.keepRecentTokens':
    case 'thinkingBudgets.minimal':
    case 'thinkingBudgets.low':
    case 'thinkingBudgets.medium':
    case 'thinkingBudgets.high':
      return `${formatTokenExact(Number(value))} tokens`
    case 'retry.maxRetries':
      return `${Number(value)} 次`
    case 'retry.baseDelayMs':
      return formatDelayShort(Number(value))
    case 'recap.idleSeconds':
      return formatIdleDuration(Number(value))
    case 'workspace.root':
      return String(value || '') || '应用目录'
    case 'branchSummary.skipPrompt':
      return value === true ? '不询问，直接处理' : '先询问我'
    case 'hideThinkingBlock':
      return value === true ? '只显示结论' : '展示过程'
    default:
      if (typeof value === 'boolean') return value ? '开启' : '关闭'
      return String(value ?? '')
  }
}

function mergeSubagent(config: Partial<SubAgentConfig>): SubAgentConfig {
  return { ...SUBAGENT_DEFAULTS, ...config }
}

function mergeExtUpdates(config: Partial<ExtensionUpdateConfig>): ExtensionUpdateConfig {
  return { ...EXTENSION_UPDATE_DEFAULTS, ...config }
}

function mergeTts(config: Partial<TtsConfig>): TtsConfig {
  return { ...TTS_DEFAULTS, ...config }
}

export function useSettingsController() {
  const [settings, setSettings] = useState<PlainSettings>({})
  const [subagent, setSubagent] = useState<SubAgentConfig>(() => mergeSubagent({}))
  const [extUpdates, setExtUpdates] = useState<ExtensionUpdateConfig>(() => mergeExtUpdates({}))
  const [tts, setTts] = useState<TtsConfig>(() => mergeTts({}))
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [panelLoadErrors, setPanelLoadErrors] = useState<Partial<Record<SettingsPanelKey | 'shell', string>>>({})
  const [shellInfo, setShellInfo] = useState<ShellInfo | null>(null)
  const [shellLoaded, setShellLoaded] = useState(false)

  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(() => new Set())
  const [saveErrors, setSaveErrors] = useState<Record<string, SettingsSaveError>>({})
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null)

  const settingsRef = useRef<PlainSettings>({})
  const subagentRef = useRef<SubAgentConfig>(subagent)
  const extUpdatesRef = useRef<ExtensionUpdateConfig>(extUpdates)
  const ttsRef = useRef<TtsConfig>(tts)
  const pendingRef = useRef(new Map<string, PendingEntry>())
  const confirmedRef = useRef(new Map<string, unknown>())
  const seqRef = useRef(new Map<string, number>())
  const confirmedSeqRef = useRef(new Map<string, number>())

  const setPending = (id: string, active: boolean) => {
    setPendingIds((current) => {
      const next = new Set(current)
      if (active) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const clearSaveError = (id: string) => {
    setSaveErrors((current) => {
      if (!(id in current)) return current
      const next = { ...current }
      delete next[id]
      return next
    })
  }

  const applyLocal = (id: string, value: unknown) => {
    const target = parseSettingTarget(id)
    if (!target) return
    if (target.kind === 'setting') {
      const next = { ...settingsRef.current, [target.key]: value }
      settingsRef.current = next
      setSettings(next)
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('maxma:setting-changed', {
          detail: { key: target.key, value },
        }))
      }
      return
    }

    if (target.panel === 'subagent') {
      const next = { ...subagentRef.current, [target.field]: value }
      subagentRef.current = next
      setSubagent(next)
    } else if (target.panel === 'extUpdates') {
      const next = { ...extUpdatesRef.current, [target.field]: value }
      extUpdatesRef.current = next
      setExtUpdates(next)
    } else {
      const next = { ...ttsRef.current, [target.field]: value }
      ttsRef.current = next
      setTts(next)
    }
  }

  const commit = async (id: string, value: unknown): Promise<void> => {
    const target = parseSettingTarget(id)
    if (!target) return
    if (target.kind === 'setting') {
      await api.setSetting(target.key, value)
      return
    }

    if (target.panel === 'subagent') {
      await api.updateSubAgentConfig({ [target.field]: value } as Partial<SubAgentConfig>)
    } else if (target.panel === 'extUpdates') {
      await api.updateExtensionUpdateConfig({ [target.field]: value } as Partial<ExtensionUpdateConfig>)
    } else {
      await api.updateTtsConfig({ [target.field]: value } as Partial<TtsConfig>)
    }
  }

  const enqueueSave = (id: string, value: unknown, fallbackPrevious: unknown, label: string) => {
    const existing = pendingRef.current.get(id)
    if (existing) clearTimeout(existing.timer)

    if (!confirmedRef.current.has(id) && !existing) {
      confirmedRef.current.set(id, fallbackPrevious)
    }

    applyLocal(id, value)
    clearSaveError(id)
    setPending(id, true)
    const seq = (seqRef.current.get(id) ?? 0) + 1
    seqRef.current.set(id, seq)

    const timer = setTimeout(() => {
      pendingRef.current.delete(id)
      void commit(id, value)
        .then(() => {
          const committedSeq = confirmedSeqRef.current.get(id) ?? 0
          if (seq >= committedSeq) {
            confirmedRef.current.set(id, value)
            confirmedSeqRef.current.set(id, seq)
          }
          if (seqRef.current.get(id) === seq) setPending(id, false)
          setLastSavedAt(Date.now())
        })
        .catch((error: unknown) => {
          if (seqRef.current.get(id) !== seq) return
          const restored = confirmedRef.current.get(id) ?? fallbackPrevious
          applyLocal(id, restored)
          setPending(id, false)
          setSaveErrors((current) => ({
            ...current,
            [id]: { id, label, message: errorMessage(error), value },
          }))
        })
    }, SAVE_DEBOUNCE_MS)

    pendingRef.current.set(id, { timer, value, label })
  }

  const updateSetting = (key: string, value: unknown) => {
    const definition = settingDefinition(key)
    const fallbackPrevious = effectiveSetting(
      settingsRef.current,
      key,
      settingDefault(key, undefined as never),
    )
    enqueueSave(`setting:${key}`, value, fallbackPrevious, definition?.label ?? key)
  }

  const updatePanel = (panel: SettingsPanelKey, field: string, value: unknown) => {
    const snapshot =
      panel === 'subagent' ? subagentRef.current
      : panel === 'extUpdates' ? extUpdatesRef.current
      : ttsRef.current
    const previous = (snapshot as unknown as Record<string, unknown>)[field]
    enqueueSave(`panel:${panel}:${field}`, value, previous, panelFieldLabel(panel, field))
  }

  const retrySave = (id: string) => {
    const failed = saveErrors[id]
    if (!failed) return
    const previous = confirmedRef.current.get(id)
    enqueueSave(id, failed.value, previous, failed.label)
  }

  const resetById = (id: string) => {
    const target = parseSettingTarget(id)
    if (!target) return
    if (target.kind === 'setting') {
      const definition = settingDefinition(target.key)
      if (definition) updateSetting(target.key, definition.defaultValue)
      return
    }

    if (target.panel === 'subagent') {
      const defaults = SUBAGENT_DEFAULTS as unknown as Record<string, unknown>
      updatePanel('subagent', target.field, defaults[target.field])
    } else if (target.panel === 'extUpdates') {
      const defaults = EXTENSION_UPDATE_DEFAULTS as unknown as Record<string, unknown>
      updatePanel('extUpdates', target.field, defaults[target.field])
    } else {
      const defaults = TTS_DEFAULTS as unknown as Record<string, unknown>
      updatePanel('tts', target.field, defaults[target.field])
    }
  }

  const loadMain = async () => {
    setLoading(true)
    setLoadError('')
    try {
      const loaded = (await api.getSettings()) as PlainSettings
      settingsRef.current = loaded
      setSettings(loaded)
    } catch (error) {
      setLoadError(errorMessage(error))
    } finally {
      setLoading(false)
    }
  }

  const loadShell = async () => {
    setPanelLoadErrors((current) => ({ ...current, shell: '' }))
    setShellLoaded(false)
    try {
      const caps = await api.getCapabilities()
      const shell = caps.shell
      setShellInfo(shell ? {
        bashOk: shell.bash?.ok === true,
        ...(shell.bash?.path ? { bashPath: shell.bash.path } : {}),
        ...(shell.forced ? { forced: shell.forced } : {}),
        fallback: shell.fallbackActive === true,
      } : null)
    } catch {
      setPanelLoadErrors((current) => ({ ...current, shell: '命令环境读取失败' }))
    } finally {
      setShellLoaded(true)
    }
  }

  const loadPanel = async (panel: SettingsPanelKey) => {
    setPanelLoadErrors((current) => ({ ...current, [panel]: '' }))
    try {
      if (panel === 'subagent') {
        const loaded = mergeSubagent(await api.getSubAgentConfig())
        subagentRef.current = loaded
        setSubagent(loaded)
      } else if (panel === 'extUpdates') {
        const loaded = mergeExtUpdates(await api.getExtensionUpdateConfig())
        extUpdatesRef.current = loaded
        setExtUpdates(loaded)
      } else {
        const loaded = mergeTts(await api.getTtsConfig())
        ttsRef.current = loaded
        setTts(loaded)
      }
    } catch {
      const label = panel === 'subagent' ? '子 Agent' : panel === 'extUpdates' ? '扩展更新' : '语音'
      setPanelLoadErrors((current) => ({ ...current, [panel]: `${label}配置读取失败` }))
    }
  }

  useEffect(() => {
    const pending = pendingRef.current
    void Promise.allSettled([
      loadMain(),
      loadPanel('subagent'),
      loadPanel('extUpdates'),
      loadPanel('tts'),
      loadShell(),
    ])

    return () => {
      for (const [id, item] of pending) {
        clearTimeout(item.timer)
        void commit(id, item.value).catch(() => {})
      }
      pending.clear()
    }
  }, [])

  const changes: SettingsChangeItem[] = []

  for (const definition of SETTING_DEFINITIONS) {
    if (!isSettingModified(settings, definition)) continue
    changes.push({
      id: `setting:${definition.key}`,
      section: definition.section,
      label: definition.label,
      valueText: describeValue(definition.key, settings[definition.key]),
      reset: () => resetById(`setting:${definition.key}`),
    })
  }

  const subagentDefaults = SUBAGENT_DEFAULTS as unknown as Record<string, unknown>
  for (const field of ['enabled', 'max_concurrent', 'timeout_seconds'] as const) {
    const current = subagent[field]
    if (Object.is(current, subagentDefaults[field])) continue
    changes.push({
      id: `panel:subagent:${field}`,
      section: 'subagent',
      label: panelFieldLabel('subagent', field),
      valueText: field === 'timeout_seconds' ? `${current} 秒` : field === 'max_concurrent' ? `${current} 路` : current ? '开启' : '关闭',
      reset: () => resetById(`panel:subagent:${field}`),
    })
  }

  const extDefaults = EXTENSION_UPDATE_DEFAULTS as unknown as Record<string, unknown>
  for (const field of ['check_on_startup', 'auto_update', 'auto_update_scope', 'check_interval_minutes'] as const) {
    const current = extUpdates[field]
    if (Object.is(current, extDefaults[field])) continue
    changes.push({
      id: `panel:extUpdates:${field}`,
      section: 'extension-updates',
      label: panelFieldLabel('extUpdates', field),
      valueText: field === 'auto_update_scope'
        ? current === 'all' ? '任意新版本' : '仅补丁版本'
        : field === 'check_interval_minutes' ? `${current} 分钟` : current ? '开启' : '关闭',
      reset: () => resetById(`panel:extUpdates:${field}`),
    })
  }

  for (const field of ['enabled', 'auto_read'] as const) {
    const current = tts[field]
    if (Object.is(current, TTS_DEFAULTS[field])) continue
    changes.push({
      id: `panel:tts:${field}`,
      section: 'voice',
      label: panelFieldLabel('tts', field),
      valueText: current ? '开启' : '关闭',
      reset: () => resetById(`panel:tts:${field}`),
    })
  }

  return {
    settings,
    subagent,
    extUpdates,
    tts,
    loading,
    loadError,
    panelLoadErrors,
    shellInfo,
    shellLoaded,
    reloadMain: loadMain,
    reloadPanel: loadPanel,
    reloadShell: loadShell,
    updateSetting,
    updatePanel,
    pendingIds,
    saveErrors,
    retrySave,
    resetById,
    lastSavedAt,
    changes,
  }
}
