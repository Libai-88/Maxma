import { useEffect, useState } from 'react'
import { InterfaceSoundSettings } from './InterfaceSoundSettings'
import { ArrowRight, Image as ImageIcon, Lock, Minimize2, Send } from 'lucide-react'
import { api } from '@/api'
import { useChatStore } from '@/stores/chat'
import { useSessionStore } from '@/stores/session'
import { THINKING_LEVELS, thinkingLevelLabel } from '@/utils/thinkingLevels'
import {
  effectiveSetting,
  formatDelayShort,
  formatTokenCompact,
  formatTokenExact,
  retryDelaySchedule,
  sectionMeta,
} from '@/lib/settingsCatalog'
import { Switch } from '@/components/ui/switch'
import {
  InlineNotice,
  RulerControl,
  ScopeTag,
  SegmentedControl,
  SettingRow,
  SettingsSheet,
  SlotPicker,
} from './SettingsPrimitives'
import {
  mainRowState,
  sectionState,
  type SettingsController,
} from './settingsSectionState'

export function CompactionSection({ controller }: { controller: SettingsController }) {
  const section = sectionMeta('compaction')
  const enabled = effectiveSetting(controller.settings, 'compaction.enabled', true)
  const reserve = effectiveSetting(controller.settings, 'compaction.reserveTokens', 16384)
  const keep = effectiveSetting(controller.settings, 'compaction.keepRecentTokens', 20000)
  const skipPrompt = effectiveSetting(controller.settings, 'branchSummary.skipPrompt', false)
  const reserveState = mainRowState(controller, 'compaction.reserveTokens')
  const keepState = mainRowState(controller, 'compaction.keepRecentTokens')

  return (
    <SettingsSheet section={section} {...sectionState(controller, 'compaction')}>
      <SettingRow
        label="启用上下文压缩"
        description="长对话接近上下文上限时，先压缩历史，再带着结论与关键事实继续。"
        {...mainRowState(controller, 'compaction.enabled')}
        control={
          <Switch
            checked={enabled}
            onCheckedChange={(checked) => controller.updateSetting('compaction.enabled', checked)}
            aria-label="启用上下文压缩"
          />
        }
      />

      {enabled ? (
        <>
          <SettingRow
            label="压缩触发余量"
            description="对话剩余空间低于这个值时开始压缩。调大更早压缩，调小保留更多原文。"
            layout="stack"
            {...reserveState}
            control={
              <RulerControl
                label="压缩触发余量"
                settingKey="compaction.reserveTokens"
                value={reserve}
                min={2000}
                max={64000}
                step={1000}
                unit="token"
                defaultValue={16384}
                ticks={[
                  { value: 2000, label: '2k' },
                  { value: 16000, label: '16k' },
                  { value: 32000, label: '32k' },
                  { value: 48000, label: '48k' },
                  { value: 64000, label: '64k' },
                ]}
                onChange={(value) => controller.updateSetting('compaction.reserveTokens', value)}
              />
            }
          />
          <SettingRow
            label="压缩后保留"
            description="压缩时原样保留的近期内容量。保留越多，衔接越完整，也会占用更多 token。"
            layout="stack"
            {...keepState}
            control={
              <RulerControl
                label="压缩后保留"
                settingKey="compaction.keepRecentTokens"
                value={keep}
                min={2000}
                max={80000}
                step={1000}
                unit="token"
                defaultValue={20000}
                ticks={[
                  { value: 2000, label: '2k' },
                  { value: 20000, label: '20k' },
                  { value: 40000, label: '40k' },
                  { value: 60000, label: '60k' },
                  { value: 80000, label: '80k' },
                ]}
                onChange={(value) => controller.updateSetting('compaction.keepRecentTokens', value)}
              />
            }
          />
          <p className="settings-live-sentence" role="status">
            对话剩余不足约 <strong>{formatTokenExact(reserve)}</strong> token 时开始压缩，并原样保留约{' '}
            <strong>{formatTokenExact(keep)}</strong> token 的近期内容。
          </p>
        </>
      ) : (
        <InlineNotice>
          当前不会自动压缩历史。长对话达到上下文上限时，会直接受到模型窗口限制。
        </InlineNotice>
      )}

      <SettingRow
        label="分支摘要不询问"
        description="切换分支时跳过摘要确认，直接按默认方式处理离开的分支。"
        {...mainRowState(controller, 'branchSummary.skipPrompt')}
        control={
          <SegmentedControl
            name="branch-summary-choice"
            ariaLabel="切换分支时的摘要处理"
            value={skipPrompt ? 'skip' : 'ask'}
            options={[
              { value: 'ask', label: '先询问我' },
              { value: 'skip', label: '不询问，直接处理' },
            ]}
            onChange={(value) => controller.updateSetting('branchSummary.skipPrompt', value === 'skip')}
          />
        }
      />
    </SettingsSheet>
  )
}

