import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowUpRight, Columns2, Film, GitFork, LoaderCircle, PanelLeft, PanelRight, RefreshCw, Send, Square } from 'lucide-react'
import { api } from '@/api'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { StickerRichText } from '@/components/common/StickerRichText'
import { HistoryImage } from '@/components/chat/HistoryImage'
import { useStoryboardChat } from '@/hooks/useChat'
import { backendMessagesToTurns } from '@/hooks/chatTurns'
import { getModelSelection } from '@/lib/modelSelection'
import { findTurnAtLine } from '@/lib/conversationScroll'
import {
  activeStoryboardEntries, createStoryboard, loadStoryboardPrefix, loadStoryboardSide, preferredStoryboardEntry, readStoryboards,
  sameStoryboardAnchor, saveStoryboard, storyboardPrompt, type StoryboardLink, type StoryboardSeed,
} from '@/lib/conversationStoryboard'
import type { ChatTurn } from '@/types'
import './conversation-storyboard.css'

type Side = Awaited<ReturnType<typeof loadStoryboardSide>>
type View = 'both' | 'a' | 'b'
type ReadingPoint = { top: number; width?: number; turnId?: string; block?: number; offset?: number }
type SavedView = { view: View; a: ReadingPoint; b: ReadingPoint }
const readingPositions = new Map<string, SavedView>()
const scrollBlocks = ':is(h1, h2, h3, h4, p, li, pre, table, iframe, .storyboard-prompt)'

function getReadingPosition(id: string): SavedView {
  const saved = readingPositions.get(id)
  if (saved) return saved
  const view = { view: 'both', a: { top: 0 }, b: { top: 0 } } satisfies SavedView
  readingPositions.set(id, view)
  if (readingPositions.size > 60) readingPositions.delete(readingPositions.keys().next().value!)
  return view
}

function readTrack(el: HTMLDivElement): ReadingPoint {
  const top = el.scrollTop
  const width = el.clientWidth
  if (top <= 1) return { top, width }
  const edge = el.getBoundingClientRect().top
  const turns = el.querySelectorAll<HTMLElement>('[data-storyboard-turn]')
  const turn = turns[findTurnAtLine(turns, edge + 1)]
  if (!turn) return { top, width }
  const blocks = turn.querySelectorAll<HTMLElement>(scrollBlocks)
  const block = findTurnAtLine(blocks, edge + 1)
  return { top, width, turnId: turn.dataset.storyboardTurn, block, offset: (blocks[block] ?? turn).getBoundingClientRect().top - edge }
}

function restoreTrack(el: HTMLDivElement, point: ReadingPoint) {
  if (el.clientWidth === point.width) { el.scrollTop = point.top; return }
  const turn = Array.from(el.querySelectorAll<HTMLElement>('[data-storyboard-turn]'))
    .find((node) => node.dataset.storyboardTurn === point.turnId)
  const target = turn?.querySelectorAll<HTMLElement>(scrollBlocks)[point.block ?? -1] ?? turn
  if (!target || point.offset === undefined) { el.scrollTop = point.top; return }
  el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top - point.offset
}

function markReadingPosition(el: HTMLDivElement) {
  const range = el.scrollHeight - el.clientHeight
  const progress = range > 0 ? Math.min(1, el.scrollTop / range) : 0
  el.parentElement?.style.setProperty('--cut-position', `${progress * 100}%`)
}

