import { useEffect, useMemo, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  ArrowRight,
  Brain,
  CheckCircle2,
  Cpu,
  FolderOpen,
  Layers,
  Lock,
  MessageSquare,
  RefreshCw,
  UserRound,
  Wrench,
  type LucideIcon,
} from 'lucide-react'
import { Disclosure, PageFrame, PageHeader, PageSection } from '@/components/layout/PageFrame'
import { useCapabilitiesStore } from '@/stores/capabilities'
import { useChatStore } from '@/stores/chat'
import { useProviderStore } from '@/stores/provider'
import { useSessionStore } from '@/stores/session'

type SetupTone = 'ready' | 'idle' | 'issue' | 'pending'

interface SetupStatus {
  id: string
  label: string
  tone: SetupTone
  value: string
  detail: string
}

interface HelpIntent {
  id: string
  icon: LucideIcon
  title: string
  description: string
  state: string
  tone: SetupTone
  actionLabel: string
  onSelect: () => void
}

interface Capability {
  icon: LucideIcon
  title: string
  desc: string
}

const capabilities: Capability[] = [
  { icon: MessageSquare, title: '多模型对话', desc: '支持 40+ 提供商（OpenAI / DeepSeek / Qwen / Ollama 等），可随时切换、fallback、对比' },
  { icon: Wrench, title: 'MCP 工具生态', desc: '通过 Model Context Protocol 接入文件、数据库、命令行、Web 服务等任意工具' },
  { icon: Layers, title: 'Skills 技能', desc: '用 Markdown 沉淀工作流与规范，AI 会根据上下文自动加载相关 Skill' },
  { icon: Brain, title: '长期记忆', desc: '记住你的偏好、项目背景、历史决策；可私密模式临时关闭' },
  { icon: UserRound, title: '人设系统', desc: '为 AI 设定角色、语气、专业领域，适配不同场景' },
  { icon: Lock, title: '本地优先', desc: '所有数据保存在本地，无需注册账号；拒止锚强制阻断 + 工具调用逐次确认' },
]

interface FaqSegment {
  text: string
  strong?: boolean
  code?: boolean
}

interface Faq {
  q: string
  segments: FaqSegment[]
}