export function ModelSection({ controller }: { controller: SettingsController }) {
  const section = sectionMeta('model')
  const cacheWarming = effectiveSetting(controller.settings, 'cacheWarming', 'idle')
  const defaultThinking = effectiveSetting(controller.settings, 'defaultThinkingLevel', 'medium')
  const hideThinking = effectiveSetting(controller.settings, 'hideThinkingBlock', false)
  const nextPromptSuggestions = effectiveSetting(controller.settings, 'nextPromptSuggestions', true)

  return (
    <SettingsSheet section={section} {...sectionState(controller, 'model')}>
      <SettingRow
        label="缓存预热"
        description="决定是否以及何时向模型侧维持提示缓存温度，影响重复计费与下一轮响应速度。"
        meta="新会话"
        layout="stack"
        {...mainRowState(controller, 'cacheWarming')}
        control={
          <SegmentedControl
            name="cache-warming"
            ariaLabel="缓存预热"
            variant="tiles"
            value={cacheWarming as 'streaming' | 'idle' | 'off'}
            options={[
              {
                value: 'streaming',
                label: '仅运行中',
                description: '只在模型正在处理时维持缓存。',
              },
              {
                value: 'idle',
                label: '运行中 + 空闲',
                description: '空闲时也保持热度，下一轮更快接上，也可能产生预热费用。',
              },
              {
                value: 'off',
                label: '关闭',
                description: '不主动维持缓存。',
              },
            ]}
            onChange={(value) => controller.updateSetting('cacheWarming', value)}
          />
        }
      />

      <SettingRow
        label="默认思考档位"
        description="新会话开始时的推理强度。已有会话可以在输入框下方单独调整。"
        meta="新会话"
        layout="stack"
        {...mainRowState(controller, 'defaultThinkingLevel')}
        control={
          <SegmentedControl
            name="default-thinking-level"
            ariaLabel="默认思考档位"
            variant="ladder"
            value={defaultThinking}
            options={THINKING_LEVELS.map((item) => ({ value: item.value, label: item.label }))}
            onChange={(value) => controller.updateSetting('defaultThinkingLevel', value)}
          />
        }
      />

      <SettingRow
        label="回答里的思考过程"
        description="选择在对话里展开推理块，还是只保留最终回答。"
        meta="即时更新界面"
        {...mainRowState(controller, 'hideThinkingBlock')}
        control={
          <SegmentedControl
            name="thinking-visibility"
            ariaLabel="回答里的思考过程"
            value={hideThinking ? 'conclusion' : 'process'}
            options={[
              { value: 'process', label: '展示过程' },
              { value: 'conclusion', label: '只显示结论' },
            ]}
            onChange={(value) => controller.updateSetting('hideThinkingBlock', value === 'conclusion')}
          />
        }
      />

      <SettingRow
        label="下一轮提示"
        description="每轮回答结束后，用当前模型生成三条可接着问的提示。点选只填入草稿，不会自动发送。"
        meta="即时更新界面 · 额外一次小请求"
        {...mainRowState(controller, 'nextPromptSuggestions')}
        control={
          <Switch
            checked={nextPromptSuggestions}
            onCheckedChange={(checked) => controller.updateSetting('nextPromptSuggestions', checked)}
            aria-label="下一轮提示"
          />
        }
      />
    </SettingsSheet>
  )
}

