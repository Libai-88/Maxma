import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { AlertCircle, Loader2, Minus, Plus, RotateCcw } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { SettingsSectionMeta } from '@/lib/settingsCatalog'

export function ScopeTag({ children }: { children: ReactNode }) {
  return <span className="settings-scope-tag">{children}</span>
}

export function SettingsPanelError({
  message,
  onRetry,
}: {
  message: string
  onRetry?: () => void
}) {
  return (
    <div className="settings-inline-error" role="alert">
      <AlertCircle aria-hidden />
      <span>{message}</span>
      {onRetry ? (
        <button type="button" className="settings-text-action" onClick={onRetry}>
          重新读取
        </button>
      ) : null}
    </div>
  )
}

export function SettingsSheet({
  section,
  modifiedCount = 0,
  onResetSection,
  error,
  children,
}: {
  section: SettingsSectionMeta
  modifiedCount?: number
  onResetSection?: () => void
  error?: ReactNode
  children: ReactNode
}) {
  const titleId = `settings-section-${section.key}`
  return (
    <section className="settings-sheet" aria-labelledby={titleId}>
      <header className="settings-sheet-head">
        <div className="settings-sheet-heading">
          <span className="settings-sheet-group">{section.group}</span>
          <div className="settings-sheet-title-line">
            <h2 id={titleId} className="settings-sheet-title">{section.label}</h2>
            <ScopeTag>{section.scope}</ScopeTag>
          </div>
          <p className="settings-sheet-desc">{section.desc}</p>
        </div>
        {modifiedCount > 0 && onResetSection ? (
          <button type="button" className="settings-reset-section" onClick={onResetSection}>
            恢复本区默认
          </button>
        ) : null}
      </header>
      {error}
      <div className="settings-sheet-body">{children}</div>
    </section>
  )
}

export function SettingRow({
  label,
  description,
  meta,
  modified = false,
  pending = false,
  disabled = false,
  layout = 'inline',
  control,
  onReset,
  resetLabel = '恢复默认',
  error,
  children,
}: {
  label: string
  description?: ReactNode
  meta?: ReactNode
  modified?: boolean
  pending?: boolean
  disabled?: boolean
  layout?: 'inline' | 'stack'
  control?: ReactNode
  onReset?: () => void
  resetLabel?: string
  error?: { message: string; onRetry?: () => void }
  children?: ReactNode
}) {
  return (
    <div
      className={cn(
        'settings-row',
        layout === 'stack' && 'settings-row--stack',
        modified && 'is-modified',
        disabled && 'is-disabled',
      )}
      data-modified={modified ? 'true' : undefined}
    >
      <div className="settings-row-copy">
        <div className="settings-row-label-line">
          <p className="settings-row-label">{label}</p>
          {modified ? <span className="settings-modified-mark" aria-label="已修改" /> : null}
          {pending ? (
            <span className="settings-row-pending" role="status">
              <Loader2 className="animate-spin" aria-hidden />
              保存中
            </span>
          ) : null}
          {meta ? <span className="settings-row-meta">{meta}</span> : null}
          {onReset ? (
            <button
              type="button"
              className="settings-row-reset"
              onClick={onReset}
              aria-label={`${label}，${resetLabel}`}
            >
              <RotateCcw aria-hidden />
              {resetLabel}
            </button>
          ) : null}
        </div>
        {description ? <div className="settings-row-desc">{description}</div> : null}
        {error ? (
          <p className="settings-row-error" role="alert">
            保存失败：{error.message}
            {error.onRetry ? (
              <button type="button" className="settings-text-action" onClick={error.onRetry}>重试</button>
            ) : null}
          </p>
        ) : null}
      </div>
      {control ? <div className="settings-row-control">{control}</div> : null}
      {children ? <div className="settings-row-extra">{children}</div> : null}
    </div>
  )
}