const faqs: Faq[] = [
  {
    q: '需要付费吗？',
    segments: [
      { text: 'Maxma 本身完全免费开源，并内置无需 API Key 的免费模型通道。你也可以为使用的 AI 模型付费（如 OpenAI / DeepSeek 按 API 调用计费），或使用 ' },
      { text: 'Ollama', strong: true },
      { text: ' 运行本地模型，完全免费。' },
    ],
  },
  {
    q: '我的对话数据会被上传到哪里？',
    segments: [
      { text: '对话内容仅保存在本地（' },
      { text: 'api/data/const-sessions/', code: true },
      { text: '）。当你与 AI 对话时，消息会直接发送给你配置的模型提供商（如 OpenAI），但 Maxma 本身不中转、不存储你的数据到第三方服务器。' },
    ],
  },
  {
    q: '不知道选哪个模型？',
    segments: [
      { text: '想立即开始可先使用 Maxma 内置的免费模型。国内用户也推荐 ' },
      { text: 'DeepSeek', strong: true },
      { text: '（性价比高、注册即送免费额度、中文表现优秀）或 ' },
      { text: '通义千问 Qwen', strong: true },
      { text: '（阿里云、免费额度充足）。海外用户推荐 ' },
      { text: 'OpenAI', strong: true },
      { text: '（体验最佳）。完全离线/隐私敏感场景推荐 ' },
      { text: 'Ollama', strong: true },
      { text: '（本地运行，无需 API Key）。' },
    ],
  },
  {
    q: '和 Claude Desktop / ChatGPT Desktop 有什么区别？',
    segments: [
      { text: 'Maxma 是 ' },
      { text: '本地优先', strong: true },
      { text: ' 的——你掌控所有数据；' },
      { text: '模型无关', strong: true },
      { text: '——可接入任意 OpenAI 兼容 API；' },
      { text: '可扩展', strong: true },
      { text: '——通过 MCP 接入任意工具；' },
      { text: '可定义', strong: true },
      { text: '——通过 Skills 沉淀工作流。竞品通常是封闭生态，模型/工具/数据都被锁定。' },
    ],
  },
  {
    q: '什么是 MCP？我能用它做什么？',
    segments: [
      { text: 'MCP（Model Context Protocol）是一种让 AI 与外部工具通信的开放协议。通过配置 MCP 服务器，你的 AI 能读写文件、查询数据库、执行命令、抓取网页、管理代码仓库等。访问「MCP 服务」页面查看内置示例。' },
    ],
  },
  {
    q: '不会写代码能用吗？',
    segments: [
      { text: '可以。Maxma 提供 GUI 化配置：所有模型、MCP、Skills、记忆、人设都可通过界面管理。内置 Onboarding 引导和示例 MCP 服务器，开箱即用。极客用户可深入自定义 Markdown / YAML / 命令行，普通用户无需触碰代码。' },
    ],
  },
  {
    q: '斜杠命令是什么？有哪些可用？',
    segments: [
      { text: '在输入框输入 / 会弹出全部斜杠命令——Maxma 的进阶操作统一由命令管理，无需记忆分散的功能按钮：' },
      { text: '/help', strong: true },
      { text: ' 命令帮助；' },
      { text: '/plan', strong: true },
      { text: ' 计划模式；' },
      { text: '/goal <目标>', strong: true },
      { text: ' 设定目标（子命令 pause/resume/drop）；' },
      { text: '/checkpoint [restore]', strong: true },
      { text: ' 检查点/回退；' },
      { text: '/undo', strong: true },
      { text: ' 撤回上一轮；' },
      { text: '/retry', strong: true },
      { text: ' 重试；' },
      { text: '/compact [摘要要求]', strong: true },
      { text: ' 压缩上下文，可指定摘要重点；' },
      { text: '/clear', strong: true },
      { text: ' 清空会话；' },
      { text: '/private /auto', strong: true },
      { text: ' 私密模式与自动执行开关。' },
    ],
  },
  {
    q: '如何让 AI 遵循固定工作流（如写周报、代码评审）？',
    segments: [
      { text: '创建一个 ' },
      { text: 'Skill', strong: true },
      { text: '（Markdown 文档），描述该任务的步骤、规范、格式要求。当你说出相关指令时（如"帮我写周报"），Maxma 会自动加载该 Skill 并让 AI 遵循。前往「工具与扩展」页面查看已发现的 Skills。' },
    ],
  },
  {
    q: '数据安全吗？AI 能访问我的哪些文件？',
    segments: [
      { text: 'AI 的文件工具只允许访问你显式授权的工作区根与路径 allowlist；绝对越界、UNC、..、符号链接会在工具执行前被拒。' },
      { text: '「拒止锚」再挡敏感路径。权限档位决定审批：只读硬拒绝写入与执行，逐次确认 / 执行前确认按档位弹卡，自动执行不弹卡但仍受路径策略约束。', strong: true },
    ],
  },
]

interface CompareCell {
  text: string
  highlight?: boolean
}

interface CompareRow {
  cap: string
  maxma: CompareCell
  claude: CompareCell
  chatgpt: CompareCell
}

const comparison: CompareRow[] = [
  { cap: '模型选择', maxma: { text: '40+ 提供商，自由切换', highlight: true }, claude: { text: '仅 Claude 系列' }, chatgpt: { text: '仅 OpenAI 系列' } },
  { cap: '数据存储', maxma: { text: '完全本地', highlight: true }, claude: { text: '云端（Anthropic 服务器）' }, chatgpt: { text: '云端（OpenAI 服务器）' } },
  { cap: '工具扩展', maxma: { text: 'MCP 开放协议，任意工具', highlight: true }, claude: { text: 'MCP 完整支持' }, chatgpt: { text: '内置工具，不可扩展' } },
  { cap: '工作流定义', maxma: { text: 'Skills（Markdown）', highlight: true }, claude: { text: 'Projects（受限）' }, chatgpt: { text: 'GPTs / Projects' } },
  { cap: '长期记忆', maxma: { text: '本地持久化，可私密', highlight: true }, claude: { text: '有限（Project 内存）' }, chatgpt: { text: '有限（Memory 功能）' } },
  { cap: '本地模型', maxma: { text: '支持 Ollama / vLLM', highlight: true }, claude: { text: '不支持' }, chatgpt: { text: '不支持' } },
  { cap: '开源', maxma: { text: '开源', highlight: true }, claude: { text: '闭源' }, chatgpt: { text: '闭源' } },
]

const dataPath = 'api/data/'