export function ConversationStoryboard({
  sessionId, sourceBusy, cwd, seed, onClose, openSession, onCreated,
}: {
  sessionId: string
  sourceBusy: boolean
  cwd?: string
  seed?: StoryboardSeed
  onClose: () => void
  openSession: (id: string) => Promise<boolean>
  onCreated: () => void
}) {
  const [links, setLinks] = useState(() => readStoryboards())
  const [visible, setVisible] = useState(true)
  const available = links.filter((link) => link.sourceId === sessionId || link.branchId === sessionId)
  const [selected, setSelected] = useState<StoryboardLink | null>(() => seed ? null : available[0] ?? null)

  const save = (link: StoryboardLink) => {
    saveStoryboard(link)
    setLinks((old) => [link, ...old.filter((item) => item.branchId !== link.branchId)])
    setSelected(link)
    onCreated()
  }

  return (
    <Dialog open={visible} onOpenChange={setVisible} onOpenChangeComplete={(open) => { if (!open) onClose() }}>
      <DialogContent className="storyboard-dialog" showCloseButton={false}>
        <header className="storyboard-header">
          <div className="storyboard-title">
            <Film size={21} aria-hidden />
            <div><DialogTitle>会话分镜</DialogTitle><DialogDescription>选择同一句话的另一种走向</DialogDescription></div>
          </div>
          <div className="storyboard-tools">
            {available.length > 0 && (
              <select aria-label="切换分镜" value={selected?.branchId ?? ''} onChange={(event) => setSelected(available.find((item) => item.branchId === event.target.value) ?? null)}>
                <option value="">新建分镜</option>
                {available.map((link, index) => <option key={link.branchId} value={link.branchId}>分镜 {available.length - index}</option>)}
              </select>
            )}
            <DialogClose className="storyboard-button">返回对话</DialogClose>
          </div>
        </header>

        {selected ? (
          <StoryboardComparison key={selected.branchId} link={selected} openSession={async (id) => {
            if (await openSession(id)) setVisible(false)
          }} />
        ) : (
          <StoryboardPicker sessionId={sessionId} cwd={cwd} seed={seed} busy={sourceBusy} onCreated={save} />
        )}
      </DialogContent>
    </Dialog>
  )
}

function StoryboardPicker({ sessionId, cwd, seed, busy, onCreated }: {
  sessionId: string
  cwd?: string
  seed?: StoryboardSeed
  busy: boolean
  onCreated: (link: StoryboardLink) => void
}) {
  const [entries, setEntries] = useState<ReturnType<typeof activeStoryboardEntries> | null>(null)
  const [choice, setChoice] = useState('')
  const [error, setError] = useState('')
  const [requesting, setRequesting] = useState(false)
  const [reload, setReload] = useState(0)
  const pending = useRef(false)

  useEffect(() => {
    let alive = true
    void api.getSessionTree(sessionId).then((tree) => {
      if (!alive) return
      const nodes = activeStoryboardEntries(tree).reverse()
      setEntries(nodes)
      setChoice(seed ? preferredStoryboardEntry(nodes, seed) : nodes[0]?.id ?? '')
    }).catch((err: unknown) => {
      if (alive) { setEntries([]); setError(err instanceof Error ? err.message : '无法读取会话分支') }
    })
    return () => { alive = false }
  }, [sessionId, reload, seed])

  async function fork(event: FormEvent) {
    event.preventDefault()
    if (!choice || busy || pending.current) return
    pending.current = true
    setRequesting(true)
    setError('')
    try {
      // 用实际 Pi 节点做分叉。先确认该节点仍属于当前可读路径。
      await loadStoryboardSide(sessionId, choice)
      onCreated(await createStoryboard(sessionId, choice, cwd))
    } catch (err) {
      setError(err instanceof Error ? err.message : '分叉失败，请重试')
    } finally {
      pending.current = false
      setRequesting(false)
    }
  }

  return (
    <form className="storyboard-picker" onSubmit={fork}>
      <div className="storyboard-picker-heading">
        <h3>从哪一句分开？</h3>
        <p>原回复留在 A 轨，B 轨继承这句和之前的上下文。</p>
      </div>
      <fieldset className="storyboard-choices" disabled={requesting}>
        <legend className="sr-only">选择要分叉的消息</legend>
        {!entries && <p role="status">正在读取消息…</p>}
        {entries?.length === 0 && !error && <p>发送一条消息后，就可以从这里分叉。</p>}
        {entries?.map((entry, index) => (
          <label key={entry.id} className="storyboard-choice" data-selected={choice === entry.id}>
            <input type="radio" name="storyboard-entry" value={entry.id} checked={choice === entry.id} onChange={() => setChoice(entry.id)} />
            <span className="storyboard-counter" aria-hidden>{String(entries.length - index).padStart(2, '0')}</span>
            <span>{storyboardPrompt(entry.preview)}</span>
          </label>
        ))}
      </fieldset>
      <div className="storyboard-picker-footer">
        {error && <p role="alert" className="storyboard-error">{error}</p>}
        {busy && <p role="status">当前回复结束后可分叉。</p>}
        {error && entries?.length === 0 && <button type="button" className="storyboard-button" onClick={() => { setError(''); setEntries(null); setReload((value) => value + 1) }}>重新读取</button>}
        <button className="storyboard-button storyboard-primary" type="submit" disabled={!choice || busy || requesting}>
          {requesting ? <LoaderCircle size={16} className="storyboard-spinner" /> : <GitFork size={16} />} 分成 A / B 两轨
        </button>
      </div>
    </form>
  )
}

