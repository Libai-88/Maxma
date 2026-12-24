import { ArrowRight, Check, Copy, Folder, Package } from 'lucide-react'
import { api } from '@/api'
import { RealtimePerfCard } from './RealtimePerfCard'
import { VoiceAsrModelsCard } from './VoiceAsrModelsCard'
import { LiveFastModelCard } from './LiveFastModelCard'
import { RealtimeVoiceApiCard } from './RealtimeVoiceApiCard'
import {
  effectiveSetting,
  formatIdleDuration,
  sectionMeta,
  workspaceDisplayName,
} from '@/lib/settingsCatalog'
import { showToast } from '@/lib/toast'
import { Switch } from '@/components/ui/switch'
import { Button } from '@/components/ui/button'
import {
  DraftNumberField,
  InlineNotice,
  RulerControl,
  SegmentedControl,
  SettingRow,
  SettingsPanelError,
  SettingsSheet,
  SlotPicker,
} from './SettingsPrimitives'
import {
  mainRowState,
  panelRowState,
  sectionState,
  type SettingsController,
} from './settingsSectionState'

export function MemorySection({ controller }: { controller: SettingsController }) {
  const section = sectionMeta('memory')
  const enabled = effectiveSetting(controller.settings, 'recap.enabled', true)
  const idleSeconds = effectiveSetting(controller.settings, 'recap.idleSeconds', 240)

  return (
    <SettingsSheet section={section} {...sectionState(controller, 'memory')}>
      <SettingRow
        label="闲置回顾"
        description="一段对话安静下来后，让当前模型生成简短进展回顾。回顾会作为系统消息放回会话。"
        meta="额外一次小请求"
        {...mainRowState(controller, 'recap.enabled')}
        control={
          <Switch
            checked={enabled}
            onCheckedChange={(checked) => controller.updateSetting('recap.enabled', checked)}
            aria-label="闲置回顾"
          />
        }
      />

      <SettingRow
        label="多久算闲置"
        description={enabled
          ? `最后一次互动后等待 ${formatIdleDuration(idleSeconds)}，再生成一次进展回顾。`
          : '开启闲置回顾后，这个计时器才会工作。'}
        disabled={!enabled}
        layout="stack"
        {...mainRowState(controller, 'recap.idleSeconds')}
        control={
          <RulerControl
            label="闲置阈值"
            settingKey="recap.idleSeconds"
            value={idleSeconds}
            min={60}
            max={600}
            step={30}
            unit="秒"
            defaultValue={240}
            disabled={!enabled}
            formatValue={(value) => formatIdleDuration(value)}
            ticks={[
              { value: 60, label: '1分' },
              { value: 180, label: '3分' },
              { value: 360, label: '6分' },
              { value: 600, label: '10分' },
            ]}
            onChange={(value) => controller.updateSetting('recap.idleSeconds', value)}
          />
        }
      />

      <p className="settings-live-sentence" role="status">
        {enabled
          ? `最后一次消息后 ${formatIdleDuration(idleSeconds)}，Agent 会整理一段简短进展回顾。`
          : '当前不会自动生成闲置回顾。'}
      </p>
    </SettingsSheet>
  )
}

export function SkillsSection({ controller }: { controller: SettingsController }) {
  const section = sectionMeta('skills')
  const enabled = effectiveSetting(controller.settings, 'skills.enabled', true)

  return (
    <SettingsSheet section={section} {...sectionState(controller, 'skills')}>
      <div className={enabled ? 'settings-source-flow' : 'settings-source-flow is-disabled'} aria-label="技能发现路径">
        <div className="settings-source-node">
          <Package aria-hidden />
          <span>
            <strong>随包技能</strong>
            <small>随 Maxma 一同提供</small>
          </span>
        </div>
        <span className="settings-source-join" aria-hidden>+</span>
        <div className="settings-source-node">
          <Folder aria-hidden />
          <span>
            <strong>用户目录</strong>
            <small>你自己安装的技能</small>
          </span>
        </div>
        <ArrowRight className="settings-source-arrow" aria-hidden />
        <div className="settings-source-end">
          <Check aria-hidden />
          <span>新会话发现</span>
        </div>
      </div>

      <SettingRow
        label="启用技能"
        description="从随包目录与用户目录发现 Agent 技能。关闭后，新建会话不再加载技能。"
        {...mainRowState(controller, 'skills.enabled')}
        control={
          <Switch
            checked={enabled}
            onCheckedChange={(checked) => controller.updateSetting('skills.enabled', checked)}
            aria-label="启用技能"
          />
        }
      />
      <InlineNotice>
        当前已经打开的会话不会重新扫描技能。需要新能力时，新建一个会话即可。
      </InlineNotice>
    </SettingsSheet>
  )
}

