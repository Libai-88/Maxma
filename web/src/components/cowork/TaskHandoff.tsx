import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Cpu,
  Folder,
  FolderOpen,
  HardDrive,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { useCoworkStore, type CoworkHandoffResult } from '@/stores/cowork'
import type { CoworkModelProfile, CoworkModelRouteSummary, CoworkTask } from '@/types/cowork'
import {
  compactPath,
  deriveTaskTitle,
  getHandoffBlocker,
  PERMISSION_OPTIONS,
  PROFILE_OPTIONS,
  routeCostText,
  routeIdentity,
  TASK_TEMPLATES,
  workspaceProblem,
  type HandoffPanel,
  type HandoffTarget,
} from './handoffModel'

interface TaskHandoffProps {
  mode: 'empty' | 'create'
  projectId?: string
  projectTitle?: string
  projectRoots?: string[]
  projectDataPolicy?: string
  onCancel?: () => void
  onCreated: (task: CoworkTask, result: CoworkHandoffResult) => void
}

type RouteSnapshot =
  | { key: string; route: CoworkModelRouteSummary }
  | { key: string; error: string }

type BusyStage = 'creating' | 'starting' | null

function routeLocationLabel(route: CoworkModelRouteSummary | null): string {
  if (!route) return ''
  return route.location === 'local' ? '本机模型' : '云端模型'
}

function consentCopy(route: CoworkModelRouteSummary | null, profile: CoworkModelProfile): string {
  if (route?.location === 'cloud') {
    return `当前路线会把任务目标和必要的工作区内容发送到 ${route.provider_label} · ${route.model}。`
  }
  if (profile !== 'private') {
    return '当前优先使用本机模型，但执行中仍可能切换到云端模型。'
  }
  return '项目允许云端模型。当前策略只使用本机模型，不会切换到云端。'
}

