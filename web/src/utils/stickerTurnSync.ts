import { hasStickerDirective, resolveDirectiveMarkerMap } from '@/utils/stickerUtils'
import { flushPersistTurns, touch } from '@/hooks/chat/turnStore'
import { replaceStickerMarkers } from '../../../bun-shared/conversation-intent'

/**
 * 把一轮正文里的 `[表情: ...]` 原位替换为精确 `<sticker:...>`。
 * 异步解析（含在线补图）可能耗时数百毫秒：只替换「当前正文里仍然存在」的原始指令子串，
 * 绝不把旧快照赋回整段 finalAnswer，否则联网期间新流进来的 token 会被吞掉。
 */
export function scheduleTurnStickerResolve(turn: { finalAnswer: string | null }, sid: string): void {
  const current = turn.finalAnswer || ''
  if (!hasStickerDirective(current)) return
  void resolveDirectiveMarkerMap(current).then((map) => {
    if (map.size === 0 || !turn.finalAnswer) return
    const next = replaceStickerMarkers(turn.finalAnswer, map)
    if (next === turn.finalAnswer) return
    turn.finalAnswer = next
    touch()
    flushPersistTurns(sid)
  }).catch(() => {})
}
