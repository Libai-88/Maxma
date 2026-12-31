import { useEffect, useRef, useState } from 'react'
import { Hand, Maximize, Mic, MicOff, Play, Square } from 'lucide-react'
import { useLiveVoice, type LiveChatPort } from '../../hooks/useLiveVoice'
import { VoiceStage } from './VoiceStage'
import { Presence } from '@/components/ui/presence'

const PHASE_TEXT: Record<string, string> = {
  idle: '实时语音未开启',
  warming: '正在预热 Paraformer',
  listening: '正在聆听，请直接说话',
  transcribing: '正在识别…',
  executing: '正在执行桌面操作',
  thinking: '正在思考，可随时插话',
  speaking: '正在朗读，识别到插话后会让出',
  paused: '已暂停（说了“停止”）',
}

const LANE_TEXT: Record<string, string> = { fast: '快车道', balanced: '标准', plan: '规划' }

export function LiveVoiceBar({ chat, sessionId }: { chat: LiveChatPort; sessionId?: string }) {
  const live = useLiveVoice({ chat, sessionId })
  const [showPrivacy, setShowPrivacy] = useState(false)
  const [envEnabled, setEnvEnabled] = useState(true)
  // 启动时打开一次控制台；收起后语音继续。
  const [stage, setStage] = useState(false)
  const autoStagedRef = useRef(false)

  useEffect(() => {
    let alive = true
    void window.maxmaDesktop?.voice?.getLiveState?.().then((s) => { if (alive && s.envEnabled === false) setEnvEnabled(false) }).catch(() => {})
    return () => { alive = false }
  }, [])

  const running = live.phase !== 'idle' && live.phase !== 'paused'

  useEffect(() => {
    if (!autoStagedRef.current && (live.phase === 'warming' || live.phase === 'listening')) {
      autoStagedRef.current = true
      setStage(true)
    }
    if (live.phase === 'idle') {
      autoStagedRef.current = false
      setStage(false)
    }
  }, [live.phase])

  if (!envEnabled) return null

  const onMainButton = () => {
    if (!live.privacyAck && live.phase === 'idle') { setShowPrivacy(true); return }
    live.toggle()
  }

  // idle 时不该占一张卡片：420×680 里它要吃掉约 100px，把对话区压掉一大块，
  // 而"实时语音未开启"并不是用户此刻要做的事。收成一行标签，点开才展开隐私说明。
  if (!running && live.phase === 'idle' && !showPrivacy && !live.errorMessage) {
    return (
      <div className="mx-1 mt-1 flex items-center" data-live-voice-bar="true" data-live-phase="idle">
        <button
          type="button"
          aria-label="开启实时语音"
          title="实时语音对话：说话自动发送并朗读回复（与输入框里的语音输入不同，那是听写）"
          onClick={onMainButton}
          className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-micro text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <MicOff className="size-3.5" />
          实时语音
        </button>
      </div>
    )
  }

  return (
    <>
    <div className="mx-1 mt-1 rounded-md border border-border bg-card p-2" data-live-voice-bar="true" data-live-phase={live.phase}>
      {showPrivacy && (
        <div className="rounded-md border border-border bg-background p-2 text-caption" role="region" aria-label="实时语音数据边界说明">
          <p className="font-medium text-foreground">开启前请了解数据边界</p>
          <p className="mt-1 text-muted-foreground">你的声音在本机离线识别（音频不出电脑）；若当前模型在云端，识别出的文字与按需截图会发送给该模型服务商。</p>
          <div className="mt-2 flex items-center gap-2">
            <button type="button" className="rounded-md bg-primary px-2 py-1 text-caption text-primary-foreground" onClick={() => { setShowPrivacy(false); void live.startFresh() }}>确认并开启</button>
            <button type="button" className="px-2 py-1 text-caption text-muted-foreground" onClick={() => setShowPrivacy(false)}>取消</button>
          </div>
        </div>
      )}

      <div className="flex items-center gap-2">
        <span
          className="live-mic-shell"
          style={{ ['--mic-level' as string]: running && live.phase === 'listening' ? String(live.inputLevel) : '0' }}
        >
          <button
            type="button"
            aria-label={live.phase === 'paused' ? '继续实时语音' : running ? '停止实时语音' : '开启实时语音'}
            title="开启后说话会自动发送并朗读回复；说「停止」或按 Esc 可打断"
            onClick={onMainButton}
            className={`flex size-9 shrink-0 items-center justify-center rounded-full ${running ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground'}`}
            data-live-main-button="true"
          >
            {live.phase === 'paused' ? <Play className="size-4" /> : running && live.phase !== 'warming' ? <Mic className="size-4" /> : <MicOff className="size-4" />}
          </button>
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-caption font-medium text-foreground">
            {PHASE_TEXT[live.phase] || live.phase}
            {live.lane && (live.phase === 'thinking' || live.phase === 'speaking') && (
              <span className="voice-lane-chip ml-1.5 rounded bg-secondary px-1 py-px text-micro text-foreground/70" data-lane={live.lane} title={`本句车道：${LANE_TEXT[live.lane]}`}>
                {LANE_TEXT[live.lane]}
              </span>
            )}
          </div>
          <div className="text-micro text-muted-foreground">
            {running && live.phase === 'listening' && live.inputLevel > 0.02 ? '听到了，继续说' : '本地离线识别 · 云端模型时文字/按需截图由服务商处理'}
          </div>
        </div>
        {(live.phase === 'speaking' || live.phase === 'thinking' || live.phase === 'executing') && (
          <button type="button" aria-label="打断当前朗读与回复" onClick={live.interrupt} className="flex items-center gap-1 rounded-md border border-border px-2.5 py-1.5 text-caption text-foreground">
            <Hand className="size-3" />打断
          </button>
        )}
        {live.phase === 'paused' && (
          <button type="button" aria-label="继续实时聆听" onClick={() => { void live.resume() }} className="rounded-md border border-border px-2.5 py-1.5 text-caption text-foreground">继续</button>
        )}
        {(running || live.phase === 'paused') && (
          <button type="button" aria-label="打开全屏语音声场" title="打开声场（说话时的全屏动效）" onClick={() => setStage(true)} className="flex size-7 items-center justify-center text-muted-foreground hover:text-foreground">
            <Maximize className="size-3.5" />
          </button>
        )}
        {(running || live.phase === 'paused') && (
          <button type="button" aria-label="关闭实时语音并停麦" onClick={live.stop} title="完全关闭实时语音与麦克风" className="flex size-7 items-center justify-center text-muted-foreground hover:text-foreground">
            <Square className="size-3.5" />
          </button>
        )}
      </div>

      {(live.partialText || live.lastUserText || live.currentReplyText) && (
        <div className="mt-1 space-y-0.5 text-micro text-muted-foreground" data-live-subtitles="true">
          {(live.partialText || live.lastUserText) && <div className="truncate">你：{live.partialText || live.lastUserText}</div>}
          {live.currentReplyText && <div className="line-clamp-2 text-foreground">AI：{live.currentReplyText}</div>}
        </div>
      )}
      {live.errorMessage && <div role="status" className="mt-1 text-caption text-destructive">{live.errorMessage}</div>}
    </div>
    <Presence open={live.phase !== 'idle' && stage} duration={170} className="voice-stage-host">
      <VoiceStage
        phase={live.phase}
        playing={live.playing}
        inputLevel={live.inputLevel}
        lastUserText={live.lastUserText}
        partialText={live.partialText}
        transcriptId={live.transcriptId}
        currentReplyText={live.currentReplyText}
        errorMessage={live.errorMessage}
        action={live.action}
        interruptCount={live.interruptCount}
        onCollapse={() => setStage(false)}
        onStop={() => { setStage(false); live.stop() }}
        onInterrupt={live.interrupt}
        onResume={() => { void live.resume() }}
      />
    </Presence>
    </>
  )
}
