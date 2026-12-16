import { Check } from 'lucide-react'

import { surfaceCard } from '@/components/ui/surface'
import { showToast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { useFrontendStore } from '@/stores/frontend'
import type { FrontendId } from '@/lib/frontend'

const OPTIONS: Array<{
  id: FrontendId
  name: string
  tag: string
  desc: string
}> = [
  {
    id: 'kanna',
    name: 'Kanna 风格',
    tag: '默认',
    desc: '轻量阅读布局、会话直列侧栏与悬浮输入区。',
  },
  {
    id: 'classic',
    name: '经典 Maxma',
    tag: '稳定',
    desc: '保留现有侧栏、页面密度与工作台布局。',
  },
]

export function FrontendPicker() {
  const frontend = useFrontendStore((state) => state.frontend)
  const setFrontend = useFrontendStore((state) => state.setFrontend)
  const saving = useFrontendStore((state) => state.saving)

  const choose = async (id: FrontendId) => {
    if (id === frontend) return
    const saved = await setFrontend(id)
    if (!saved) {
      showToast('界面已切换，但保存到本地服务失败；重启后可能恢复上次选择', 'warning')
    }
  }

  return (
    <section className={`${surfaceCard} p-5`}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-heading text-section font-medium text-foreground">界面风格</h2>
        <span className="nd-meta">{frontend === 'kanna' ? 'Kanna 风格' : '经典 Maxma'}</span>
      </div>
      <p className="mt-1.5 max-w-[58ch] text-caption leading-relaxed text-muted-foreground">
        两套界面共享同一后端与会话数据，切换立即生效，可随时回退。
      </p>
      <div className="frontend-choice-grid">
        {OPTIONS.map((option) => {
          const active = frontend === option.id
          return (
            <button
              key={option.id}
              type="button"
              aria-pressed={active}
              disabled={saving && !active}
              onClick={() => void choose(option.id)}
              className={cn('frontend-choice', active && 'is-active')}
            >
              <span className={`frontend-choice-preview frontend-choice-preview--${option.id}`} aria-hidden="true">
                <span className="frontend-mini-sidebar">
                  <span />
                  <span />
                  <span />
                </span>
                <span className="frontend-mini-main">
                  <span className="frontend-mini-line" />
                  <span className="frontend-mini-line frontend-mini-line--short" />
                  <span className="frontend-mini-composer" />
                </span>
              </span>
              <span className="frontend-choice-copy">
                <span className="frontend-choice-title">
                  {option.name}
                  <span className="frontend-choice-tag">{option.tag}</span>
                  {active && <Check className="ml-auto size-3.5 shrink-0" aria-hidden="true" />}
                </span>
                <span className="frontend-choice-desc">{option.desc}</span>
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )
}