interface Step {
  title: string
  desc: ReactNode
}

const inlineLink = 'nd-link'

const steps: Step[] = [
  {
    title: '配置一个 AI 模型',
    desc: (
      <>
        前往<Link to="/providers" className={inlineLink}>模型设置</Link>页面，选择一个提供商（推荐 <strong className="text-foreground font-semibold">DeepSeek</strong> 注册即送免费额度，或 <strong className="text-foreground font-semibold">Ollama</strong> 完全本地运行）。云端服务填入 API Key，本地服务无需填写。
      </>
    ),
  },
  {
    title: '回到对话页开始聊天',
    desc: (
      <>
        在对话页输入任何问题，Maxma 会调用所选模型进行回复。可使用上方示例或自由提问。<Link to="/" className={inlineLink}>→ 返回对话</Link>
      </>
    ),
  },
  {
    title: '按需扩展能力',
    desc: (
      <>
        想让 AI 读写文件？配置 <Link to="/mcp" className={inlineLink}>MCP 服务器</Link>。想让 AI 遵循固定流程？在对话中让 AI 学习并使用 Skill。想让 AI 记住你的偏好？启用 <Link to="/memory" className={inlineLink}>长期记忆</Link>。
      </>
    ),
  },
]

function renderSegment(seg: FaqSegment, i: number) {
  if (seg.strong) return <strong key={i} className="text-foreground font-semibold">{seg.text}</strong>
  if (seg.code) return <code key={i} className="border-b border-[var(--nd-rule)] px-2 py-1.5 font-mono text-micro">{seg.text}</code>
  return <span key={i}>{seg.text}</span>
}

function CompareCellView({ cell }: { cell: CompareCell }) {
  return cell.highlight
    ? <strong className="text-foreground font-semibold">{cell.text}</strong>
    : <>{cell.text}</>
}

