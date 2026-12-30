import { api } from '@/api'
import { backendMessagesToTurns, type BackendMessage } from '@/hooks/chatTurns'
import { safeGetItem, safeSetItem } from '@/lib/storage'
import { stripAtFileMarkers, stripInjectedContext } from '@/utils/references'

type SessionTree = Awaited<ReturnType<typeof api.getSessionTree>>
type TreeEntry = SessionTree['tree'][number]

export interface StoryboardLink {
  sourceId: string
  branchId: string
  entryId: string
}

export interface StoryboardSeed {
  text: string
  laterPrompts: number
}

const STORAGE_KEY = 'maxma.conversation-storyboards'
const PAGE_SIZE = 80

export function readStoryboards(): StoryboardLink[] {
  try {
    const saved: unknown = JSON.parse(safeGetItem(STORAGE_KEY) ?? '[]')
    if (!Array.isArray(saved)) return []
    return saved.filter((item): item is StoryboardLink => !!item &&
      typeof item.sourceId === 'string' && typeof item.branchId === 'string' && typeof item.entryId === 'string')
  } catch {
    return []
  }
}

export function saveStoryboard(link: StoryboardLink) {
  safeSetItem(STORAGE_KEY, JSON.stringify([link, ...readStoryboards().filter((item) => item.branchId !== link.branchId)].slice(0, 80)))
}

export function storyboardPrompt(preview: string) {
  return stripInjectedContext(stripAtFileMarkers(preview.replace(/^user:\s*/, '')))
    .replace(/（\d{4}-\d{2}-\d{2} [A-Za-z]{3} \d{2}:\d{2}）.*$/, '')
    .trim() || '图片消息'
}

export function preferredStoryboardEntry(entriesNewestFirst: ReturnType<typeof activeStoryboardEntries>, seed: StoryboardSeed) {
  const entry = entriesNewestFirst[seed.laterPrompts]
  if (!entry) return ''
  const text = seed.text.replace(/\s+/g, ' ').trim()
  const preview = storyboardPrompt(entry.preview)
  if (text === preview) return entry.id
  if (preview.endsWith('…') && text.startsWith(preview.slice(0, -1))) return entry.id
  return ''
}

export function activeStoryboardEntries(tree: SessionTree) {
  const nodes = new Map<string, TreeEntry>()
  const pending = [...tree.tree]
  while (pending.length > 0) {
    const node = pending.pop()!
    nodes.set(node.id, node)
    pending.push(...node.children as TreeEntry[])
  }
  const path: TreeEntry[] = []
  const visited = new Set<string>()
  let id = tree.leaf_id
  while (id && !visited.has(id)) {
    const node = nodes.get(id)
    if (!node) break
    visited.add(id)
    if (node.type === 'message' && node.role === 'user') path.push(node)
    id = node.parentId
  }
  return path.reverse()
}

/** Import the exact ancestor chain so a reopened branch starts at the selected cut. */
export async function createStoryboard(sourceId: string, entryId: string, cwd?: string): Promise<StoryboardLink> {
  const { entries, leaf_id } = await api.getEntries(sourceId)
  const nodes = new Map<string, { id: string; parentId: string | null }>()
  for (const entry of entries) {
    if (entry && typeof entry === 'object' && 'id' in entry && typeof entry.id === 'string' &&
      'parentId' in entry && (entry.parentId === null || typeof entry.parentId === 'string')) {
      nodes.set(entry.id, entry as { id: string; parentId: string | null })
    }
  }
  const prefix: Array<{ id: string; parentId: string | null }> = []
  const seen = new Set<string>()
  let at = leaf_id
  let selected = false
  while (at && !seen.has(at)) {
    const entry = nodes.get(at)
    if (!entry) break
    seen.add(at)
    if (at === entryId) selected = true
    if (selected) prefix.push(entry)
    at = entry.parentId
  }
  if (!selected || at !== null) throw new Error('无法取得这句消息之前的完整上下文。')
  const content = prefix.reverse().map((entry) => JSON.stringify(entry)).join('\n')
  const result = await api.importSession(content, '分镜 · B 轨', cwd)
  return { sourceId, branchId: result.session_id, entryId }
}

function matchesAnchor(message: BackendMessage, node: TreeEntry) {
  const flat = (message.blocks?.filter((block) => block.type === 'text').map((block) => block.text ?? '').join(' ') || message.content)
    .replace(/\s+/g, ' ').trim()
  const preview = flat.length > 80 ? `${flat.slice(0, 80)}…` : flat
  return node.preview === `user: ${preview}`
}

export async function loadStoryboardSide(sessionId: string, entryId: string, tree?: SessionTree) {
  const path = activeStoryboardEntries(tree ?? await api.getSessionTree(sessionId))
  const selected = path.findIndex((entry) => entry.id === entryId)
  if (selected < 0) throw new Error('当前会话已切到另一条路径，找不到这个分叉点。')
  let laterQuestions = path.length - selected - 1
  let before: number | undefined
  const following: BackendMessage[][] = []

  for (;;) {
    const page = await api.getMessages(sessionId, PAGE_SIZE, before)
    const start = page.start_index ?? Math.max(0, (before ?? page.total ?? page.messages.length) - page.messages.length)
    for (let index = page.messages.length - 1; index >= 0; index--) {
      const message = page.messages[index]
      if (message.role !== 'human' || laterQuestions-- > 0) continue
      if (!matchesAnchor(message, path[selected])) throw new Error('这个分叉点和当前消息历史无法对齐。')
      const items = [message, ...page.messages.slice(index + 1), ...following.reverse().flat()]
      const turns = backendMessagesToTurns(sessionId, items, start + index)
      // 分出的会话可以先追加一条新方向。原问题在共享轨显示，空轮不占片段。
      const nextQuestion = items.findIndex((item, position) => position > 0 && item.role === 'human')
      const headHasReply = items.slice(1, nextQuestion < 0 ? items.length : nextQuestion)
        .some((item) => item.role === 'ai' || item.role === 'assistant' || item.role === 'toolResult' || item.role === 'tool')
      return {
        anchor: backendMessagesToTurns(sessionId, [message], start + index)[0],
        anchorMessage: message,
        prefixEnd: start + index,
        turns: headHasReply ? turns : turns.slice(1),
        firstHasSharedPrompt: headHasReply,
      }
    }
    if (!page.has_more || start <= 0 || start === before) break
    following.push(page.messages)
    before = start
  }
  throw new Error('这个分叉点可能已被压缩，无法从当前可读历史恢复。')
}

export function sameStoryboardAnchor(a: BackendMessage, b: BackendMessage) {
  return a.content === b.content && (a.timestamp == null || b.timestamp == null || a.timestamp === b.timestamp)
}

export async function loadStoryboardPrefix(sessionId: string, before: number) {
  const page = await api.getMessages(sessionId, PAGE_SIZE, before)
  const start = page.start_index ?? Math.max(0, before - page.messages.length)
  return { messages: page.messages, before: start }
}