function ImageRoutePreview({
  autoResize,
  blockImages,
}: {
  autoResize: boolean
  blockImages: boolean
}) {
  return (
    <div className="settings-route-preview" aria-label="图片发送路径预览">
      <div className="settings-route-node">
        <ImageIcon aria-hidden />
        <span>本地原图</span>
      </div>
      <ArrowRight className="settings-route-arrow" aria-hidden />
      <div className="settings-route-node">
        <Minimize2 aria-hidden />
        <span>{blockImages ? '保留在本地' : autoResize ? '最长边 ≤ 2000px' : '保持原始尺寸'}</span>
      </div>
      <ArrowRight className="settings-route-arrow" aria-hidden />
      <div className={blockImages ? 'settings-route-node is-muted' : 'settings-route-node is-end'}>
        {blockImages ? <Lock aria-hidden /> : <Send aria-hidden />}
        <span>{blockImages ? '不会发送给模型' : '进入模型上下文'}</span>
      </div>
    </div>
  )
}

export function ImagesSection({ controller }: { controller: SettingsController }) {
  const section = sectionMeta('images')
  const autoResize = effectiveSetting(controller.settings, 'images.autoResize', true)
  const blockImages = effectiveSetting(controller.settings, 'images.blockImages', false)

  return (
    <SettingsSheet section={section} {...sectionState(controller, 'images')}>
      <ImageRoutePreview autoResize={autoResize} blockImages={blockImages} />
      <SettingRow
        label="自动缩放"
        description={blockImages
          ? '图片不会进入模型，这项暂时不生效。'
          : '发送前把大图缩到 2000 × 2000 以内，避免超出模型视觉限制。'}
        disabled={blockImages}
        {...mainRowState(controller, 'images.autoResize')}
        control={
          <Switch
            checked={autoResize}
            disabled={blockImages}
            onCheckedChange={(checked) => controller.updateSetting('images.autoResize', checked)}
            aria-label="图片自动缩放"
          />
        }
      />
      <SettingRow
        label="禁止发送图片"
        description="开启后图片只留在本地对话里，不会随消息提交给模型。"
        {...mainRowState(controller, 'images.blockImages')}
        control={
          <Switch
            checked={blockImages}
            onCheckedChange={(checked) => controller.updateSetting('images.blockImages', checked)}
            aria-label="禁止发送图片"
          />
        }
      />
    </SettingsSheet>
  )
}

export function RetrySection({ controller }: { controller: SettingsController }) {
  const section = sectionMeta('retry')
  const enabled = effectiveSetting(controller.settings, 'retry.enabled', true)
  const maxRetries = effectiveSetting(controller.settings, 'retry.maxRetries', 3)
  const baseDelay = effectiveSetting(controller.settings, 'retry.baseDelayMs', 2000)
  const schedule = retryDelaySchedule(maxRetries, baseDelay)

  return (
    <SettingsSheet section={section} {...sectionState(controller, 'retry')}>
      <SettingRow
        label="自动重试"
        description="模型调用因网络、限流或临时服务问题失败时，按下面的节奏自动再试。"
        {...mainRowState(controller, 'retry.enabled')}
        control={
          <Switch
            checked={enabled}
            onCheckedChange={(checked) => controller.updateSetting('retry.enabled', checked)}
            aria-label="自动重试"
          />
        }
      />

      <div className={enabled ? 'settings-retry-preview' : 'settings-retry-preview is-disabled'}>
        <div className="settings-retry-preview-head">
          <span>重试节拍</span>
          <small>{enabled ? '等待时间逐次翻倍，单次最长 60 秒' : '关闭后，失败会直接返回错误'}</small>
        </div>
        {enabled ? (
          <div className="settings-retry-points" aria-label="重试等待节奏">
            {schedule.map((point) => (
              <span key={point.attempt} className="settings-retry-point">
                <i aria-hidden>{point.attempt}</i>
                <strong>{formatDelayShort(point.delayMs)}</strong>
                <small>后重试</small>
              </span>
            ))}
          </div>
        ) : (
          <div className="settings-retry-stopped">
            <span>失败</span>
            <ArrowRight aria-hidden />
            <strong>立即报告错误</strong>
          </div>
        )}
      </div>

      <SettingRow
        label="最大重试次数"
        description="超过这个次数后停止自动重试。"
        disabled={!enabled}
        {...mainRowState(controller, 'retry.maxRetries')}
        control={
          <SlotPicker
            label="最大重试次数"
            unit="次"
            max={10}
            value={Math.max(1, Math.min(10, maxRetries))}
            disabled={!enabled}
            onChange={(value) => controller.updateSetting('retry.maxRetries', value)}
          />
        }
      />
      <SettingRow
        label="基础退避"
        description="第一次重试前的等待时间，后续每次按两倍增长。"
        disabled={!enabled}
        layout="stack"
        {...mainRowState(controller, 'retry.baseDelayMs')}
        control={
          <RulerControl
            label="基础退避"
            settingKey="retry.baseDelayMs"
            value={baseDelay}
            min={100}
            max={5000}
            step={100}
            unit="ms"
            defaultValue={2000}
            ticks={[
              { value: 100, label: '0.1s' },
              { value: 1000, label: '1s' },
              { value: 2000, label: '2s' },
              { value: 3000, label: '3s' },
              { value: 5000, label: '5s' },
            ]}
            disabled={!enabled}
            onChange={(value) => controller.updateSetting('retry.baseDelayMs', value)}
          />
        }
      />
    </SettingsSheet>
  )
}