export default function HelpView() {
  const navigate = useNavigate()
  const sessionId = useSessionStore((s) => s.sessionId)
  const sessionCount = useSessionStore((s) => s.sessions.length)
  const providerLoaded = useProviderStore((s) => s.loaded)
  const providerLoading = useProviderStore((s) => s.loading)
  const providerTotal = useProviderStore((s) => s.allProviders.length)
  const providerEnabled = useProviderStore((s) => s.enabledProviders.length)
  const providersAttention = useProviderStore((s) => s.providersNeedingAttention.length)
  const providerError = useProviderStore((s) => s.errorMessage)
  const currentModel = useChatStore((s) => s.currentModel)
  const chatStatus = useChatStore((s) => (sessionId ? s.allSessionStatuses[sessionId] : undefined))
  const capabilityManifest = useCapabilitiesStore((s) => s.capabilities)
  const capabilitiesLoading = useCapabilitiesStore((s) => s.loading)
  const capabilitiesError = useCapabilitiesStore((s) => s.error)
  const toolCount = useCapabilitiesStore((s) => s.toolCount)
  const version = useCapabilitiesStore((s) => s.version)

  useEffect(() => {
    if (!providerLoaded) void useProviderStore.getState().loadProviders(1)
  }, [providerLoaded])

  useEffect(() => {
    void useCapabilitiesStore.getState().fetchCapabilities()
  }, [])

  const mcpCount = capabilityManifest?.mcp_servers?.length ?? 0
  const serviceTone: SetupTone = capabilityManifest
    ? 'ready'
    : capabilitiesError
      ? 'issue'
      : capabilitiesLoading
        ? 'pending'
        : 'pending'
  const providerTone: SetupTone = providerError
    ? 'issue'
    : providerEnabled > 0
      ? providersAttention > 0 ? 'issue' : 'ready'
      : providerLoaded ? 'idle' : 'pending'
  const sessionTone: SetupTone = !sessionId
    ? 'pending'
    : chatStatus?.connected ? 'ready' : 'idle'
  const toolTone: SetupTone = toolCount > 0 || mcpCount > 0
    ? 'ready'
    : capabilityManifest ? 'idle' : 'pending'

  const setupStatuses = useMemo<SetupStatus[]>(() => [
    {
      id: 'service',
      label: '后端服务',
      tone: serviceTone,
      value: capabilityManifest ? (version ? `已连接 · v${version}` : '已连接') : capabilitiesError ? '读取失败' : '读取中',
      detail: capabilitiesError || (capabilityManifest ? '能力清单与工具目录已返回。' : '正在读取能力清单。'),
    },
    {
      id: 'providers',
      label: '模型渠道',
      tone: providerTone,
      value: providerLoading && !providerLoaded
        ? '读取中'
        : providerError
          ? '读取失败'
          : providerEnabled > 0
            ? `${providerEnabled} 个已启用`
            : providerLoaded ? '尚未配置' : '等待读取',
      detail: providerError || (providerTotal > 0
        ? `共 ${providerTotal} 个渠道${providersAttention > 0 ? `，${providersAttention} 个需要检查` : ''}。`
        : '还没有配置模型渠道。'),
    },
    {
      id: 'session',
      label: '当前会话',
      tone: sessionTone,
      value: !sessionId
        ? '尚未就绪'
        : chatStatus?.connected
          ? chatStatus.isStreaming ? '正在生成' : '已连接'
          : '等待连接',
      detail: !sessionId
        ? `本地会话列表已有 ${sessionCount} 项。`
        : currentModel ? `当前模型：${currentModel}` : '会话存在，尚未收到模型事件。',
    },
    {
      id: 'tools',
      label: '工具与扩展',
      tone: toolTone,
      value: capabilityManifest ? `${toolCount} 个工具` : '等待读取',
      detail: capabilityManifest
        ? `${mcpCount} 个 MCP 服务已进入能力清单。`
        : '读取能力清单后可核对工具和 MCP 服务数量。',
    },
  ], [
    capabilityManifest,
    capabilitiesError,
    chatStatus?.connected,
    chatStatus?.isStreaming,
    currentModel,
    mcpCount,
    providerEnabled,
    providerError,
    providerLoaded,
    providerLoading,
    providersAttention,
    providerTotal,
    serviceTone,
    sessionCount,
    sessionId,
    sessionTone,
    providerTone,
    toolCount,
    toolTone,
    version,
  ])

  const focusWhenReady = (selector: string) => {
    let attempts = 0
    const run = () => {
      const target = document.querySelector<HTMLElement>(selector)
      if (!target) {
        attempts += 1
        if (attempts < 30) window.setTimeout(run, 70)
        return
      }
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
      target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' })
      const focusable = target.matches('input, button, select, textarea, a')
        ? target
        : target.querySelector<HTMLElement>('input, button, select, textarea, a')
      ;(focusable ?? target).focus({ preventScroll: true })
    }
    window.setTimeout(run, 50)
  }

  const goToSection = (to: string, selector: string) => {
    navigate(to)
    focusWhenReady(selector)
  }

  const startConversation = () => {
    navigate('/')
    let attempts = 0
    const run = () => {
      if (document.querySelector('[data-slot="composer"] textarea')) {
        window.dispatchEvent(new CustomEvent('maxma:focus-composer'))
        return
      }
      attempts += 1
      if (attempts < 30) window.setTimeout(run, 70)
    }
    window.setTimeout(run, 50)
  }

  const repairTarget = providerError || providersAttention > 0
    ? '/providers'
    : sessionId && chatStatus && !chatStatus.connected
      ? '/'
      : capabilitiesError
        ? '/metrics'
        : '/providers'
  const repairSelector = repairTarget.startsWith('/providers') ? '[id="add-model"] button' : '[id="metric-diagnosis"]'
  const issueCount = [
    serviceTone === 'issue',
    providerTone === 'issue',
    sessionId && chatStatus && !chatStatus.connected,
  ].filter(Boolean).length

  const intents: HelpIntent[] = [
    {
      id: 'chat',
      icon: MessageSquare,
      title: '开始对话',
      description: '回到当前会话，直接聚焦输入框。',
      state: sessionId ? (chatStatus?.connected ? '会话已连接' : '会话等待连接') : '会话尚未就绪',
      tone: sessionTone,
      actionLabel: '进入对话',
      onSelect: startConversation,
    },
    {
      id: 'provider',
      icon: Cpu,
      title: '连接模型',
      description: '添加云端渠道，或探测本机 Ollama / LM Studio。',
      state: providerEnabled > 0 ? `${providerEnabled} 个渠道已启用` : providerLoaded ? '尚未配置渠道' : '正在读取渠道',
      tone: providerTone,
      actionLabel: '打开模型设置',
      onSelect: () => goToSection('/providers', '[id="add-model"] button'),
    },
    {
      id: 'files',
      icon: FolderOpen,
      title: '让 AI 读写文件',
      description: '查看 MCP 服务、内置工具与 Skills 的接入入口。',
      state: capabilityManifest ? `工具 ${toolCount} · MCP ${mcpCount}` : '等待能力清单',
      tone: toolTone,
      actionLabel: '打开工具与扩展',
      onSelect: () => goToSection('/extensions?tab=mcp', '[role="tab"][aria-selected="true"]'),
    },
    {
      id: 'repair',
      icon: RefreshCw,
      title: '修复连接',
      description: '跳到当前最可能需要检查的页面，不自动修改配置。',
      state: issueCount > 0 ? `${issueCount} 个检查项` : capabilitiesError ? '能力清单不可读' : '当前未见异常',
      tone: issueCount > 0 || capabilitiesError ? 'issue' : 'ready',
      actionLabel: '前往检查',
      onSelect: () => {
        if (repairTarget === '/') startConversation()
        else goToSection(repairTarget, repairSelector)
      },
    },
  ]

  return (
    <PageFrame width="reading">
      <PageHeader
        title="帮助与关于"
        description="先核对当前接入状态，再按意图直达对应入口，最后查静态说明。"
      />

        <PageSection
          id="setup-guide"
          title="实时接入台"
          description="状态来自当前会话、渠道列表与能力清单；这里只读取，不会替你修改配置。"
          actions={<span className="nd-meta">只读状态</span>}
        >
          {(capabilitiesError || providerError) && (
            <p className="help-live-fallback">
              部分实时状态暂时不可读，下方静态说明与常见问题仍然可用。
            </p>
          )}

          <div className="help-status-strip" aria-label="当前接入状态">
            {setupStatuses.map((status) => (
              <div key={status.id} className="help-status" data-tone={status.tone}>
                <div className="help-status__top">
                  <span className="help-status__dot" aria-hidden />
                  <span>{status.label}</span>
                </div>
                <strong>{status.value}</strong>
                <p>{status.detail}</p>
              </div>
            ))}
          </div>

          <div className="help-intent-grid" aria-label="按意图开始使用">
            {intents.map((intent) => {
              const Icon = intent.icon
              return (
                <button
                  key={intent.id}
                  type="button"
                  className="help-intent"
                  data-tone={intent.tone}
                  onClick={intent.onSelect}
                >
                  <span className="help-intent__icon"><Icon className="size-4" aria-hidden /></span>
                  <span className="help-intent__copy">
                    <span className="help-intent__title">{intent.title}</span>
                    <span className="help-intent__description">{intent.description}</span>
                  </span>
                  <span className="help-intent__footer">
                    <span className="help-intent__state">
                      <CheckCircle2 className="size-3" aria-hidden />
                      {intent.state}
                    </span>
                    <span className="help-intent__action">
                      {intent.actionLabel}
                      <ArrowRight className="size-3.5" aria-hidden />
                    </span>
                  </span>
                </button>
              )
            })}
          </div>
        </PageSection>

        <PageSection title="Maxma 是什么？">
          <p className="mb-2.5 max-w-[68ch] text-body leading-relaxed text-muted-foreground">
            <strong className="text-foreground font-semibold">Maxma</strong> 是一款 <strong className="text-foreground font-semibold">本地优先</strong> 的 AI 桌面工作站。它把大模型对话、工具调用、MCP 生态、
            可复用 Skills、长期记忆与人设系统整合在一个应用中，所有数据都保存在你的电脑上，无需注册账号、无需上云。
          </p>
          <p className="max-w-[68ch] text-body leading-relaxed text-muted-foreground">
            和 Claude Desktop / ChatGPT Desktop 等云端方案不同，Maxma 让你 <strong className="text-foreground font-semibold">掌控自己的 AI</strong>：
            自由选择模型（DeepSeek / OpenAI / Qwen / Ollama 本地模型等 40+ 提供商）、
            自由扩展工具（通过 MCP 协议接入文件、数据库、命令行、Web 服务）、
            自由定义工作方式（通过 Skills 沉淀你的流程规范）。
          </p>
        </PageSection>

        <PageSection title="核心能力一览">
          <div className="grid grid-cols-1 gap-x-8 sm:grid-cols-2">
            {capabilities.map((cap) => {
              const Icon = cap.icon
              return (
                <div key={cap.title} className="flex items-start gap-3 border-t border-[var(--nd-rule)] py-3">
                  <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div>
                    <div className="text-ui font-medium text-foreground">{cap.title}</div>
                    <div className="mt-1 text-caption leading-relaxed text-muted-foreground">{cap.desc}</div>
                  </div>
                </div>
              )
            })}
          </div>
        </PageSection>

        <PageSection title="三步开始使用">
          <ol className="flex list-none flex-col p-0">
            {steps.map((step, idx) => (
              <li key={idx} className="grid grid-cols-[2rem_minmax(0,1fr)] gap-3 border-t border-[var(--nd-rule)] py-3">
                <span className="nd-index pt-1">0{idx + 1}</span>
                {/* min-w-0 + break-words：flex 子项默认 min-width:auto，长英文串会顶穿右边框 */}
                <div className="min-w-0 flex-1 break-words">
                  <div className="text-ui font-medium text-foreground">{step.title}</div>
                  <div className="mt-1 text-caption leading-relaxed text-muted-foreground">{step.desc}</div>
                </div>
              </li>
            ))}
          </ol>
        </PageSection>

        <PageSection title="常见问题 FAQ">
          <div className="flex flex-col border-t border-[var(--nd-rule)]">
            {faqs.map((faq, idx) => (
              <details key={idx} className="group border-b border-[var(--nd-rule)]">
                <summary className="cursor-pointer select-none break-words px-0 py-3 text-ui font-medium text-foreground list-none">
                  {faq.q}
                </summary>
                <p className="break-words pb-3.5 text-caption leading-relaxed text-muted-foreground">
                  {faq.segments.map(renderSegment)}
                </p>
              </details>
            ))}
          </div>
        </PageSection>

        <PageSection title="与 Claude Desktop / ChatGPT Desktop 的区别">
          <Disclosure title="七项能力对比" summary="模型选择、数据存储、工具扩展、工作流、记忆、本地模型、开源">
            <div className="flex flex-col overflow-hidden border-y border-[var(--nd-rule)]">
              <div className="grid grid-cols-4 border-b border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] text-caption font-medium text-foreground">
                <div className="min-w-0 break-words border-r border-[var(--nd-rule)] px-3 py-2.5">能力</div>
                <div className="min-w-0 break-words border-r border-[var(--nd-rule)] px-3 py-2.5">Maxma</div>
                <div className="min-w-0 break-words border-r border-[var(--nd-rule)] px-3 py-2.5">Claude Desktop</div>
                <div className="min-w-0 break-words px-3 py-2.5">ChatGPT Desktop</div>
              </div>
              {comparison.map((row) => (
                <div key={row.cap} className="grid grid-cols-4 border-b border-[var(--nd-rule)] last:border-b-0">
                  <div className="min-w-0 break-words border-r border-[var(--nd-rule)] px-3 py-2.5 text-caption font-medium text-foreground">{row.cap}</div>
                  <div className="min-w-0 break-words border-r border-[var(--nd-rule)] px-3 py-2.5 text-caption text-muted-foreground"><CompareCellView cell={row.maxma} /></div>
                  <div className="min-w-0 break-words border-r border-[var(--nd-rule)] px-3 py-2.5 text-caption text-muted-foreground"><CompareCellView cell={row.claude} /></div>
                  <div className="min-w-0 break-words px-3 py-2.5 text-caption text-muted-foreground"><CompareCellView cell={row.chatgpt} /></div>
                </div>
              ))}
            </div>
          </Disclosure>
        </PageSection>

        <PageSection title="关于">
          <p className="mb-2.5 max-w-[68ch] text-body leading-relaxed text-muted-foreground">
            Maxma 是一个开源项目，遵循本地优先、隐私优先、可扩展的设计理念。
            所有数据保存在本地（<code className="border-b border-[var(--nd-rule)] px-2 py-1.5 font-mono text-micro text-foreground">{dataPath}</code>），不上传任何对话内容到第三方服务器（仅在你调用模型时直接与模型提供商通信）。
          </p>
          <p className="flex flex-wrap items-center gap-2 text-ui">
            <Link to="/privacy" className={inlineLink}>隐私仪表盘</Link>
            <span className="text-muted-foreground">·</span>
            <Link to="/appearance" className={inlineLink}>外观设置</Link>
            <span className="text-muted-foreground">·</span>
            <Link to="/user" className={inlineLink}>用户偏好</Link>
          </p>
        </PageSection>
    </PageFrame>
  )
}