function splitWorkspacePath(root: string): { head: string; tail: string } {
  const normalized = root.trim()
  if (!normalized) return { head: '', tail: '' }
  const drive = /^[a-zA-Z]:[\\/]/.exec(normalized)?.[0]
  const base = workspaceDisplayName(normalized)
  const head = drive ?? (normalized.startsWith('/') ? '/' : normalized.split(/[\\/]/)[0] ?? '')
  return { head, tail: base }
}

export function WorkspaceSection({ controller }: { controller: SettingsController }) {
  const section = sectionMeta('workspace')
  const root = String(controller.settings['workspace.root'] ?? '')
  const rowState = mainRowState(controller, 'workspace.root')
  const pathParts = splitWorkspacePath(root)

  const chooseFolder = async () => {
    try {
      const result = await api.selectFolder()
      if (result.path) controller.updateSetting('workspace.root', result.path)
    } catch (error) {
      showToast(`选择文件夹失败：${error instanceof Error ? error.message : String(error)}`, 'error')
    }
  }

  const copyPath = async () => {
    if (!root) return
    try {
      await navigator.clipboard.writeText(root)
      showToast('已复制工作目录', 'success')
    } catch {
      showToast('复制失败，请手动选择路径', 'error')
    }
  }

  return (
    <SettingsSheet section={section} {...sectionState(controller, 'workspace')}>
      <SettingRow
        label="Agent 工作目录"
        description="命令执行、文件读取与写入都在这个目录里进行。未选择时使用 Maxma 应用目录。"
        meta="新会话"
        layout="stack"
        modified={rowState.modified}
        onReset={rowState.onReset}
        error={rowState.error}
      >
        <div className="settings-workspace">
          <div
            className={root ? 'settings-path-ticket' : 'settings-path-ticket is-empty'}
            tabIndex={0}
            aria-label={root ? `当前工作目录 ${root}` : '当前使用 Maxma 应用目录'}
          >
            {root ? (
              <>
                <span className="settings-path-compact" aria-hidden>
                  <span>{pathParts.head}</span>
                  <i>…</i>
                  <strong>{pathParts.tail}</strong>
                </span>
                <span className="settings-path-full" role="tooltip">{root}</span>
              </>
            ) : (
              <span className="settings-path-empty-copy">
                <strong>应用目录</strong>
                <small>便携版中使用解压目录</small>
              </span>
            )}
            {root ? (
              <button type="button" className="settings-path-copy" aria-label="复制完整路径" onClick={() => void copyPath()}>
                <Copy aria-hidden />
              </button>
            ) : null}
          </div>

          <div className="settings-workspace-actions">
            <Button variant="outline" size="sm" onClick={() => void chooseFolder()}>
              更换文件夹
            </Button>
            {root ? (
              <Button variant="ghost" size="sm" onClick={() => controller.updateSetting('workspace.root', '')}>
                改用应用目录
              </Button>
            ) : null}
          </div>
        </div>
      </SettingRow>

      <InlineNotice tone="warning">
        工作目录对新会话生效，也可以在输入框下方随时切换工作区。当前已经打开的会话仍使用它启动时的目录。
      </InlineNotice>
    </SettingsSheet>
  )
}