function StoryboardComparison({ link, openSession }: { link: StoryboardLink; openSession: (id: string) => Promise<void> }) {
  const chat = useStoryboardChat(link.branchId)
  const [reading] = useState(() => getReadingPosition(link.branchId))
  const [view, setView] = useState<View>(reading.view)
  const [cut, setCut] = useState(0)
  const [frame, setFrame] = useState<{ a: Side; b: Side } | null>(null)
  const [error, setError] = useState('')
  const [sendError, setSendError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [draft, setDraft] = useState('')
  const [showContext, setShowContext] = useState(false)
  const [context, setContext] = useState<Awaited<ReturnType<typeof loadStoryboardPrefix>> | null>(null)
  const sharedTurns = useMemo(() => context ? backendMessagesToTurns(link.sourceId, context.messages, context.before) : [], [context, link.sourceId])
  const [contextBusy, setContextBusy] = useState(false)
  const [contextError, setContextError] = useState('')
  const sendPending = useRef(false)
  const scrollA = useRef<HTMLDivElement>(null)
  const scrollB = useRef<HTMLDivElement>(null)
  const draftRef = useRef<HTMLTextAreaElement>(null)
  const swapping = useRef(false)
  const wasStreaming = useRef(chat.streaming)

  useEffect(() => {
    if (wasStreaming.current && !chat.streaming) {
      sendPending.current = false
      setRefresh((value) => value + 1)
    }
    wasStreaming.current = chat.streaming
  }, [chat.streaming])

  useEffect(() => {
    let active = true
    void Promise.all([
      loadStoryboardSide(link.sourceId, link.entryId),
      loadStoryboardSide(link.branchId, link.entryId),
    ]).then(([a, b]) => {
      if (!active) return
      if (!sameStoryboardAnchor(a.anchorMessage, b.anchorMessage)) throw new Error('A、B 两轨的分叉点无法对齐。')
      setFrame({ a, b })
      setError('')
    }).catch((err: unknown) => {
      if (active) setError(err instanceof Error ? err.message : '无法载入两轨回复')
    })
    return () => { active = false }
  }, [link, refresh])

  const ready = frame !== null
  useLayoutEffect(() => {
    if (!ready) return
    const restore = () => {
      if (view !== 'b' && scrollA.current) {
        restoreTrack(scrollA.current, reading.a)
        markReadingPosition(scrollA.current)
      }
      if (view !== 'a' && scrollB.current) {
        restoreTrack(scrollB.current, reading.b)
        markReadingPosition(scrollB.current)
      }
    }
    swapping.current = true
    restore()
    let frameId = requestAnimationFrame(() => {
      restore()
      frameId = requestAnimationFrame(() => { swapping.current = false })
    })
    return () => {
      cancelAnimationFrame(frameId)
      swapping.current = false
    }
  }, [view, ready, reading])

  function remember(side: 'a' | 'b', el: HTMLDivElement) {
    if (el.clientHeight <= 0) return
    markReadingPosition(el)
    if (!swapping.current) reading[side] = readTrack(el)
  }

  function changeView(next: View) {
    if (next === view) return
    reading.view = next
    setView(next)
    setCut((index) => index + 1)
  }

  async function earlierContext(before: number) {
    setContextBusy(true)
    setContextError('')
    try {
      const page = await loadStoryboardPrefix(link.sourceId, before)
      setContext((previous) => ({ ...page, messages: [...page.messages, ...(previous?.messages ?? [])] }))
    } catch (err) {
      setContextError(err instanceof Error ? err.message : '无法读取共享上下文')
    } finally {
      setContextBusy(false)
    }
  }

  function toggleContext() {
    setShowContext((open) => !open)
    if (!showContext && !context && !contextBusy && frame?.a.prefixEnd) void earlierContext(frame.a.prefixEnd)
  }

  function send(event: FormEvent) {
    event.preventDefault()
    if (!frame || chat.streaming || sendPending.current || !chat.connected) return
    const text = draft.trim()
    if (!text) return
    const { providerId, modelName } = getModelSelection()
    if (!chat.send(text, [], providerId || undefined, modelName || undefined)) {
      setSendError('B 轨目前无法发送，请确认连接后重试。')
      return
    }
    sendPending.current = true
    setDraft('')
    setSendError('')
  }

  const renderSide = (side: Side, live?: ChatTurn | null) => (
    <>
      {side.turns.map((turn, index) => <StoryboardTurn key={turn.id} turn={turn} hidePrompt={index === 0 && side.firstHasSharedPrompt} />)}
      {live && <StoryboardTurn key={live.id} turn={live} live />}
      {side.turns.length === 0 && !live && <p className="storyboard-empty">这条轨道还没有回复。</p>}
    </>
  )

  return (
    <div className="storyboard-comparison" data-storyboard-view={view}>
      <section className="storyboard-shared">
        <div className="storyboard-shared-header">
          <span><GitFork size={14} /> 共同分叉点</span>
          {!!frame?.a.prefixEnd && <button type="button" className="storyboard-button" aria-expanded={showContext} onClick={toggleContext}>{showContext ? '收起共享上下文' : '查看共享上下文'}</button>}
        </div>
        {showContext && (
          <div className="storyboard-context">
            {(context?.before ?? frame?.a.prefixEnd ?? 0) > 0 && <button type="button" className="storyboard-button" disabled={contextBusy} onClick={() => void earlierContext(context?.before ?? frame!.a.prefixEnd)}>
              {contextBusy ? '正在读取…' : '更早的共享消息'}
            </button>}
            {contextError && <p role="alert" className="storyboard-error">{contextError}</p>}
            {sharedTurns.map((turn) => <StoryboardTurn key={turn.id} turn={turn} />)}
          </div>
        )}
        {frame ? <StoryboardPrompt turn={frame.a.anchor} /> : !error && <p role="status">正在对齐原会话与新分支…</p>}
      </section>
      <div className="storyboard-monitor-toolbar">
        <div className="storyboard-view-switch" role="group" aria-label="阅读布局">
          <button type="button" aria-pressed={view === 'both'} onClick={() => changeView('both')}><Columns2 size={14} />并排</button>
          <button type="button" aria-pressed={view === 'a'} onClick={() => changeView('a')}><PanelLeft size={14} />只看 A</button>
          <button type="button" aria-pressed={view === 'b'} onClick={() => changeView('b')}><PanelRight size={14} />只看 B</button>
        </div>
        <button type="button" className="storyboard-button" aria-label="刷新回复" onClick={() => { setError(''); setRefresh((value) => value + 1) }}><RefreshCw size={15} /></button>
      </div>
      {error && <p className="storyboard-error storyboard-load-error" role="alert">{error}</p>}
      <div className="storyboard-monitors">
        <section className="storyboard-track" data-track="a" hidden={view === 'b'} aria-label="A 轨原会话">
          <TrackHeader letter="A" label="原会话" cut={cut} onOpen={() => void openSession(link.sourceId)} />
          <div className="storyboard-track-scroll" ref={scrollA} tabIndex={0} aria-label="A 轨回复" onScroll={(event) => remember('a', event.currentTarget)} data-storyboard-scroll="a">
            {frame && renderSide(frame.a)}
          </div>
        </section>
        <section className="storyboard-track" data-track="b" hidden={view === 'a'} aria-label="B 轨分支会话">
          <TrackHeader letter="B" label="分支会话" cut={cut} onOpen={() => void openSession(link.branchId)} />
          <div className="storyboard-track-scroll" ref={scrollB} tabIndex={0} aria-label="B 轨回复" onScroll={(event) => remember('b', event.currentTarget)} data-storyboard-scroll="b">
            {frame && renderSide(frame.b, chat.currentTurn)}
            {frame && frame.b.turns.length === 0 && !chat.streaming && (
              <button type="button" className="storyboard-button storyboard-draft-suggestion" onClick={() => {
                setDraft('请换一个角度，回答上面最后一个问题。')
                draftRef.current?.focus()
              }}>换个角度回答</button>
            )}
          </div>
          <form className="storyboard-compose" onSubmit={send}>
            {(chat.error || sendError) && <p className="storyboard-error" role="status">{sendError || chat.error}</p>}
            {chat.awaitingUser && <p role="status">B 轨等待确认。打开分支会话可继续操作。</p>}
            <div>
              <textarea ref={draftRef} aria-label="B 轨的新方向" placeholder="在 B 轨换个思路…" rows={2} value={draft} onChange={(event) => setDraft(event.target.value)} />
              {chat.streaming
                ? <button className="storyboard-button" type="button" onClick={() => void chat.cancel()}><Square size={14} />停止</button>
                : <button className="storyboard-button storyboard-primary" type="submit" disabled={!frame || !draft.trim() || !chat.connected || !!error}><Send size={14} />发送</button>}
            </div>
            {!chat.connected && <button type="button" className="storyboard-button" onClick={chat.reconnect}>重新连接 B 轨</button>}
          </form>
        </section>
      </div>
    </div>
  )
}

function TrackHeader({ letter, label, cut, onOpen }: { letter: string; label: string; cut: number; onOpen: () => void }) {
  return (
    <div className="storyboard-track-header">
      <span className="storyboard-track-letter" aria-hidden>{letter}</span>
      <h3>{label}</h3>
      <button type="button" className="storyboard-button" aria-label={`打开 ${letter} 轨会话`} onClick={onOpen}><ArrowUpRight size={15} /></button>
      <span className="storyboard-ruler" aria-hidden>
        <i />
        {cut > 0 && <b key={cut} />}
      </span>
    </div>
  )
}

function StoryboardPrompt({ turn }: { turn: ChatTurn }) {
  return (
    <div className="storyboard-prompt">
      <StickerRichText content={turn.userMessage} markdown={false} />
      {turn.images?.map((src, index) => <img key={index} src={src} loading="lazy" alt="随消息发送的图片" />)}
      {turn.imageRefs?.map((ref) => <HistoryImage key={`${ref.message}-${ref.block}`} imageRef={ref} />)}
    </div>
  )
}

function StoryboardTurn({ turn, hidePrompt = false, live = false }: {
  turn: ChatTurn
  hidePrompt?: boolean
  live?: boolean
}) {
  const answer = turn.finalAnswer ?? turn.events.map((event) => event.kind === 'thinking' && event.becameAnswer ? event.tokens : '').join('')
  let reply: ReactNode = answer
    ? <StickerRichText content={answer} streaming={live && !turn.finalAnswer} />
    : null
  if (!reply && live) reply = <p role="status" className="storyboard-empty">正在生成回复…</p>
  return (
    <article className="storyboard-turn nd-prose" data-storyboard-turn={turn.id} data-storyboard-live={live}>
      {!hidePrompt && turn.userMessage && <StoryboardPrompt turn={turn} />}
      {reply}
    </article>
  )
}