export interface SegmentOption<T extends string> {
  value: T
  label: string
  description?: string
  disabled?: boolean
}

export function SegmentedControl<T extends string>({
  name,
  value,
  options,
  onChange,
  ariaLabel,
  variant = 'compact',
  disabled = false,
}: {
  name: string
  value: T
  options: readonly SegmentOption<T>[]
  onChange: (value: T) => void
  ariaLabel: string
  variant?: 'compact' | 'tiles' | 'ladder'
  disabled?: boolean
}) {
  return (
    <fieldset className={cn('settings-segmented', `settings-segmented--${variant}`)} disabled={disabled}>
      <legend className="sr-only">{ariaLabel}</legend>
      {options.map((option) => {
        const checked = value === option.value
        return (
          <label
            key={option.value}
            className={cn(
              'settings-segment',
              checked && 'is-active',
              (disabled || option.disabled) && 'is-disabled',
            )}
          >
            <input
              type="radio"
              className="sr-only"
              name={name}
              value={option.value}
              checked={checked}
              disabled={disabled || option.disabled}
              onChange={() => onChange(option.value)}
            />
            <span className="settings-segment-label">{option.label}</span>
            {option.description ? <span className="settings-segment-desc">{option.description}</span> : null}
          </label>
        )
      })}
    </fieldset>
  )
}

export interface RulerTick {
  value: number
  label: string
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function percent(value: number, min: number, max: number): number {
  if (max <= min) return 0
  return clamp(((value - min) / (max - min)) * 100, 0, 100)
}

export function RulerControl({
  label,
  settingKey,
  value,
  min,
  max,
  step,
  unit,
  defaultValue,
  ticks,
  onChange,
  disabled = false,
  formatValue = (number) => number.toLocaleString('en-US'),
}: {
  label: string
  /** 稳定的设置键，供自动化验证定位；无障碍名称使用可见中文 label。 */
  settingKey: string
  value: number
  min: number
  max: number
  step: number
  unit: string
  defaultValue?: number
  ticks?: readonly RulerTick[]
  onChange: (value: number) => void
  disabled?: boolean
  formatValue?: (value: number) => string
}) {
  const safeValue = Number.isFinite(value) ? value : min
  const visualValue = clamp(safeValue, min, max)
  const [draft, setDraft] = useState(String(safeValue))
  useEffect(() => {
    setDraft(String(safeValue))
  }, [safeValue])

  const fill = percent(visualValue, min, max)
  const defaultPosition = defaultValue === undefined ? null : percent(defaultValue, min, max)
  const style = {
    '--ruler-fill': `${fill}%`,
    ...(defaultPosition === null ? {} : { '--ruler-default': `${defaultPosition}%` }),
  } as CSSProperties

  const stepBy = (direction: -1 | 1) => {
    onChange(clamp(visualValue + step * direction, min, max))
  }

  const onNumberChange = (raw: string) => {
    setDraft(raw)
    if (raw.trim() === '') return
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed >= min && parsed <= max) onChange(parsed)
  }

  const commitNumber = () => {
    const parsed = Number(draft)
    const next = draft.trim() !== '' && Number.isFinite(parsed)
      ? clamp(parsed, min, max)
      : visualValue
    setDraft(String(next))
    if (next !== value) onChange(next)
  }

  const draftParsed = Number(draft)
  const draftValid = draft.trim() !== ''
    && Number.isFinite(draftParsed)
    && draftParsed >= min
    && draftParsed <= max