export function SubagentSection({ controller }: { controller: SettingsController }) {
  const section = sectionMeta('subagent')
  const cfg = controller.subagent
  const loadError = controller.panelLoadErrors.subagent

  return (
    <SettingsSheet
      section={section}
      {...sectionState(controller, 'subagent')}
      error={loadError ? (
        <SettingsPanelError message={loadError} onRetry={() => void controller.reloadPanel('subagent')} />
      ) : undefined}
    >
      <InlineNotice>
        每个子 Agent 使用独立上下文，只读文件并执行命令，不能再继续委派。开启后，新会话中的模型会获得 subagent 工具。
      </InlineNotice>
      <SettingRow
        label="启用子 Agent"
        description="允许模型把可以独立完成的子任务并行委派出去。"
        {...panelRowState(controller, 'subagent', 'enabled')}
        control={
          <Switch
            checked={cfg.enabled}
            onCheckedChange={(checked) => controller.updatePanel('subagent', 'enabled', checked)}
            aria-label="启用子 Agent"
          />
        }
      />
      <SettingRow
        label="并行槽位"
        description="同时最多运行多少个子 Agent。超过槽位的任务会按顺序等待。"
        disabled={!cfg.enabled}
        {...panelRowState(controller, 'subagent', 'max_concurrent')}
        control={
          <SlotPicker
            label="最大并行"
            unit="路"
            max={10}
            value={Math.max(1, Math.min(10, cfg.max_concurrent))}
            disabled={!cfg.enabled}
            onChange={(value) => controller.updatePanel('subagent', 'max_concurrent', value)}
          />
        }
      />
      <SettingRow
        label="单任务超时"
        description="子任务运行超过这个时间会按失败返回，避免一直占用并行槽位。"
        disabled={!cfg.enabled}
        layout="stack"
        {...panelRowState(controller, 'subagent', 'timeout_seconds')}
        control={
          <RulerControl
            label="单任务超时"
            settingKey="subagent.timeout_seconds"
            value={cfg.timeout_seconds}
            min={30}
            max={600}
            step={30}
            unit="秒"
            defaultValue={120}
            disabled={!cfg.enabled}
            formatValue={(value) => value >= 60 ? `${Math.round(value / 60)} 分钟` : `${value} 秒`}
            ticks={[
              { value: 30, label: '30秒' },
              { value: 180, label: '3分' },
              { value: 300, label: '5分' },
              { value: 600, label: '10分' },
            ]}
            onChange={(value) => controller.updatePanel('subagent', 'timeout_seconds', value)}
          />
        }
      />
    </SettingsSheet>
  )
}

export function ExtensionUpdatesSection({ controller }: { controller: SettingsController }) {
  const section = sectionMeta('extension-updates')
  const cfg = controller.extUpdates
  const loadError = controller.panelLoadErrors.extUpdates
  const anyCheck = cfg.check_on_startup || cfg.auto_update
  const intervalPresets = [0, 15, 60, 360]

  return (
    <SettingsSheet
      section={section}
      {...sectionState(controller, 'extension-updates')}
      error={loadError ? (
        <SettingsPanelError message={loadError} onRetry={() => void controller.reloadPanel('extUpdates')} />
      ) : undefined}
    >
      <div className="settings-update-ladder" aria-label="扩展更新权限">
        <div className={anyCheck ? 'settings-update-step is-active' : 'settings-update-step'}>
          <span>1</span>
          <strong>发现更新</strong>
          <small>只读取版本信息</small>
        </div>
        <ArrowRight aria-hidden />
        <div className={anyCheck ? 'settings-update-step is-active' : 'settings-update-step'}>
          <span>2</span>
          <strong>提示可更新</strong>
          <small>由你决定何时安装</small>
        </div>
        <ArrowRight aria-hidden />
        <div className={cfg.auto_update ? 'settings-update-step is-active' : 'settings-update-step'}>
          <span>3</span>
          <strong>校验后安装</strong>
          <small>失败保留旧版本</small>
        </div>
      </div>

      <div className="settings-safety-chain" aria-label="自动更新校验链">
        <span>签名</span>
        <ArrowRight aria-hidden />
        <span>摘要</span>
        <ArrowRight aria-hidden />
        <span>依赖</span>
        <ArrowRight aria-hidden />
        <span>试加载</span>
        <strong>任一步失败都不替换旧版本</strong>
      </div>

      <SettingRow
        label="启动时检查更新"
        description="打开 Maxma 时拉取一次市场索引并比较版本。只检查，不修改磁盘文件。"
        {...panelRowState(controller, 'extUpdates', 'check_on_startup')}
        control={
          <Switch
            checked={cfg.check_on_startup}
            onCheckedChange={(checked) => controller.updatePanel('extUpdates', 'check_on_startup', checked)}
            aria-label="启动时检查更新"
          />
        }
      />

      <SettingRow
        label="自动安装更新"
        description="发现符合范围的新版本后，走完整校验链并自动替换扩展目录。关闭时只会在扩展页提示。"
        {...panelRowState(controller, 'extUpdates', 'auto_update')}
        control={
          <Switch
            checked={cfg.auto_update}
            onCheckedChange={(checked) => controller.updatePanel('extUpdates', 'auto_update', checked)}
            aria-label="自动安装更新"
          />
        }
      />

      <SettingRow
        label="更新范围"
        description="决定自动安装只接受补丁版本，还是接受任何新版本。"
        disabled={!cfg.auto_update}
        layout="stack"
        {...panelRowState(controller, 'extUpdates', 'auto_update_scope')}
        control={
          <SegmentedControl
            name="extension-update-scope"
            ariaLabel="扩展更新范围"
            variant="tiles"
            disabled={!cfg.auto_update}
            value={cfg.auto_update_scope}
            options={[
              {
                value: 'patch',
                label: '仅补丁版本',
                description: '例如 1.0.0 → 1.0.1。',
              },
              {
                value: 'all',
                label: '任意新版本',
                description: '包含次版本与主版本升级。',
              },
            ]}
            onChange={(value) => controller.updatePanel('extUpdates', 'auto_update_scope', value)}
          />
        }
      />

      <SettingRow
        label="后台检查间隔"
        description={anyCheck
          ? '周期性检查更新。设为 0 可关闭后台周期检查，保留启动检查和手动检查。'
          : '启动检查和自动安装都关闭时，后台周期检查不会运行。'}
        disabled={!anyCheck}
        layout="stack"
        {...panelRowState(controller, 'extUpdates', 'check_interval_minutes')}
        control={
          <div className="settings-interval-control">
            <div className="settings-interval-presets" role="group" aria-label="后台检查间隔预设">
              {intervalPresets.map((minutes) => (
                <button
                  key={minutes}
                  type="button"
                  disabled={!anyCheck}
                  className={cfg.check_interval_minutes === minutes ? 'is-active' : undefined}
                  aria-pressed={cfg.check_interval_minutes === minutes}
                  onClick={() => controller.updatePanel('extUpdates', 'check_interval_minutes', minutes)}
                >
                  {minutes === 0 ? '关闭' : minutes < 60 ? `${minutes} 分钟` : `${minutes / 60} 小时`}
                </button>
              ))}
            </div>
            <DraftNumberField
              ariaLabel="后台检查间隔"
              value={cfg.check_interval_minutes}
              min={0}
              max={1440}
              step={15}
              suffix="分钟"
              disabled={!anyCheck}
              onCommit={(value) => controller.updatePanel('extUpdates', 'check_interval_minutes', value)}
            />
          </div>
        }
      />

      {cfg.auto_update ? (
        <InlineNotice tone="warning">
          自动更新开启后，符合范围的新版本会自动替换磁盘上的扩展目录。版本号不变但内容变化的情况不会被自动替换。
        </InlineNotice>
      ) : null}
    </SettingsSheet>
  )
}

