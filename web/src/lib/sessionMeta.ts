/**
 * 会话在界面上对人怎么说：叫什么、什么时候聊的、找不找得到。
 *
 * 2026-11-29 收口：标题口径原本散在三处且互不一致——
 *   页头（ChatHeader）三档回退：名字 → 首条消息 → 新会话/id；
 *   并行标签（SessionTabs）只认名字，没名字就直接露 id；
 *   会话抽屉（SessionDrawer）和 Quick Chat 下拉又是另一套。
 * 于是同一个空会话，页头写「新会话」、标签写「会话 7ea009」，用户以为串台了。
 * 这里把口径收成一份，界面只从这里取。
 */

import type { SessionInfo } from '@/types'
import { stripAtFileMarkers, stripInjectedContext } from '@/utils/references'

/** 能算标题的最小信息面；组件可以只传自己手上有的字段。 */
export interface SessionTitleSource {
  session_id: string
  name?: string
  const_name?: string
  preview?: string
  message_count?: number
}

/** 压成一行：预览来自首条用户消息，可能带换行与连续空格。 */
function squeeze(text?: string): string {
  return (text ?? '').replace(/\s+/g, ' ').trim()
}

/**
 * 首条消息预览可能来自 @file 展开后的 pi 历史：不能把文件正文摊进标题。
 * 完整块先还原成 @路径；预览被截断、只剩开标签时也只留「前缀 + @路径」。
 */
export function sessionPreview(text?: string): string {
  const cleaned = stripInjectedContext(stripAtFileMarkers(text ?? ''))
  const open = cleaned.indexOf('<file ')
  if (open < 0) return squeeze(cleaned)
  const name = /^<file name="([^"]+)"/.exec(cleaned.slice(open))?.[1]
  return squeeze(cleaned.slice(0, open) + (name ? `@${name}` : ''))
}

/**
 * 三档回退，越靠前越「人话」：
 *   1. 用户设的名字
 *   2. 内置会话名（如「普通回复」这类 const 会话）
 *   3. 首条用户消息的预览
 *   4. 没聊过 → 新会话；聊过却没名字 → 会话 <id 前 8 位>
 */
export function sessionTitle(info: SessionTitleSource | null | undefined): string {
  if (!info) return '新会话'
  const named = sessionPreview(info.name)
  if (named) return named
  const constName = squeeze(info.const_name)
  if (constName) return constName
  const preview = sessionPreview(info.preview)
  if (preview) return preview
  if ((info.message_count ?? 0) > 0) return `会话 ${info.session_id.slice(0, 8)}`
  return '新会话'
}

/** 标签上最多排多少字；再长就该交给 CSS 省略号，而不是把标点留在末尾。 */
const TAB_LABEL_MAX = 14

/**
 * 并行会话标签专用的短标题。
 *
 * 标签在 829 窗口下只有约 104px 的文字区（约 8 个汉字），
 * 直接摆整句 `sessionTitle()` 的结果，会被 CSS 从句子中间切断——
 * 「收到图片请只回复 OK，不要描…」。这里先取首句（问句能保留问号，
 * 那是最有区分度的一个字），超长再截断并去掉末尾标点，切得整齐一点。
 * 全量标题仍在 `title` 属性里，这里只负责「一眼能分辨」。
 */
export function tabLabel(info: SessionTitleSource | null | undefined): string {
  const title = sessionTitle(info)
  const firstBreak = title.search(/[。！？；!?;\n]/)
  const sentence = (firstBreak >= 0 ? title.slice(0, firstBreak + 1) : title).trim()
  if (sentence.length <= TAB_LABEL_MAX) return sentence
  const cut = sentence.slice(0, TAB_LABEL_MAX).replace(/[\s，,、：:；;。！？!?]+$/u, '')
  return `${cut || sentence.slice(0, TAB_LABEL_MAX)}…`
}

/** 抽屉里的搜索：名字、内置名、首条消息、会话 id 都算命中，空查询原样返回。 */
export function filterSessions<T extends SessionTitleSource>(sessions: T[], query: string): T[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return sessions
  return sessions.filter((session) =>
    [session.name, session.const_name, session.preview, session.session_id]
      .some((field) => (field ?? '').toLowerCase().includes(needle)),
  )
}

function pad(value: number): string {
  return value < 10 ? `0${value}` : String(value)
}

/**
 * 列表右侧的时间戳：越近说得越细，越远只留日期。
 * 没有可用时间（旧数据没有 last_active）时返回空串，界面据此不占位。
 */
export function formatSessionWhen(ms?: number | null, now: number = Date.now()): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return ''
  const diff = now - ms
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.max(1, Math.floor(diff / 60_000))} 分钟前`

  const at = new Date(ms)
  const ref = new Date(now)
  const sameDay =
    at.getFullYear() === ref.getFullYear() &&
    at.getMonth() === ref.getMonth() &&
    at.getDate() === ref.getDate()
  if (sameDay) return `${Math.floor(diff / 3_600_000)} 小时前`

  const yesterday = new Date(ref)
  yesterday.setDate(ref.getDate() - 1)
  const isYesterday =
    at.getFullYear() === yesterday.getFullYear() &&
    at.getMonth() === yesterday.getMonth() &&
    at.getDate() === yesterday.getDate()
  if (isYesterday) return '昨天'

  if (at.getFullYear() === ref.getFullYear()) return `${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
}

/** 会话最近一次活动时间；活会话给 last_active，历史会话只有 created_at。 */
export function sessionWhen(info: Pick<SessionInfo, 'last_active' | 'created_at'> | null | undefined): number | null {
  if (!info) return null
  const active = typeof info.last_active === 'number' ? info.last_active : null
  if (active && Number.isFinite(active)) return active
  const created = typeof info.created_at === 'number'
    ? info.created_at
    : typeof info.created_at === 'string'
      ? Date.parse(info.created_at)
      : Number.NaN
  return Number.isFinite(created) ? created : null
}