function MessageSequence({ mode, kind }: { mode: 'one-at-a-time' | 'all'; kind: 'steering' | 'followup' }) {
  const steering = kind === 'steering'
  const title = steering ? '连续发送' : '轮中补充'
  if (mode === 'one-at-a-time') {
    return (
      <div className="settings-message-sequence" aria-label={`${title}逐条处理示意`}>
        <span>{steering ? '你发第 1 条' : '你轮中补发第 1 条'}</span>
        <ArrowRight aria-hidden />
        <span>{steering ? 'Agent 完成并回复' : '当前轮完成并回复'}</span>
        <ArrowRight aria-hidden />
        <span>再处理第 2 条</span>
      </div>
    )
  }
  return (
    <div className="settings-message-sequence" aria-label={`${title}全部接受示意`}>
      <span>{steering ? '你连续发 1 · 2 · 3' : '你轮中补发 1 · 2 · 3'}</span>
      <ArrowRight aria-hidden />
      <span>一起进入收件队列</span>
      <ArrowRight aria-hidden />
      <span>{steering ? 'Agent 依次消化' : '当前轮后依次消化'}</span>
    </div>
  )
}

export function InteractionSection({ controller }: { controller: SettingsController }) {
  const section = sectionMeta('interaction')
  const steering = effectiveSetting(controller.settings, 'steeringMode', 'one-at-a-time') as 'one-at-a-time' | 'all'
  const followUp = effectiveSetting(controller.settings, 'followUpMode', 'one-at-a-time') as 'one-at-a-time' | 'all'

  return (
    <SettingsSheet section={section} {...sectionState(controller, 'interaction')}>
      <SettingRow
        label="连续发送多条消息"
        description="你一口气发来多条消息时，Agent 是在完成一条后继续下一条，还是一次接收整个队列。"
        layout="stack"
        {...mainRowState(controller, 'steeringMode')}
        control={
          <div className="settings-interaction-control">
            <SegmentedControl
              name="steering-mode"
              ariaLabel="转向模式"
              variant="tiles"
              value={steering}
              options={[
                {
                  value: 'one-at-a-time',
                  label: '逐条处理',
                  description: '先完成并回复第一条，再接收队列中的第二条。',
                },
                {
                  value: 'all',
                  label: '全部接受',
                  description: '连续发送的消息一起进入队列，由 Agent 依次处理。',
                },
              ]}
              onChange={(value) => controller.updateSetting('steeringMode', value)}
            />
            <MessageSequence kind="steering" mode={steering} />
          </div>
        }
      />

      <SettingRow
        label="轮次进行中补充要求"
        description="Agent 正在工作时补发的要求，如何进入当前轮次之后的队列。"
        layout="stack"
        {...mainRowState(controller, 'followUpMode')}
        control={
          <div className="settings-interaction-control">
            <SegmentedControl
              name="follow-up-mode"
              ariaLabel="追补模式"
              variant="tiles"
              value={followUp}
              options={[
                {
                  value: 'one-at-a-time',
                  label: '结束后逐条处理',
                  description: '先收下补充要求，当前轮完成后再逐条处理。',
                },
                {
                  value: 'all',
                  label: '全部接收',
                  description: '把轮中补发的要求全部放进队列，随后依序执行。',
                },
              ]}
              onChange={(value) => controller.updateSetting('followUpMode', value)}
            />
            <MessageSequence kind="followup" mode={followUp} />
          </div>
        }
      />
      <InterfaceSoundSettings />
    </SettingsSheet>
  )
}