import { CompanionSettingsRows } from './CompanionSettingsRows'

export function VoiceSection({ controller }: { controller: SettingsController }) {
  const section = sectionMeta('voice')
  const cfg = controller.tts
  const loadError = controller.panelLoadErrors.tts

  return (
    <SettingsSheet
      section={section}
      {...sectionState(controller, 'voice')}
      error={loadError ? (
        <SettingsPanelError message={loadError} onRetry={() => void controller.reloadPanel('tts')} />
      ) : undefined}
    >
      <div className={cfg.enabled ? 'settings-voice-chain' : 'settings-voice-chain is-disabled'} aria-label="语音朗读链">
        <div className="settings-voice-node">
          <span>每轮回复完成</span>
        </div>
        <ArrowRight aria-hidden />
        <div className={cfg.enabled && cfg.auto_read ? 'settings-voice-node is-active' : 'settings-voice-node'}>
          <span>系统语音朗读</span>
          <small>{cfg.enabled ? (cfg.auto_read ? '自动触发' : '等待手动播放') : '语音已关闭'}</small>
        </div>
      </div>

      <SettingRow
        label="语音朗读"
        description="使用系统语音朗读回复。关闭后，下面的自动朗读也不会触发。"
        {...panelRowState(controller, 'tts', 'enabled')}
        control={
          <Switch
            checked={cfg.enabled}
            onCheckedChange={(checked) => controller.updatePanel('tts', 'enabled', checked)}
            aria-label="语音朗读"
          />
        }
      />
      <SettingRow
        label="每轮完成后自动朗读"
        description="每轮回答结束后自动开始朗读，下一轮开始时停止。"
        disabled={!cfg.enabled}
        {...panelRowState(controller, 'tts', 'auto_read')}
        control={
          <Switch
            checked={cfg.auto_read}
            disabled={!cfg.enabled}
            onCheckedChange={(checked) => controller.updatePanel('tts', 'auto_read', checked)}
            aria-label="自动朗读回复"
          />
        }
      />
      <CompanionSettingsRows />
      <LiveFastModelCard />
      <RealtimeVoiceApiCard />
      <VoiceAsrModelsCard />
      <RealtimePerfCard />
    </SettingsSheet>
  )
}
