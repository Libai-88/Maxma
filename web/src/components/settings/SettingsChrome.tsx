import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  AlertCircle,
  Check,
  Loader2,
  RotateCcw,
  Search,
  X,
} from 'lucide-react'
import {
  SETTINGS_GROUP_ORDER,
  SETTINGS_SECTIONS,
  searchSettingsSections,
  sectionMeta,
  type SettingsSectionKey,
} from '@/lib/settingsCatalog'
import { cn } from '@/lib/utils'
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover'
import { EmptyState } from '@/components/common/EmptyState'
import { useScrollFade } from '@/lib/useScrollFade'
import type { SettingsChangeItem, SettingsSaveError } from '@/hooks/useSettingsController'

function savedTimeLabel(timestamp: number): string {
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestamp))
}

export function SettingsUtilityLinks() {
  return (
    <nav className="settings-utilities" aria-label="相关工具">
      <Link to="/appearance">外观</Link>
      <Link to="/metrics">运行指标</Link>
      <Link to="/activity">活动</Link>
    </nav>
  )
}

export function SettingsSaveReceipt({
  pendingCount,
  saveErrors,
  lastSavedAt,
  changes,
  onRetry,
}: {
  pendingCount: number
  saveErrors: Record<string, SettingsSaveError>
  lastSavedAt: number | null
  changes: SettingsChangeItem[]
  onRetry: (id: string) => void
}) {
  const changeListRef = useScrollFade<HTMLDivElement>()
  const failed = Object.values(saveErrors)
  const savedText = lastSavedAt ? `已保存 ${savedTimeLabel(lastSavedAt)}` : '自动保存已开启'
  const stateText = failed.length > 0
    ? `${failed.length} 项保存失败`
    : pendingCount > 0
      ? `正在保存 ${pendingCount} 项`
      : savedText
  const changeText = changes.length > 0 ? ` · ${changes.length} 项已改动` : ''

  return (
    <Popover>
      <PopoverTrigger className="settings-receipt-trigger">
        <span className={cn('settings-receipt-icon', failed.length > 0 && 'is-error', pendingCount > 0 && 'is-pending')} aria-hidden>
          {failed.length > 0 ? <AlertCircle />
            : pendingCount > 0 ? <Loader2 className="animate-spin" />
              : <Check />}
        </span>
        <span className="settings-receipt-text" aria-live="polite">
          {stateText}{changeText}
        </span>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} className="settings-change-popover">
        {failed.length > 0 ? (
          <div className="settings-receipt-errors" role="alert">
            {failed.map((item) => (
              <div key={item.id} className="settings-receipt-error-row">
                <span>
                  <strong>{item.label}</strong>
                  <small>{item.message}</small>
                </span>
                <button type="button" className="settings-text-action" onClick={() => onRetry(item.id)}>
                  重试
                </button>
              </div>
            ))}
          </div>
        ) : null}

        <PopoverHeader className="settings-change-head">
          <PopoverTitle>改动清单</PopoverTitle>
          <PopoverDescription>
            {changes.length > 0 ? `${changes.length} 项正在使用非默认值。` : '所有设置都使用默认值。'}
          </PopoverDescription>
        </PopoverHeader>

        {changes.length > 0 ? (
          <div ref={changeListRef} className="settings-change-list scroll-fade">
            {changes.map((item) => (
              <div key={item.id} className="settings-change-item">
                <span className="settings-change-section">{sectionMeta(item.section).label}</span>
                <span className="settings-change-copy">
                  <strong>{item.label}</strong>
                  <small>{item.valueText}</small>
                </span>
                <button
                  type="button"
                  className="settings-change-reset"
                  onClick={item.reset}
                  aria-label={`将${item.label}恢复默认`}
                >
                  <RotateCcw aria-hidden />
                  恢复
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="settings-change-empty">
            <Check aria-hidden />
            <span>没有需要恢复的项目</span>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

export function SettingsNavigation({
  activeSection,
  onSelect,
  changedSections,
  summaries,
}: {
  activeSection: SettingsSectionKey
  onSelect: (section: SettingsSectionKey) => void
  changedSections: ReadonlySet<SettingsSectionKey>
  summaries: Record<SettingsSectionKey, string>
}) {
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const mapRef = useScrollFade<HTMLElement>()
  const filtered = searchSettingsSections(query)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      event.preventDefault()
      inputRef.current?.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const mobileValue = filtered.length === 0
    ? ''
    : filtered.some((item) => item.key === activeSection)
      ? activeSection
      : filtered[0]!.key

  return (
    <aside ref={mapRef} className="settings-map scroll-fade" aria-label="设置分区">
      <div className="settings-search">
        <Search aria-hidden />
        <input
          ref={inputRef}
          type="search"
          value={query}
          placeholder="查找设置"
          aria-label="查找设置"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              setQuery('')
              event.currentTarget.blur()
            }
          }}
        />
        {query ? (
          <button type="button" className="settings-search-clear" aria-label="清空搜索" onClick={() => setQuery('')}>
            <X aria-hidden />
          </button>
        ) : (
          <kbd>/</kbd>
        )}
      </div>

      <select
        className="settings-section-picker"
        aria-label="设置分区"
        value={mobileValue}
        onChange={(event) => onSelect(event.target.value as SettingsSectionKey)}
      >
        {filtered.length === 0 ? <option value="">没有匹配的设置</option> : null}
        {SETTINGS_GROUP_ORDER.map((group) => {
          const sections = filtered.filter((item) => item.group === group)
          if (sections.length === 0) return null
          return (
            <optgroup key={group} label={group}>
              {sections.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
            </optgroup>
          )
        })}
      </select>

      <div className="settings-map-desktop">
        {query.trim() && filtered.length === 0 ? (
          <EmptyState
            className="settings-search-empty"
            variant="inline"
            title={`没有找到“${query.trim()}”`}
            hint="可以试试“缓存”“重试”“工作目录”或“日志”。"
          />
        ) : null}

        {query.trim() && filtered.length > 0 ? (
          <div className="settings-search-results" aria-label="搜索结果">
            <p className="settings-nav-heading">搜索结果 · {filtered.length}</p>
            {filtered.map((item) => {
              const active = activeSection === item.key
              return (
                <button
                  key={item.key}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  className={cn('settings-search-result', active && 'is-active')}
                  onClick={() => onSelect(item.key)}
                >
                  <span>{item.label}</span>
                  <small>{item.group} · {item.desc}</small>
                </button>
              )
            })}
          </div>
        ) : null}

        {!query.trim()
          ? SETTINGS_GROUP_ORDER.map((group) => (
              <div key={group} className="settings-nav-group">
                <p className="settings-nav-heading">{group}</p>
                {SETTINGS_SECTIONS.filter((item) => item.group === group).map((item) => {
                  const active = activeSection === item.key
                  return (
                    <button
                      key={item.key}
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      className={cn('settings-nav-item', active && 'is-active')}
                      onClick={() => onSelect(item.key)}
                    >
                      <span className="settings-nav-label">{item.label}</span>
                      {changedSections.has(item.key) ? (
                        <span className="settings-nav-changed" aria-label="有改动" />
                      ) : null}
                      {active ? <span className="settings-nav-summary">{summaries[item.key]}</span> : null}
                    </button>
                  )
                })}
              </div>
            ))
          : null}
      </div>
    </aside>
  )
}