export function ReasoningSection({ controller }: { controller: SettingsController }) {
  const section = sectionMeta('reasoning')
  const sessionId = useSessionStore((store) => store.sessionId)
  const thinkingLevel = useChatStore((store) => store.thinkingLevel)
  const setThinkingLevel = useChatStore((store) => store.setThinkingLevel)
  const [availableLevels, setAvailableLevels] = useState<string[] | null>(null)

  useEffect(() => {
    if (!sessionId) {
      setAvailableLevels(null)
      return
    }
    let alive = true
    void api.getThinkingLevels(sessionId)
      .then((result) => {
        if (alive) setAvailableLevels(result.available)
      })
      .catch(() => {
        if (alive) setAvailableLevels(null)
      })
    return () => {
      alive = false
    }
  }, [sessionId])

  const levelDescription = !sessionId
    ? '打开一个会话后，可以在这里切换当前会话的思考档位。'
    : availableLevels
      ? `当前模型支持 ${availableLevels.map(thinkingLevelLabel).join(' / ')}。不支持的档位不会接受选择。`
      : '当前模型没有返回可用档位；无法确认的档位会保持原值。'

  const budgets = [
    { key: 'thinkingBudgets.minimal', label: '极简', min: 0, max: 32000, step: 512, defaultValue: 1024 },
    { key: 'thinkingBudgets.low', label: '低', min: 0, max: 64000, step: 512, defaultValue: 2048 },
    { key: 'thinkingBudgets.medium', label: '中', min: 0, max: 128000, step: 1024, defaultValue: 8192 },
    { key: 'thinkingBudgets.high', label: '高', min: 0, max: 256000, step: 1024, defaultValue: 16384 },
  ] as const

  return (
    <SettingsSheet section={section} {...sectionState(controller, 'reasoning')}>
      <SettingRow
        label="当前会话档位"
        description={levelDescription}
        meta="当前会话"
        disabled={!sessionId}
        layout="stack"
        control={
          <SegmentedControl
            name="current-thinking-level"
            ariaLabel="当前会话思考档位"
            variant="ladder"
            disabled={!sessionId}
            value={thinkingLevel}
            options={THINKING_LEVELS.map((item) => ({
              value: item.value,
              label: item.label,
              disabled: availableLevels !== null && !availableLevels.includes(item.value),
            }))}
            onChange={(value) => setThinkingLevel(value)}
          />
        }
      />

      <div className="settings-budget-module">
        <div className="settings-budget-head">
          <div>
            <p className="settings-budget-title">新会话预算阶梯</p>
            <p className="settings-budget-desc">每个档位只在对应思考强度下使用，数值越高会允许更多推理 token。</p>
          </div>
          <ScopeTag>新会话生效</ScopeTag>
        </div>

        {budgets.map((budget) => {
          const value = effectiveSetting(controller.settings, budget.key, budget.defaultValue)
          const rowState = mainRowState(controller, budget.key)
          return (
            <SettingRow
              key={budget.key}
              label={budget.label}
              description={`${formatTokenCompact(value)} tokens`}
              layout="stack"
              {...rowState}
              control={
                <RulerControl
                  label={`思考预算 · ${budget.label}`}
                  settingKey={budget.key}
                  value={value}
                  min={budget.min}
                  max={budget.max}
                  step={budget.step}
                  unit="token"
                  defaultValue={budget.defaultValue}
                  ticks={[
                    { value: 0, label: '0' },
                    { value: budget.max / 2, label: formatTokenCompact(budget.max / 2) },
                    { value: budget.max, label: formatTokenCompact(budget.max) },
                  ]}
                  onChange={(next) => controller.updateSetting(budget.key, next)}
                />
              }
            />
          )
        })}
      </div>

      <div className="settings-readonly-note" role="note">
        <span>输出上限与温度</span>
        <strong>由模型目录与 provider 决定</strong>
      </div>
    </SettingsSheet>
  )
}
