import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { api, type SubAgentConfig, type TtsConfig, type ExtensionUpdateConfig } from '@/api'
import { useChatStore } from '@/stores/chat'
import { useSessionStore } from '@/stores/session'
import { THINKING_LEVELS } from '@/utils/thinkingLevels'
import { Switch } from '@/components/ui/switch'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { PageFrame, PageHeader } from '@/components/layout/PageFrame'
import { showToast } from '@/lib/toast'
import { Spinner } from '@/components/ui/spinner'
import { confirmAction } from '@/components/common/ConfirmDialog'

type Settings = Record<string, unknown>

// 只列**登记表里 consumer 非 none** 的键（拨动必须真的生效）。
// 其余遗留键（compaction.strategy / retry.modelFallback / advisor.* / async.* /
// bash.autoBackground.* / vault.enabled …）登记为 consumer:"none"，面板不得出现。
const SECTIONS = [
  { key: 'compaction', label: '上下文管理', group: '对话', desc: '长对话如何被压缩，以及压缩时优先保留多少近期上下文。' },
  { key: 'model', label: '模型行为', group: '对话', desc: '缓存预热、默认思考档位，以及回答里是否展示推理过程。' },
  { key: 'images', label: '图片', group: '对话', desc: '发送图片前的缩放与拦截规则。' },
  { key: 'retry', label: '容错', group: '对话', desc: '模型调用失败后的重试次数与指数退避。' },
  { key: 'reasoning', label: '推理预算', group: '对话', desc: '当前会话的思考档位、输出上限、温度与各档 token 预算。' },
  { key: 'interaction', label: '交互', group: '对话', desc: '连续发送与中途补充要求时，Agent 如何接收和处理。' },
  { key: 'memory', label: '记忆', group: '工作', desc: '对话闲置一段时间后，自动生成简短的进展回顾。' },
  { key: 'skills', label: '技能包', group: '工作', desc: '是否从随包目录与用户目录加载 Agent 技能。' },
  { key: 'workspace', label: '工作区', group: '工作', desc: 'Agent 默认在哪个文件夹里干活；不选就用 Maxma 自己的目录。' },
  { key: 'subagent', label: '子 Agent', group: '工作', desc: '把独立子任务并行委派出去，并限制并发与单任务时长。' },
  { key: 'extension-updates', label: '扩展更新', group: '工作', desc: '市场安装的扩展是否自动升级，以及更新范围。' },
  { key: 'voice', label: '语音', group: '系统', desc: '使用系统语音朗读回复，或每轮完成后自动朗读。' },
  { key: 'maintenance', label: '维护', group: '系统', desc: '错误日志、日志轮转文件，以及后端服务的重启。' },
] as const

const SECTION_GROUPS = ['对话', '工作', '系统'] as const

function SettingBlock({
  title,
  desc,
  active,
  children,
}: {
  title: string
  desc: string
  active: boolean
  children: ReactNode
}) {
  return (
    <section className={active ? 'settings-block' : 'settings-block hidden'}>
      <header className="settings-block-head">
        <h2 className="settings-block-title">{title}</h2>
        <p className="settings-block-desc">{desc}</p>
      </header>
      <div className="settings-block-body">{children}</div>
    </section>
  )
}

// 必须留在模块顶层：定义在组件体内会让每次渲染换掉元素类型，
// React 卸载整棵子树，数字输入框每敲一个字符就失焦。
function Row({ label, desc, children }: { label: string; desc?: string; children: ReactNode }) {
  return (
    <div className="settings-row">
      <div className="min-w-0">
        <p className="settings-row-label">{label}</p>
        {desc && <p className="settings-row-desc">{desc}</p>}
      </div>
      {children}
    </div>
  )
}

function Slider({ k, min, max, step = 1, suffix, value, onChange }: {
  k: string
  min: number
  max: number
  step?: number
  suffix?: string
  value: number
  onChange: (value: number) => void
}) {
  return (
    <div className="flex items-center gap-2">
      <Input type="number" min={min} max={max} step={step} className="w-24" value={String(value)}
        onChange={(e) => onChange(Number((e.target as HTMLInputElement).value))} aria-label={k} />
      {suffix && <span className="text-xs text-muted-foreground">{suffix}</span>}
    </div>
  )
}