export function TaskHandoff({
  mode,
  projectId,
  projectTitle,
  projectRoots = [],
  projectDataPolicy = 'cloud',
  onCancel,
  onCreated,
}: TaskHandoffProps) {
  const handoffTask = useCoworkStore((state) => state.handoffTask)
  const [title, setTitle] = useState('')
  const [titleTouched, setTitleTouched] = useState(false)
  const [objective, setObjective] = useState('')
  const [workspace, setWorkspace] = useState(() => projectRoots[0] ?? '')
  const [permission, setPermission] = useState('operate')
  const [selectedProfile, setSelectedProfile] = useState<CoworkModelProfile>('balanced')
  const [openPanel, setOpenPanel] = useState<HandoffPanel | null>(null)
  const [routeSnapshot, setRouteSnapshot] = useState<RouteSnapshot | null>(null)
  const [routeRetry, setRouteRetry] = useState(0)
  const [stableRouteIdentity, setStableRouteIdentity] = useState('')
  const [routeAnnouncement, setRouteAnnouncement] = useState('')
  const [cloudConsent, setCloudConsent] = useState(false)
  const [workspacePickerError, setWorkspacePickerError] = useState('')
  const [formError, setFormError] = useState('')
  const [validationHint, setValidationHint] = useState('')
  const [busyStage, setBusyStage] = useState<BusyStage>(null)

  const previewRequest = useRef(0)
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const objectiveRef = useRef<HTMLTextAreaElement | null>(null)
  const titleRef = useRef<HTMLInputElement | null>(null)
  const titleDetailsRef = useRef<HTMLDetailsElement>(null)
  const consentRef = useRef<HTMLInputElement | null>(null)
  const folderPickerRef = useRef<HTMLButtonElement | null>(null)
  const permissionFocusRef = useRef<HTMLInputElement | null>(null)
  const modelFocusRef = useRef<HTMLInputElement | null>(null)
  const panelFocusRequest = useRef<HandoffPanel | null>(null)
  const consentBoundTo = useRef('')
  const focusObjectiveAfterTemplate = useRef(false)
  const factRefs = useRef<Record<HandoffPanel, HTMLButtonElement | null>>({
    workspace: null,
    permission: null,
    model: null,
  })

  const effectivePolicy = projectDataPolicy === 'local_only' ? 'local_only' : 'cloud'
  const effectiveProfile: CoworkModelProfile = effectivePolicy === 'local_only' ? 'private' : selectedProfile
  const promptChars = Math.max(200, title.length + objective.length)
  const routeKey = [projectId ?? '', effectivePolicy, effectiveProfile, promptChars].join('\u0000')
  const currentRouteState = routeSnapshot?.key === routeKey ? routeSnapshot : null
  const route = currentRouteState && 'route' in currentRouteState ? currentRouteState.route : null
  const routeError = currentRouteState && 'error' in currentRouteState ? currentRouteState.error : ''
  const routePending = currentRouteState === null
  const routeFresh = route !== null
  const workspaceIssue = workspaceProblem(workspace, projectRoots, Boolean(projectId))
  const workspaceInvalid = Boolean(workspace.trim() && workspaceIssue)
  const blocker = getHandoffBlocker({
    title,
    objective,
    workspaceProblem: workspaceIssue,
    routePending,
    routeError,
    hasRoute: routeFresh,
    requiresConsent: effectivePolicy === 'cloud',
    cloudConsent,
  })
  const ready = blocker.target === null
  const consentBinding = [
    projectId ?? '',
    effectivePolicy,
    effectiveProfile,
    workspace,
    stableRouteIdentity,
  ].join('\u0000')

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return
    objectiveRef.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    previewRequest.current += 1
    const requestId = previewRequest.current
    if (previewTimer.current) clearTimeout(previewTimer.current)
    previewTimer.current = setTimeout(() => {
      previewTimer.current = null
      void api.previewCoworkModelRoute({
        project_id: projectId,
        data_policy: effectivePolicy,
        model_policy: { profile: effectiveProfile },
        prompt_chars: promptChars,
        long_document: objective.length > 20_000 || promptChars > 20_000,
      }).then((result) => {
        if (previewRequest.current !== requestId) return
        setRouteSnapshot({ key: routeKey, route: result.route })
        setStableRouteIdentity(routeIdentity(result.route))
        setRouteAnnouncement(
          `模型路线已更新。${routeLocationLabel(result.route)}，${result.route.provider_label}，${result.route.model}，${routeCostText(result.route)}。`,
        )
      }).catch((error: unknown) => {
        if (previewRequest.current !== requestId) return
        const message = error instanceof Error ? error.message : String(error)
        setRouteSnapshot({ key: routeKey, error: message })
        setRouteAnnouncement(`模型路线检查失败。${message}`)
      })
    }, 450)
    return () => {
      if (previewTimer.current) {
        clearTimeout(previewTimer.current)
        previewTimer.current = null
      }
      previewRequest.current += 1
    }
  }, [routeKey, routeRetry, projectId, effectivePolicy, effectiveProfile, promptChars, objective.length])

  useEffect(() => {
    if (!cloudConsent || consentBoundTo.current === consentBinding) return
    setCloudConsent(false)
    consentBoundTo.current = ''
    setValidationHint('执行范围已经变化，请重新确认云端使用范围')
  }, [cloudConsent, consentBinding])

  useEffect(() => {
    if (!openPanel || panelFocusRequest.current !== openPanel) return
    panelFocusRequest.current = null
    const frame = requestAnimationFrame(() => {
      if (openPanel === 'workspace') folderPickerRef.current?.focus()
      if (openPanel === 'permission') permissionFocusRef.current?.focus()
      if (openPanel === 'model') modelFocusRef.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [openPanel])

  useEffect(() => {
    if (!focusObjectiveAfterTemplate.current) return
    focusObjectiveAfterTemplate.current = false
    const frame = requestAnimationFrame(() => objectiveRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [objective])

  function openEditor(panel: HandoffPanel): void {
    if (busyStage) return
    panelFocusRequest.current = panel
    setOpenPanel(panel)
  }

  function toggleEditor(panel: HandoffPanel): void {
    if (openPanel === panel) {
      closeEditor()
      return
    }
    openEditor(panel)
  }

  function closeEditor(): void {
    const panel = openPanel
    setOpenPanel(null)
    if (!panel) return
    requestAnimationFrame(() => factRefs.current[panel]?.focus())
  }

  function updateObjective(value: string): void {
    setObjective(value)
    if (!titleTouched) setTitle(deriveTaskTitle(value))
    setValidationHint('')
  }

  function updateTitle(value: string): void {
    setTitleTouched(true)
    setTitle(value)
    setValidationHint('')
  }

  function applyTemplate(template: (typeof TASK_TEMPLATES)[number]): void {
    focusObjectiveAfterTemplate.current = true
    setTitle(template.title)
    setTitleTouched(true)
    setObjective(template.objective)
    setValidationHint('')
  }

  async function chooseFolder(): Promise<void> {
    setWorkspacePickerError('')
    try {
      const { path } = await api.selectFolder()
      if (path) setWorkspace(path)
    } catch (error) {
      setWorkspacePickerError(error instanceof Error ? error.message : String(error))
    }
  }

  function retryRoute(): void {
    setRouteSnapshot(null)
    setRouteRetry((value) => value + 1)
  }

  function focusTarget(target: HandoffTarget): void {
    if (target === 'objective') {
      objectiveRef.current?.focus()
      return
    }
    if (target === 'title') {
      if (titleDetailsRef.current) titleDetailsRef.current.open = true
      titleRef.current?.focus()
      return
    }
    if (target === 'workspace') {
      openEditor('workspace')
      return
    }
    if (target === 'model') {
      openEditor('model')
      return
    }
    consentRef.current?.focus()
  }

  async function submit(): Promise<void> {
    setBusyStage('creating')
    setFormError('')
    setValidationHint('')
    try {
      const result = await handoffTask({
        title: title.trim(),
        objective: objective.trim(),
        workspace_root: workspace.trim(),
        permission_mode: permission,
        project_id: projectId,
        data_policy: effectivePolicy,
        model_policy: { profile: effectiveProfile },
      }, (phase) => setBusyStage(phase))
      setBusyStage(null)
      onCreated(result.task, result)
    } catch (error) {
      setBusyStage(null)
      setFormError(error instanceof Error ? error.message : String(error))
    }
  }

  function attemptSubmit(): void {
    if (busyStage) return
    if (blocker.target) {
      setValidationHint(`还差一步。${blocker.text}`)
      focusTarget(blocker.target)
      return
    }
    void submit()
  }

  function handleRootKeyDown(event: React.KeyboardEvent<HTMLElement>): void {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') {
      if (openPanel) {
        event.preventDefault()
        closeEditor()
        return
      }
      if (mode === 'create' && onCancel && !busyStage) {
        event.preventDefault()
        onCancel()
      }
      return
    }
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault()
      attemptSubmit()
    }
  }

  function handleConsentChange(checked: boolean): void {
    setCloudConsent(checked)
    consentBoundTo.current = checked ? consentBinding : ''
    setValidationHint('')
  }

  const selectedPermission = PERMISSION_OPTIONS.find((option) => option.value === permission) ?? PERMISSION_OPTIONS[0]
  const selectedProfileOption = PROFILE_OPTIONS.find((option) => option.value === effectiveProfile) ?? PROFILE_OPTIONS[0]
  const modelFactValue = route
    ? routeLocationLabel(route)
    : routePending
      ? '正在核对模型路线…'
      : '模型路线需要重新检查'
  const modelFactDetail = route
    ? `${route.provider_label} · ${route.model}`
    : routePending
      ? '正在按当前任务计算'
      : routeError
  const modelFactMeta = route
    ? `${routeCostText(route)}${route.fallback ? ' · 已回退' : ''}`
    : selectedProfileOption.label
  const workspaceFactValue = workspace
    ? compactPath(workspace)
    : '还需要选择工作区'
  const routeAnnouncementText = routeAnnouncement

  return (
    <section
      className={`handoff handoff--${mode}`}
      aria-labelledby="handoff-heading"
      onKeyDown={handleRootKeyDown}
    >
      {mode === 'create' ? (
        <header className="handoff-masthead">
          <div className="handoff-masthead-copy">
            <h1 id="handoff-heading" className="handoff-masthead-title">新建任务</h1>
            <p>{projectTitle ? `项目 · ${projectTitle}` : '先写清结果，再核对执行边界。'}</p>
          </div>
          <Button variant="ghost" size="sm" disabled={Boolean(busyStage)} onClick={onCancel}>
            <ArrowLeft aria-hidden />
            返回任务
          </Button>
        </header>
      ) : (
        <h1 id="handoff-heading" className="handoff-sr-only">新建任务</h1>
      )}

      <div className="handoff-scroll scrollbar-thin">
        <div className="handoff-sheet">
          <div className="handoff-writing">
            <div className="handoff-field-head">
              <span className="handoff-kicker">你想拿到什么结果？</span>
            </div>
            <textarea
              ref={objectiveRef}
              className="handoff-objective"
              value={objective}
              onChange={(event) => updateObjective(event.target.value)}
              placeholder="比如：把三份访谈整理成一页纪要，末尾列出待确认的问题。"
              maxLength={20_000}
              aria-label="交付目标"
              disabled={Boolean(busyStage)}
            />
            {objective.trim() && (
              <details ref={titleDetailsRef} className="mt-2 text-caption text-muted-foreground">
                <summary className="cursor-pointer break-words py-1">{title.trim() ? `任务名：${title}` : '补一个任务名'}</summary>
                <input
                  ref={titleRef}
                  className="handoff-title-input"
                  value={title}
                  onChange={(event) => updateTitle(event.target.value)}
                  placeholder="任务名会先从目标里提取"
                  maxLength={200}
                  aria-label="任务标题"
                  disabled={Boolean(busyStage)}
                />
              </details>
            )}

            {!objective.trim() && (
              <div className="handoff-templates">
                <div className="handoff-template-head">
                  <span className="handoff-kicker">起稿样例</span>
                  <span>选一个接近的起点，再改成你的要求</span>
                </div>
                <div className="handoff-template-list">
                  {TASK_TEMPLATES.map((template) => (
                    <button
                      key={template.id}
                      type="button"
                      className="handoff-template"
                      onClick={() => applyTemplate(template)}
                      disabled={Boolean(busyStage)}
                    >
                      {template.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="handoff-conditions">
            {openPanel === 'workspace' && (
              <div
                id="handoff-editor-workspace"
                className="handoff-editor"
                role="region"
                aria-label="工作区设置"
              >
                <div className="handoff-editor-head">
                  <div>
                    <span className="handoff-kicker">工作区</span>
                    <p className="handoff-editor-title">任务只能读取这里，产物会写到独立目录。</p>
                  </div>
                  <Button variant="ghost" size="icon-sm" aria-label="完成工作区设置" onClick={closeEditor}>
                    <X aria-hidden />
                  </Button>
                </div>
                <div className="handoff-workspace-row">
                  <Button ref={folderPickerRef} variant="outline" size="sm" onClick={() => void chooseFolder()} disabled={Boolean(busyStage)}>
                    <FolderOpen aria-hidden />
                    选择文件夹
                  </Button>
                </div>
                <details className="mt-2 text-caption text-muted-foreground">
                  <summary className="cursor-pointer">手动填写路径</summary>
                  <input
                    className="handoff-workspace-input mt-2 w-full"
                    value={workspace}
                    onChange={(event) => {
                      setWorkspace(event.target.value)
                      setWorkspacePickerError('')
                      setValidationHint('')
                    }}
                    placeholder="绝对路径，例如 D:\项目\资料"
                    aria-label="源工作区路径"
                    aria-describedby="handoff-workspace-help"
                    aria-invalid={Boolean(workspaceIssue)}
                    disabled={Boolean(busyStage)}
                  />
                </details>
                <p
                  id="handoff-workspace-help"
                  className={workspaceInvalid ? 'handoff-field-error' : 'handoff-field-help'}
                  role={workspaceInvalid ? 'alert' : undefined}
                >
                  {workspaceInvalid ? workspaceIssue : '源文件保持只读，Agent 的修改会在任务目录中留下备份。'}
                </p>
                {projectId && projectRoots.length > 0 && (
                  <p className="handoff-field-help">
                    可选目录限于项目工作区根：{projectRoots.map((root) => compactPath(root, 28)).join('、')}。
                  </p>
                )}
                {workspacePickerError && <p className="handoff-field-error" role="alert">{workspacePickerError}</p>}
              </div>
            )}

            {openPanel === 'permission' && (
              <div
                id="handoff-editor-permission"
                className="handoff-editor"
                role="region"
                aria-label="执行权限设置"
              >
                <div className="handoff-editor-head">
                  <div>
                    <span className="handoff-kicker">执行权限</span>
                    <p className="handoff-editor-title">决定 Agent 写入文件与执行命令前需要经过多少确认。</p>
                  </div>
                  <Button variant="ghost" size="icon-sm" aria-label="完成权限设置" onClick={closeEditor}>
                    <X aria-hidden />
                  </Button>
                </div>
                <div className="handoff-choice-grid handoff-choice-grid--permission">
                  {PERMISSION_OPTIONS.map((option) => {
                    const checked = permission === option.value
                    return (
                      <label
                        key={option.value}
                        className={checked ? 'handoff-choice is-selected' : 'handoff-choice'}
                      >
                        <input
                          ref={checked ? permissionFocusRef : undefined}
                          type="radio"
                          name="handoff-permission"
                          value={option.value}
                          checked={checked}
                          onChange={() => setPermission(option.value)}
                          disabled={Boolean(busyStage)}
                        />
                        <span>
                          <strong>{option.label}</strong>
                          <small>{option.detail}</small>
                        </span>
                      </label>
                    )
                  })}
                </div>
              </div>
            )}

            {openPanel === 'model' && (
              <div
                id="handoff-editor-model"
                className="handoff-editor"
                role="region"
                aria-label="模型与数据边界设置"
              >
                <div className="handoff-editor-head">
                  <div>
                    <span className="handoff-kicker">模型与数据边界</span>
                    <p className="handoff-editor-title">
                      {effectivePolicy === 'local_only'
                        ? '项目仅允许本机模型，策略固定为隐私优先。'
                        : '选择模型档位，并按当前任务核对实际路线与费用。'}
                    </p>
                  </div>
                  <Button variant="ghost" size="icon-sm" aria-label="完成模型设置" onClick={closeEditor}>
                    <X aria-hidden />
                  </Button>
                </div>
                <div className="handoff-choice-grid handoff-choice-grid--model">
                  {PROFILE_OPTIONS.map((option) => {
                    const checked = effectiveProfile === option.value
                    const disabled = effectivePolicy === 'local_only' && option.value !== 'private'
                    return (
                      <label
                        key={option.value}
                        className={[
                          'handoff-choice',
                          checked ? 'is-selected' : '',
                          disabled ? 'is-disabled' : '',
                        ].filter(Boolean).join(' ')}
                      >
                        <input
                          ref={checked ? modelFocusRef : undefined}
                          type="radio"
                          name="handoff-profile"
                          value={option.value}
                          checked={checked}
                          onChange={() => {
                            setSelectedProfile(option.value)
                            setValidationHint('')
                          }}
                          disabled={disabled || Boolean(busyStage)}
                        />
                        <span>
                          <strong>{option.label}</strong>
                          <small>{option.detail}</small>
                        </span>
                      </label>
                    )
                  })}
                </div>

                <div className="handoff-route-preview">
                  {routePending && (
                    <p className="handoff-route-pending">
                      <Loader2 className="size-3.5 animate-spin" aria-hidden />
                      正在按当前任务核对模型路线…
                    </p>
                  )}
                  {routeError && (
                    <div className="handoff-route-error" role="alert">
                      <p>预检失败：{routeError}</p>
                      <Button variant="outline" size="sm" onClick={retryRoute}>
                        <RefreshCw aria-hidden />
                        重新检查
                      </Button>
                    </div>
                  )}
                  {route && (
                    <>
                      <p className="handoff-route-headline">
                        <strong>{routeLocationLabel(route)}</strong>
                        <span>{route.provider_label} · {route.model}</span>
                      </p>
                      <p className="handoff-route-copy">
                        {route.reason}
                        {route.cost.note ? ` ${route.cost.note}` : ''}
                      </p>
                      <p className="handoff-route-meta">
                        {routeCostText(route)}
                        {route.fallback && ` · 已回退自 ${route.fallback.from_model}：${route.fallback.reason}`}
                      </p>
                    </>
                  )}
                </div>
                <p className="handoff-policy-note">
                  {effectivePolicy === 'local_only'
                    ? '数据边界 · 仅本机，任务内容不会发送到云端模型'
                    : '数据边界 · 项目允许云端模型，提交前需要完成本次授权'}
                </p>
              </div>
            )}

            <div className="handoff-facts" role="group" aria-label="交接条件">
              <button
                ref={(element) => { factRefs.current.workspace = element }}
                type="button"
                className="handoff-fact"
                aria-expanded={openPanel === 'workspace'}
                aria-controls="handoff-editor-workspace"
                aria-label={`工作区，${workspace || '尚未选择'}。点击调整`}
                title={workspace || undefined}
                onClick={() => toggleEditor('workspace')}
                disabled={Boolean(busyStage)}
              >
                <span className="handoff-fact-head">
                  <span className="handoff-fact-label"><Folder className="size-3.5" aria-hidden />工作区</span>
                  <ChevronDown className={openPanel === 'workspace' ? 'is-open' : ''} aria-hidden />
                </span>
                <span className={workspaceInvalid ? 'handoff-fact-value is-problem' : 'handoff-fact-value'}>
                  {workspaceFactValue}
                </span>
                <span className="handoff-fact-detail">
                  {workspaceIssue ? '点击选择允许的目录' : projectTitle ?? '未归入项目'}
                </span>
              </button>

              <button
                ref={(element) => { factRefs.current.permission = element }}
                type="button"
                className="handoff-fact"
                aria-expanded={openPanel === 'permission'}
                aria-controls="handoff-editor-permission"
                aria-label={`执行权限，${selectedPermission.label}，${selectedPermission.detail}。点击调整`}
                onClick={() => toggleEditor('permission')}
                disabled={Boolean(busyStage)}
              >
                <span className="handoff-fact-head">
                  <span className="handoff-fact-label"><ShieldCheck className="size-3.5" aria-hidden />权限</span>
                  <ChevronDown className={openPanel === 'permission' ? 'is-open' : ''} aria-hidden />
                </span>
                <span className="handoff-fact-value">{selectedPermission.label}</span>
                <span className="handoff-fact-detail">{selectedPermission.detail}</span>
              </button>

              <button
                ref={(element) => { factRefs.current.model = element }}
                type="button"
                className="handoff-fact"
                aria-expanded={openPanel === 'model'}
                aria-controls="handoff-editor-model"
                aria-label={`模型路线，${modelFactValue}，${modelFactDetail}，${modelFactMeta}。点击调整`}
                onClick={() => toggleEditor('model')}
                disabled={Boolean(busyStage)}
              >
                <span className="handoff-fact-head">
                  <span className="handoff-fact-label">
                    {route?.location === 'local' ? <HardDrive className="size-3.5" aria-hidden /> : <Cpu className="size-3.5" aria-hidden />}
                    模型 · {selectedProfileOption.label}
                  </span>
                  <ChevronDown className={openPanel === 'model' ? 'is-open' : ''} aria-hidden />
                </span>
                <span className={routeError ? 'handoff-fact-value is-problem' : 'handoff-fact-value'}>
                  {modelFactValue}
                </span>
                <span className="handoff-fact-detail">{modelFactDetail}</span>
                <span className="handoff-fact-meta">{modelFactMeta}</span>
              </button>
            </div>

            <div className="handoff-action">
              <div className="handoff-policy">
                {effectivePolicy === 'local_only' ? (
                  <div className="handoff-local-policy">
                    <HardDrive className="size-4" aria-hidden />
                    <div>
                      <strong>仅在本机处理</strong>
                      <span>任务内容不会发送到云端模型</span>
                    </div>
                  </div>
                ) : (
                  <label className="handoff-consent">
                    <input
                      ref={consentRef}
                      type="checkbox"
                      checked={cloudConsent}
                      onChange={(event) => handleConsentChange(event.target.checked)}
                      disabled={!routeFresh || Boolean(busyStage)}
                    />
                    <span>
                      <strong>允许本次任务按上述条件使用云端模型</strong>
                      <small>{consentCopy(route, effectiveProfile)}</small>
                    </span>
                  </label>
                )}
              </div>

              <div className="handoff-commit">
                {ready ? (
                  <span className="handoff-readiness is-ready">
                    <Check className="size-3.5" aria-hidden />
                    {blocker.text}
                  </span>
                ) : (
                  <button type="button" className="handoff-readiness" onClick={() => blocker.target && focusTarget(blocker.target)}>
                    {blocker.text}
                  </button>
                )}
                <div className="handoff-submit-wrap">
                  <Button
                    className="handoff-submit"
                    data-ready={ready ? 'true' : 'false'}
                    disabled={Boolean(busyStage)}
                    onClick={attemptSubmit}
                  >
                    {busyStage ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                    {busyStage === 'starting'
                      ? '正在生成计划'
                      : busyStage === 'creating'
                        ? '正在创建任务'
                      : '生成计划'}
                  </Button>
                  <span>先生成计划，确认后执行</span>
                </div>
              </div>
            </div>

            {formError && <p className="handoff-form-error" role="alert">{formError}</p>}
          </div>
        </div>
      </div>

      <p className="handoff-sr-only" aria-live="polite">{routeAnnouncementText}</p>
      <p className="handoff-sr-only" aria-live="polite">{validationHint}</p>
    </section>
  )
}
