import '@/settings-shell.css'
import '@/settings-controls.css'
import '@/settings-conversation.css'
import '@/settings-work.css'
import '@/settings-feedback.css'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { useChatStore } from '@/stores/chat'
import { PageFrame, PageHeader } from '@/components/layout/PageFrame'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import {
  SettingsNavigation,
  SettingsSaveReceipt,
  SettingsUtilityLinks,
} from '@/components/settings/SettingsChrome'
import {
  CompactionSection,
  ImagesSection,
  InteractionSection,
  ModelSection,
  ReasoningSection,
  RetrySection,
} from '@/components/settings/SettingsConversationSections'
import {
  ExtensionUpdatesSection,
  MemorySection,
  SkillsSection,
  SubagentSection,
  VoiceSection,
  WorkspaceSection,
} from '@/components/settings/SettingsWorkSections'
import { MaintenanceSection } from '@/components/settings/SettingsMaintenanceSection'
import { useSettingsController } from '@/hooks/useSettingsController'
import {
  SETTINGS_SECTIONS,
  summarizeSection,
  type SettingsSectionKey,
} from '@/lib/settingsCatalog'

const SECTION_KEYS = new Set<string>(SETTINGS_SECTIONS.map((section) => section.key))

function sectionFromParam(value: string | null): SettingsSectionKey {
  if (value && SECTION_KEYS.has(value)) return value as SettingsSectionKey
  return 'compaction'
}

function SettingsLoadingState() {
  return (
    <div className="settings-loading" aria-busy="true" aria-label="正在读取设置">
      <div className="settings-loading-nav">
        <Skeleton className="settings-loading-search" />
        {[0, 1, 2, 3, 4, 5].map((item) => (
          <Skeleton key={item} className="settings-loading-nav-row" />
        ))}
      </div>
      <div className="settings-loading-sheet">
        <div className="settings-loading-head">
          <Skeleton className="settings-loading-kicker" />
          <Skeleton className="settings-loading-title" />
          <Skeleton className="settings-loading-desc" />
        </div>
        <div className="settings-loading-body">
          {[0, 1, 2].map((item) => (
            <div key={item} className="settings-loading-row">
              <div>
                <Skeleton className="settings-loading-label" />
                <Skeleton className="settings-loading-copy" />
              </div>
              <Skeleton className="settings-loading-control" />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export default function SettingsView() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const controller = useSettingsController()
  const thinkingLevel = useChatStore((store) => store.thinkingLevel)
  const activeSection = sectionFromParam(searchParams.get('section'))

  const selectSection = (section: SettingsSectionKey) => {
    const next = new URLSearchParams(searchParams)
    next.set('section', section)
    setSearchParams(next, { replace: true })
  }

  const summaries = Object.fromEntries(
    SETTINGS_SECTIONS.map((section) => [
      section.key,
      summarizeSection(section.key, controller.settings, {
        subagent: controller.subagent,
        extUpdates: controller.extUpdates,
        tts: controller.tts,
        thinkingLevel,
      }),
    ]),
  ) as Record<SettingsSectionKey, string>
  const changedSections = new Set(controller.changes.map((item) => item.section))

  const renderSection = () => {
    switch (activeSection) {
      case 'compaction':
        return <CompactionSection controller={controller} />
      case 'model':
        return <ModelSection controller={controller} />
      case 'images':
        return <ImagesSection controller={controller} />
      case 'retry':
        return <RetrySection controller={controller} />
      case 'interaction':
        return <InteractionSection controller={controller} />
      case 'reasoning':
        return <ReasoningSection controller={controller} />
      case 'memory':
        return <MemorySection controller={controller} />
      case 'skills':
        return <SkillsSection controller={controller} />
      case 'workspace':
        return <WorkspaceSection controller={controller} />
      case 'subagent':
        return <SubagentSection controller={controller} />
      case 'extension-updates':
        return <ExtensionUpdatesSection controller={controller} />
      case 'voice':
        return <VoiceSection controller={controller} />
      case 'maintenance':
        return <MaintenanceSection controller={controller} />
    }
  }

  return (
    <PageFrame className="settings-frame">
      <PageHeader
        title="设置"
        description="按分区调整 Agent 的运行方式。改动自动保存，保存失败会恢复原值。"
        actions={
          <>
            <SettingsSaveReceipt
              pendingCount={controller.pendingIds.size}
              saveErrors={controller.saveErrors}
              lastSavedAt={controller.lastSavedAt}
              changes={controller.changes}
              onRetry={controller.retrySave}
            />
            <SettingsUtilityLinks />
            <Button variant="ghost" size="sm" onClick={() => navigate('/')}>
              <ArrowLeft aria-hidden />
              返回对话
            </Button>
          </>
        }
      />

      {controller.loading ? (
        <SettingsLoadingState />
      ) : controller.loadError ? (
        <div className="settings-load-error" role="alert">
          <div>
            <strong>设置读取失败</strong>
            <p>{controller.loadError}</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => void controller.reloadMain()}>
            重新读取
          </Button>
        </div>
      ) : (
        <div className="settings-split">
          <SettingsNavigation
            activeSection={activeSection}
            onSelect={selectSection}
            changedSections={changedSections}
            summaries={summaries}
          />
          <main className="settings-main">
            <div key={activeSection} className="content-swap-in">
              {renderSection()}
            </div>
          </main>
        </div>
      )}
    </PageFrame>
  )
}