export default function SettingsView() {
  const [settings, setSettings] = useState<Settings>({})
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [panelLoadError, setPanelLoadError] = useState('')
  const [activeSection, setActiveSection] = useState('compaction')
  const [subagent, setSubAgent] = useState<SubAgentConfig>({ enabled: false, max_concurrent: 4, timeout_seconds: 300 })
  const [extUpdates, setExtUpdates] = useState<ExtensionUpdateConfig>({ check_on_startup: false, auto_update: false, auto_update_scope: 'patch', check_interval_minutes: 0 })
  const [tts, setTts] = useState<TtsConfig>({ enabled: false, provider: 'system', voice: '', speed: 1.0, pitch: 1.0, auto_read: false })
  const [logs, setLogs] = useState<{ files: Array<{ name: string; size_mb: number }>; count: number; total_mb: number; logs_dir: string } | null>(null)
  const [logsBusy, setLogsBusy] = useState<'load' | 'export' | 'clear' | 'uploads' | 'restart' | null>(null)
  const [shellInfo, setShellInfo] = useState<{ bashOk: boolean; bashPath?: string; forced?: string; fallback?: boolean } | null>(null)

  // THINKING-CAP-001：当前模型**实际支持**的思考档位（pi 按模型裁剪）。
  // 不支持时引擎会静默钳到最接近的值，界面上不标注就等于让用户选了个假的。
  const sessionId = useSessionStore((s) => s.sessionId)
  const [availableLevels, setAvailableLevels] = useState<string[] | null>(null)
  useEffect(() => {
    if (!sessionId) return
    let alive = true
    void api.getThinkingLevels(sessionId)
      .then((r) => { if (alive) setAvailableLevels(r.available) })
      .catch(() => { /* 拿不到就不标注：宁可不标，也不要标错 */ })
    return () => { alive = false }
  }, [sessionId])

  const thinkingLevel = useChatStore((s) => s.thinkingLevel)
  const setThinkingLevel = useChatStore((s) => s.setThinkingLevel)

  const loadSettings = async () => {
    setLoading(true)
    setLoadError('')
    try {
      setSettings((await api.getSettings()) as Settings)
      void api.getCapabilities().then((caps) => {
        const shell = caps.shell
        if (!shell) return
        setShellInfo({
          bashOk: shell.bash?.ok === true,
          ...(shell.bash?.path ? { bashPath: shell.bash.path } : {}),
          ...(shell.forced ? { forced: shell.forced } : {}),
          fallback: shell.fallbackActive === true,
        })
      }).catch(() => { /* 拿不到就不显示：宁可空着，也不给假状态 */ })
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e))
    } finally { setLoading(false) }
  }

  useEffect(() => {
    void loadSettings()
    void api.getSubAgentConfig().then(setSubAgent).catch(() => setPanelLoadError('子代理面板配置读取失败'))
    void api.getExtensionUpdateConfig().then(setExtUpdates).catch(() => setPanelLoadError('扩展自动更新配置读取失败'))
    void api.getTtsConfig().then(setTts).catch(() => setPanelLoadError('语音面板配置读取失败'))
  }, [])

  const settingsRef = useRef(settings)
  useEffect(() => { settingsRef.current = settings }, [settings])
  const pendingSaves = useRef(new Map<string, {
    timer: ReturnType<typeof setTimeout>
    seq: number
    value: unknown
    previous: unknown
  }>())
  const saveSeq = useRef(new Map<string, number>())

  // 数字框每敲一个字符都 set：400ms 尾随防抖 + 每键序号，旧响应不能覆盖新值。
  const set = (key: string, value: unknown) => {
    const existing = pendingSaves.current.get(key)
    const previous = existing ? existing.previous : settingsRef.current[key]
    if (existing) clearTimeout(existing.timer)
    setSettings((s) => ({ ...s, [key]: value }))
    // 其他页面（聊天渲染器等）通过这个事件即时消费开关，不必等下一次会话。
    window.dispatchEvent(new CustomEvent('maxma:setting-changed', { detail: { key, value } }))
    const seq = (saveSeq.current.get(key) ?? 0) + 1
    saveSeq.current.set(key, seq)
    const timer = setTimeout(() => {
      pendingSaves.current.delete(key)
      void api.setSetting(key, value).catch((e) => {
        if (saveSeq.current.get(key) !== seq) return
        setSettings((s) => ({ ...s, [key]: previous }))
        window.dispatchEvent(new CustomEvent('maxma:setting-changed', { detail: { key, value: previous } }))
        showToast(`保存失败：${e instanceof Error ? e.message : String(e)}`, 'error')
      })
    }, 400)
    pendingSaves.current.set(key, { timer, seq, value, previous })
  }

  // 离开设置页时把还没到 400ms 的修改落盘，避免最后一次输入丢失。
  useEffect(() => () => {
    for (const [key, item] of pendingSaves.current) {
      clearTimeout(item.timer)
      void api.setSetting(key, item.value).catch(() => { /* 页面已卸载，失败留给下次进入时读取真实值 */ })
    }
    pendingSaves.current.clear()
  }, [])

  const toggle = (key: string) => set(key, settings[key] !== true)

  const num = (key: string, fallback: number) => Number(settings[key] ?? fallback)

  const loadLogs = async () => {
    setLogsBusy('load')
    try { setLogs(await api.getLogFiles()) } catch (e) {
      showToast('读取日志列表失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setLogsBusy(null) }
  }

  const exportErrorLog = async () => {
    setLogsBusy('export')
    try {
      const text = await api.getErrorLogText()
      // 浏览器下载：与旧 AppSettingsMenu 同行为（Electron sandbox 下也可用）
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `maxma-error-log-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.txt`
      a.click()
      URL.revokeObjectURL(url)
      showToast('已导出错误日志')
    } catch (e) {
      showToast('导出失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setLogsBusy(null) }
  }

  const clearOldLogs = async () => {
    if (!await confirmAction({ message: '清理旧日志轮转文件（保留当前日志）？', confirmText: '清理' })) return
    setLogsBusy('clear')
    try {
      const res = await api.clearOldLogs()
      showToast(`已清理 ${res.deleted_count} 个文件，释放 ${res.freed_mb.toFixed(1)} MB`)
      await loadLogs()
    } catch (e) {
      showToast('清理失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setLogsBusy(null) }
  }

  const clearUploads = async () => {
    if (!await confirmAction({ message: '回收 30 天前的上传文件？历史图片会从会话消息按需读取，不受影响。', confirmText: '回收' })) return
    setLogsBusy('uploads')
    try {
      const res = await api.clearUploads(30)
      showToast(`已回收 ${res.deleted_count} 个上传文件，释放 ${res.freed_mb.toFixed(1)} MB`)
    } catch (e) {
      showToast('回收失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setLogsBusy(null) }
  }

  const restartBackend = async () => {
    if (!await confirmAction({ message: '重启后端服务？当前对话会短暂中断，页面将自动重连。', danger: true, confirmText: '重启' })) return
    setLogsBusy('restart')
    try {
      await api.restart()
      showToast('已发送重启指令，等待服务恢复…')
      // 轮询健康检查后刷新页面
      const started = Date.now()
      const timer = setInterval(async () => {
        try {
          const res = await fetch('/api/health')
          if (res.ok) { clearInterval(timer); window.location.reload() }
        } catch { /* 重启中 */ }
        if (Date.now() - started > 60000) { clearInterval(timer); showToast('重启超时，请手动刷新页面', 'error') }
      }, 1500)
    } catch (e) {
      showToast('重启失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
      setLogsBusy(null)
    }
  }

  return (
    <PageFrame>
      <PageHeader
        title="设置"
        description="更改会自动保存。"
        actions={
          <>
            <Button nativeButton={false} variant="outline" size="sm" render={<Link to="/appearance" />}>外观</Button>
            <Button nativeButton={false} variant="ghost" size="sm" render={<Link to="/metrics" />}>运行指标</Button>
            <Button nativeButton={false} variant="ghost" size="sm" render={<Link to="/activity" />}>活动</Button>
          </>
        }
      />

      {panelLoadError && (
        <div role="alert" className="mb-4 flex items-center justify-between border-l-2 border-destructive py-1.5 pl-3 font-mono text-caption text-muted-foreground">
          <span>{panelLoadError}</span>
          <Button variant="ghost" size="sm" onClick={() => window.location.reload()}>重试面板</Button>
        </div>
      )}

      {loading ? (
        <div className="py-16 font-mono text-caption text-muted-foreground">正在读取设置…</div>
      ) : loadError ? (
        <div className="py-16">
          <p className="text-ui text-destructive">加载失败: {loadError}</p>
          <Button variant="ghost" size="sm" className="mt-3" onClick={() => void loadSettings()}>重试</Button>
        </div>
      ) : (
        <>
          <div className="settings-split">
            <aside className="settings-aside" aria-label="设置分区">
              <select aria-label="设置分区" className="settings-section-picker" value={activeSection} onChange={(event) => setActiveSection(event.target.value)}>
                {SECTION_GROUPS.map((group) => (
                  <optgroup key={group} label={group}>
                    {SECTIONS.filter((item) => item.group === group).map((item) => (
                      <option key={item.key} value={item.key}>{item.label}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
              {SECTION_GROUPS.map((group) => (
                <div key={group} className="settings-nav-group">
                  <p className="settings-nav-label">{group}</p>
                  {SECTIONS.filter((section) => section.group === group).map((section) => {
                    const active = activeSection === section.key
                    return (
                      <button
                        key={section.key}
                        type="button"
                        aria-current={active ? 'page' : undefined}
                        onClick={() => setActiveSection(section.key)}
                        className={active ? 'settings-nav-item is-active' : 'settings-nav-item'}
                      >
                        <span>{section.label}</span>
                      </button>
                    )
                  })}
                </div>
              ))}
            </aside>

            <div className="settings-main">
              <SettingBlock title="上下文管理" desc="压缩触发余量、压缩后保留的近期内容，以及切换分支时的摘要行为。" active={activeSection === 'compaction'}>
            <Row label="启用上下文压缩" desc="当对话过长时自动压缩历史消息，保留结论与关键事实。">
              <Switch checked={settings['compaction.enabled'] !== false} onCheckedChange={() => toggle('compaction.enabled')} aria-label="启用上下文压缩" />
            </Row>
            {/* SETTINGS-VIS-001：这三个键 pi 一直有（默认 16384 / 20000），
                但 Maxma 此前没登记也没暴露，用户只能手改 settings.json。 */}
            <Row label="压缩触发余量" desc="上下文剩余量低于该值就开始压缩。调大=更早压缩、更安全；调小=省更多原文。">
              <Slider k="compaction.reserveTokens" min={2000} max={64000} step={1000} suffix=" token"
                value={num('compaction.reserveTokens', 16384)} onChange={(v) => set('compaction.reserveTokens', v)} />
            </Row>
            <Row label="压缩后保留" desc="压缩时原样保留的近期内容量。调大=保留更多上下文，但更费 token。">
              <Slider k="compaction.keepRecentTokens" min={2000} max={80000} step={1000} suffix=" token"
                value={num('compaction.keepRecentTokens', 20000)} onChange={(v) => set('compaction.keepRecentTokens', v)} />
            </Row>
            <Row label="分支摘要不询问" desc="切换分支时直接按默认行为处理，不弹「是否总结离开的分支」。">
              <Switch checked={settings['branchSummary.skipPrompt'] === true} onCheckedChange={() => toggle('branchSummary.skipPrompt')} aria-label="分支摘要不询问" />
            </Row>
          </SettingBlock>

          <SettingBlock title="模型行为" desc="缓存预热、默认思考档位，以及回答里是否展示推理过程。" active={activeSection === 'model'}>
            <Row label="缓存预热" desc="在跑或空闲时保持模型侧提示缓存的热度，减少重复计费。保存后当前会话立即生效。">
              <select className="border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-1.5 font-mono text-caption" aria-label="缓存预热"
                value={String(settings['cacheWarming'] ?? 'streaming')} onChange={(e) => set('cacheWarming', e.target.value)}>
                <option value="streaming">运行中预热</option>
                <option value="idle">空闲也预热</option>
                <option value="off">关闭</option>
              </select>
            </Row>
            <Row label="默认思考档位" desc="新会话使用的推理强度。已有会话不受影响。">
              <select className="border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-1.5 font-mono text-caption" aria-label="默认思考档位"
                value={String(settings['defaultThinkingLevel'] ?? 'medium')} onChange={(e) => set('defaultThinkingLevel', e.target.value)}>
                <option value="off">关闭</option>
                <option value="minimal">最简</option>
                <option value="low">低</option>
                <option value="medium">中</option>
                <option value="high">高</option>
                <option value="xhigh">很高</option>
                <option value="max">最大</option>
              </select>
            </Row>
            <Row label="隐藏思考过程" desc="不展示模型的推理块，只显示最终回答。">
              <Switch checked={settings['hideThinkingBlock'] === true} onCheckedChange={() => toggle('hideThinkingBlock')} aria-label="隐藏思考过程" />
            </Row>
            <Row label="下一轮提示" desc="每轮答完后，用当前模型替你想三句可以接着说的话，显示在输入框上方；点一下填进草稿，不会自动发送。会多一次小请求。">
              <Switch checked={settings['nextPromptSuggestions'] !== false} onCheckedChange={() => toggle('nextPromptSuggestions')} aria-label="下一轮提示" />
            </Row>
          </SettingBlock>

          <SettingBlock title="图片" desc="发送图片前的自动缩放与拦截规则。" active={activeSection === 'images'}>
            <Row label="自动缩放" desc="发送前把大图缩到 2000×2000 以内，避免超出模型限制。">
              <Switch checked={settings['images.autoResize'] !== false} onCheckedChange={() => toggle('images.autoResize')} aria-label="图片自动缩放" />
            </Row>
            <Row label="禁止发送图片" desc="开启后图片不会随消息发给模型（仍可留在本地对话里）。">
              <Switch checked={settings['images.blockImages'] === true} onCheckedChange={() => toggle('images.blockImages')} aria-label="禁止发送图片" />
            </Row>
          </SettingBlock>

          <SettingBlock title="容错" desc="调用失败后的重试次数、基础退避，以及是否自动重试。" active={activeSection === 'retry'}>
            <Row label="自动重试" desc="调用失败时自动重试。">
              <Switch checked={settings['retry.enabled'] !== false} onCheckedChange={() => toggle('retry.enabled')} aria-label="自动重试" />
            </Row>
            <Row label="最大重试次数">
              <Slider k="retry.maxRetries" min={1} max={10} suffix="次"
                value={num('retry.maxRetries', 3)} onChange={(v) => set('retry.maxRetries', v)} />
            </Row>
            <Row label="基础退避" desc="指数退避的起始间隔。">
              <Slider k="retry.baseDelayMs" min={100} max={5000} step={100} suffix="ms"
                value={num('retry.baseDelayMs', 2000)} onChange={(v) => set('retry.baseDelayMs', v)} />
            </Row>
          </SettingBlock>

          <SettingBlock title="交互" desc="连续发送多条消息，以及轮次进行中补充要求时，Agent 如何接收。" active={activeSection === 'interaction'}>
            <Field>
              <FieldLabel>转向模式</FieldLabel>
              <FieldDescription>连续发送多条消息时的处理方式。</FieldDescription>
              <select className="mt-1 w-56 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-1.5 font-mono text-caption" aria-label="转向模式"
                value={String(settings['steeringMode'] ?? 'one-at-a-time')} onChange={(e) => set('steeringMode', e.target.value)}>
                <option value="one-at-a-time">逐条处理（pi 默认）</option>
                <option value="all">全部接受</option>
              </select>
            </Field>
            <Field>
              <FieldLabel>追补模式</FieldLabel>
              <FieldDescription>轮次进行中发出的补充要求如何处理。</FieldDescription>
              <select className="mt-1 w-56 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-1.5 font-mono text-caption" aria-label="追补模式"
                value={String(settings['followUpMode'] ?? 'one-at-a-time')} onChange={(e) => set('followUpMode', e.target.value)}>
                <option value="one-at-a-time">逐条处理（pi 默认）</option>
                <option value="all">全部接受</option>
              </select>
            </Field>
          </SettingBlock>

          <SettingBlock title="推理预算" desc="当前会话的思考档位与各档 token 预算；输出上限/温度由模型与 provider 决定。" active={activeSection === 'reasoning'}>
            <Row
              label="思考档位"
              desc={
                availableLevels
                  ? `当前模型支持：${availableLevels.join(' / ')}。不支持的档位会被引擎钳到最接近的值。`
                  : '影响 send 时的 thinking 参数（引擎侧预算）。'
              }
            >
              <select className="w-32 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-1.5 font-mono text-caption" aria-label="思考档位"
                value={thinkingLevel} onChange={(e) => setThinkingLevel(e.target.value)}>
                {THINKING_LEVELS.map((l) => {
                  // 引擎没报告可用档位时不标注（宁可不标也不要标错）；
                  // 报告了就把不支持的标出来，避免用户选一个会被静默钳掉的档位。
                  const unsupported = availableLevels !== null && !availableLevels.includes(l.value)
                  return (
                    <option key={l.value} value={l.value}>
                      {l.label}{unsupported ? '（当前模型不支持）' : ''}
                    </option>
                  )
                })}
              </select>
            </Row>
            <Row label="输出上限与温度" desc="pi 的 PromptOptions 不暴露这两个参数：输出上限由模型目录决定，温度由 provider 决定；这里不再展示无效旋钮。">
              <span className="font-mono text-caption text-muted-foreground">由模型 / provider 决定</span>
            </Row>
            <Row label="思考预算 · 极简">
              <Slider k="thinkingBudgets.minimal" min={0} max={32000} step={512} suffix="tokens"
                value={num('thinkingBudgets.minimal', 1024)} onChange={(v) => set('thinkingBudgets.minimal', v)} />
            </Row>
            <Row label="思考预算 · 低">
              <Slider k="thinkingBudgets.low" min={0} max={64000} step={512} suffix="tokens"
                value={num('thinkingBudgets.low', 4096)} onChange={(v) => set('thinkingBudgets.low', v)} />
            </Row>
            <Row label="思考预算 · 中">
              <Slider k="thinkingBudgets.medium" min={0} max={128000} step={1024} suffix="tokens"
                value={num('thinkingBudgets.medium', 16384)} onChange={(v) => set('thinkingBudgets.medium', v)} />
            </Row>
            <Row label="思考预算 · 高">
              <Slider k="thinkingBudgets.high" min={0} max={256000} step={1024} suffix="tokens"
                value={num('thinkingBudgets.high', 32768)} onChange={(v) => set('thinkingBudgets.high', v)} />
            </Row>
          </SettingBlock>

          <SettingBlock title="记忆" desc="对话闲置一段时间后自动生成简短进展总结，消耗少量额外 token。" active={activeSection === 'memory'}>
            <Row label="闲置回顾" desc="对话闲置一段时间后自动生成简短进展总结（消耗少量额外 token）。">
              <Switch checked={settings['recap.enabled'] === true} onCheckedChange={() => toggle('recap.enabled')} aria-label="闲置回顾" />
            </Row>
            <Row label="闲置阈值" desc="多久没有交互算「闲置」。">
              <Slider k="recap.idleSeconds" min={30} max={3600} step={30} suffix="秒"
                value={num('recap.idleSeconds', 300)} onChange={(v) => set('recap.idleSeconds', v)} />
            </Row>
          </SettingBlock>

          <SettingBlock title="技能包" desc="从随包与用户目录加载 Agent 技能；关闭后新会话不再发现技能。" active={activeSection === 'skills'}>
            <Row label="启用技能" desc="从随包与用户目录加载 Agent 技能。">
              <Switch checked={settings['skills.enabled'] !== false} onCheckedChange={() => toggle('skills.enabled')} aria-label="启用技能" />
            </Row>
          </SettingBlock>

          <SettingBlock
            title="工作区"
            desc="Agent 执行命令、读写文件的默认目录。不选时用 Maxma 应用自身目录（便携包里就是解压目录）。"
            active={activeSection === 'workspace'}
          >
            <Row label="Agent 工作目录" desc="新会话生效；所选目录同时会被加入允许访问的根。">
              <div className="flex items-center gap-2">
                <code className="max-w-[280px] truncate font-mono text-caption text-muted-foreground">
                  {String(settings['workspace.root'] ?? '') || '未选择（使用应用目录）'}
                </code>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void (async () => {
                      try {
                        const { path } = await api.selectFolder()
                        if (!path) return
                        set('workspace.root', path)
                      } catch (err) {
                        showToast(`选择失败：${err instanceof Error ? err.message : String(err)}`, 'error')
                      }
                    })()
                  }}
                >
                  选择文件夹
                </Button>
                {String(settings['workspace.root'] ?? '') ? (
                  <Button variant="ghost" size="sm" onClick={() => set('workspace.root', '')}>
                    清除
                  </Button>
                ) : null}
              </div>
            </Row>
            <p className="px-4 pb-3 text-caption text-muted-foreground">
              对当前已打开的会话不生效：新建一个会话，Agent 才会在那个目录里工作。
            </p>
          </SettingBlock>

          <SettingBlock title="语音" desc="使用系统语音朗读回复；自动朗读会在每轮完成后触发。" active={activeSection === 'voice'}>
            <Row label="语音朗读" desc="使用系统语音朗读回复。">
              <Switch checked={tts.enabled} onCheckedChange={(v) => { setTts({ ...tts, enabled: v }); void api.updateTtsConfig({ ...tts, enabled: v }) }} aria-label="语音朗读" />
            </Row>
            <Row label="自动朗读回复" desc="每轮完成后自动朗读。">
              <Switch checked={tts.auto_read} onCheckedChange={(v) => { setTts({ ...tts, auto_read: v }); void api.updateTtsConfig({ ...tts, auto_read: v }) }} aria-label="自动朗读回复" />
            </Row>
          </SettingBlock>

          <SettingBlock title="维护" desc="导出错误日志、查看日志轮转占用，或在配置异常时重启后端。" active={activeSection === 'maintenance'}>
            <Row label="错误日志" desc="导出后端最近收集的异常（诊断用）。">
              <Button variant="outline" size="sm" disabled={logsBusy !== null} onClick={() => void exportErrorLog()}>
                {logsBusy === 'export' ? <Spinner className="size-3" /> : null} 导出
              </Button>
            </Row>
            <Row label="日志文件" desc={logs ? `${logs.count} 个文件，共 ${logs.total_mb.toFixed(1)} MB` : '查看日志目录与占用'}>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" disabled={logsBusy !== null} onClick={() => void loadLogs()}>
                  {logsBusy === 'load' ? <Spinner className="size-3" /> : null} 刷新列表
                </Button>
                <Button variant="outline" size="sm" disabled={logsBusy !== null} onClick={() => void clearOldLogs()}>
                  {logsBusy === 'clear' ? <Spinner className="size-3" /> : null} 清理旧日志
                </Button>
              </div>
            </Row>
            <Row label="上传文件" desc="回收 30 天前的上传缓存；历史图片从会话消息按需读取，不受影响。">
              <Button variant="outline" size="sm" disabled={logsBusy !== null} onClick={() => void clearUploads()}>
                {logsBusy === 'uploads' ? <Spinner className="size-3" /> : null} 回收旧上传
              </Button>
            </Row>
            {logs && (
              <div className="flex flex-col mt-1 gap-1.5 border-y border-[var(--nd-rule)] py-2 font-mono text-caption text-muted-foreground">
                <p className="truncate font-mono">{logs.logs_dir}</p>
                {logs.files.slice(0, 8).map((f) => (
                  <p key={f.name} className="flex justify-between gap-2"><span className="truncate font-mono">{f.name}</span><span>{f.size_mb.toFixed(2)} MB</span></p>
                ))}
                {logs.files.length === 0 && <p>（目录为空）</p>}
              </div>
            )}
            <Row
              label="命令执行环境"
              desc={
                shellInfo === null
                  ? '检测中…'
                  : shellInfo.bashOk
                    ? `bash 可用${shellInfo.bashPath ? `：${shellInfo.bashPath}` : ''}`
                    : '本机没有 bash，命令执行已切到 PowerShell。想让 Agent 用 bash 语法，安装 Git for Windows 即可（重启后生效）。'
              }
            >
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => window.open('https://git-scm.com/download/win', '_blank', 'noopener,noreferrer')}
                >
                  安装 Git for Windows
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    void navigator.clipboard.writeText('winget install --id Git.Git -e --source winget')
                      .then(() => showToast('已复制 winget 命令', 'success'))
                      .catch(() => showToast('复制失败，请手动执行：winget install --id Git.Git -e --source winget', 'error'))
                  }}
                >
                  复制 winget 命令
                </Button>
              </div>
            </Row>
            <Row label="重启后端" desc="配置或引擎异常时重启服务；页面会自动重连。">
              <Button variant="destructive" size="sm" disabled={logsBusy !== null} onClick={() => void restartBackend()}>
                {logsBusy === 'restart' ? <Spinner className="size-3" /> : null} 重启
              </Button>
            </Row>
          </SettingBlock>

          <SettingBlock title="扩展自动更新" desc="市场安装的扩展是否自动升级。默认全关——更新会替换磁盘上的可执行代码。" active={activeSection === 'extension-updates'}>
            <p className="settings-block-note">
              「检查」与「更新」是两件事：只开检查不会改动任何文件，只会在扩展页标出可更新的项。
              自动更新会走完整校验链（签名 → 摘要 → 依赖 → 试加载），任何一步失败都保留旧版本。
            </p>
            <Row label="启动时检查更新" desc="打开 Maxma 时拉一次市场索引比对版本；只读，不写盘。">
              <Switch
                checked={extUpdates.check_on_startup}
                onCheckedChange={(v) => { const next = { ...extUpdates, check_on_startup: v }; setExtUpdates(next); void api.updateExtensionUpdateConfig(next) }}
                aria-label="启动时检查更新"
              />
            </Row>
            <Row label="自动安装更新" desc="发现新版本时直接安装。关闭时只会在扩展页提示。">
              <Switch
                checked={extUpdates.auto_update}
                onCheckedChange={(v) => { const next = { ...extUpdates, auto_update: v }; setExtUpdates(next); void api.updateExtensionUpdateConfig(next) }}
                aria-label="自动安装更新"
              />
            </Row>
            <Row label="更新范围" desc="patch 只升补丁版（1.0.0 → 1.0.1）；all 任何新版本都升。">
              <select
                value={extUpdates.auto_update_scope}
                onChange={(e) => { const next = { ...extUpdates, auto_update_scope: e.target.value as 'patch' | 'all' }; setExtUpdates(next); void api.updateExtensionUpdateConfig(next) }}
                className="border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-1.5 font-mono text-caption outline-none focus-visible:border-ring"
                aria-label="更新范围"
                disabled={!extUpdates.auto_update}
              >
                <option value="patch">仅补丁版本</option>
                <option value="all">任何新版本</option>
              </select>
            </Row>
            <Row label="后台检查间隔（分钟）" desc="0 = 关闭周期性检查。只在开启了上面任一项时才生效。">
              <input
                type="number" min={0} max={1440} value={extUpdates.check_interval_minutes}
                onChange={(e) => setExtUpdates({ ...extUpdates, check_interval_minutes: Number(e.target.value) })}
                onBlur={() => void api.updateExtensionUpdateConfig(extUpdates)}
                className="w-24 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-1.5 font-mono text-caption outline-none focus-visible:border-ring"
                aria-label="后台检查间隔"
              />
            </Row>
            {extUpdates.auto_update && (
              <p className="settings-block-note text-[var(--clash)]">
                自动更新已开启：发现符合范围的新版本时会自动替换扩展目录。版本号未变但内容变化的情况不会被自动替换。
              </p>
            )}
          </SettingBlock>

          <SettingBlock title="子 Agent" desc="把独立子任务并行委派出去；每个子 Agent 有独立上下文，不能再继续委派。" active={activeSection === 'subagent'}>
            <p className="settings-block-note">
              子 Agent 由 pi 的 SDK 进程内会话实现（每次委派独立上下文，只读文件 + 执行命令，不能再委派）。
              开启后模型会获得 <code className="font-mono">subagent</code> 工具；改动对新建会话生效。
            </p>
            <Row label="启用子 Agent" desc="开启后模型可把独立子任务并行委派出去。">
              <Switch checked={subagent.enabled} onCheckedChange={(v) => { setSubAgent({ ...subagent, enabled: v }); void api.updateSubAgentConfig({ ...subagent, enabled: v }) }} aria-label="启用子 Agent" />
            </Row>
            <Row label="最大并行" desc="1–8。超过的任务排队执行。">
              <input
                type="number" min={1} max={8} value={subagent.max_concurrent}
                onChange={(e) => setSubAgent({ ...subagent, max_concurrent: Number(e.target.value) })}
                onBlur={() => void api.updateSubAgentConfig(subagent)}
                className="w-20 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-1.5 font-mono text-caption outline-none focus-visible:border-ring"
                aria-label="最大并行"
              />
            </Row>
            <Row label="单任务超时（秒）" desc="30–1800。超时的子任务按失败返回给父会话。">
              <input
                type="number" min={30} max={1800} value={subagent.timeout_seconds}
                onChange={(e) => setSubAgent({ ...subagent, timeout_seconds: Number(e.target.value) })}
                onBlur={() => void api.updateSubAgentConfig(subagent)}
                className="w-24 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-1.5 font-mono text-caption outline-none focus-visible:border-ring"
                aria-label="单任务超时"
              />
            </Row>
          </SettingBlock>
            </div>
          </div>
        </>
      )}
    </PageFrame>
  )
}