  return (
    <div className={cn('settings-ruler', disabled && 'is-disabled')} style={style}>
      <div className="settings-ruler-head">
        <button
          type="button"
          className="settings-step-button"
          disabled={disabled || visualValue <= min}
          aria-label={`${label} 减少`}
          onClick={() => stepBy(-1)}
        >
          <Minus aria-hidden />
        </button>
        <label className="settings-number-field">
          <input
            type="number"
            aria-label={label}
            aria-invalid={draftValid ? undefined : true}
            data-setting-key={settingKey}
            min={min}
            max={max}
            step={step}
            disabled={disabled}
            value={draft}
            onChange={(event) => onNumberChange(event.target.value)}
            onBlur={commitNumber}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur()
              if (event.key === 'Escape') {
                setDraft(String(safeValue))
                event.preventDefault()
              }
            }}
          />
          <span>{unit}</span>
        </label>
        <button
          type="button"
          className="settings-step-button"
          disabled={disabled || visualValue >= max}
          aria-label={`${label} 增加`}
          onClick={() => stepBy(1)}
        >
          <Plus aria-hidden />
        </button>
      </div>
      <div className="settings-ruler-track">
        <span className="settings-ruler-rail" aria-hidden />
        <span className="settings-ruler-fill" aria-hidden />
        {defaultPosition === null ? null : (
          <span
            className="settings-ruler-default"
            aria-hidden
            title={`默认 ${formatValue(defaultValue!)} ${unit}`}
          />
        )}
        <input
          type="range"
          className="settings-range"
          aria-label={`${label} 滑杆`}
          aria-valuetext={`${formatValue(visualValue)} ${unit}`}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          value={visualValue}
          onChange={(event) => onChange(Number(event.target.value))}
        />
      </div>
      {ticks && ticks.length > 0 ? (
        <div className="settings-ruler-ticks" aria-hidden>
          {ticks.map((tick) => (
            <span
              key={tick.value}
              style={{ left: `${percent(tick.value, min, max)}%` }}
            >
              {tick.label}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export function DraftNumberField({
  ariaLabel,
  value,
  min,
  max,
  step = 1,
  suffix,
  onCommit,
  disabled = false,
}: {
  ariaLabel: string
  value: number
  min: number
  max: number
  step?: number
  suffix?: string
  onCommit: (value: number) => void
  disabled?: boolean
}) {
  const [draft, setDraft] = useState(String(value))

  useEffect(() => {
    setDraft(String(value))
  }, [value])

  const commit = () => {
    const parsed = Number(draft)
    if (!Number.isFinite(parsed)) {
      setDraft(String(value))
      return
    }
    const next = clamp(parsed, min, max)
    setDraft(String(next))
    if (next !== value) onCommit(next)
  }

  return (
    <span className={cn('settings-draft-number', 'w-24', disabled && 'is-disabled')}>
      <input
        type="number"
        aria-label={ariaLabel}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
          if (event.key === 'Escape') {
            setDraft(String(value))
            event.currentTarget.blur()
          }
        }}
      />
      {suffix ? <span>{suffix}</span> : null}
    </span>
  )
}

export function SlotPicker({
  value,
  max = 8,
  unit = '路',
  disabled = false,
  onChange,
  label = '最大并行',
}: {
  value: number
  max?: number
  unit?: string
  disabled?: boolean
  onChange: (value: number) => void
  label?: string
}) {
  return (
    <div className={cn('settings-slots', disabled && 'is-disabled')}>
      <div className="settings-slot-bars" role="group" aria-label={label}>
        {Array.from({ length: max }, (_, index) => {
          const slot = index + 1
          const active = slot <= value
          return (
            <button
              key={slot}
              type="button"
              className={cn('settings-slot', active && 'is-active')}
              aria-label={`${label} ${slot} ${unit}`}
              aria-pressed={slot === value}
              disabled={disabled}
              onClick={() => onChange(slot)}
            >
              <span aria-hidden>{slot}</span>
            </button>
          )
        })}
      </div>
      <span className="settings-slot-readout">{value} {unit}</span>
    </div>
  )
}

export function InlineNotice({
  tone = 'neutral',
  children,
}: {
  tone?: 'neutral' | 'warning'
  children: ReactNode
}) {
  return <div className={cn('settings-notice', tone === 'warning' && 'is-warning')}>{children}</div>
}
