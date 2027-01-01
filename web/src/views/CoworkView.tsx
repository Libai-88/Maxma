import '@/cowork-handoff.css'
import '@/plan-approval.css'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { AlertTriangle, Bell, BellOff, Loader2, Plus, RefreshCw } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { CoworkActivityDialog } from '@/components/cowork/CoworkActivityDialog'
import { CoworkApprovalCenter } from '@/components/cowork/CoworkApprovalCenter'
import { CoworkProjectsRail } from '@/components/cowork/CoworkProjectsRail'
import { NewProjectDialog } from '@/components/cowork/NewProjectDialog'
import { ProjectTasksPane } from '@/components/cowork/ProjectTasksPane'
import { ProjectSwitcher } from '@/components/cowork/ProjectSwitcher'
import { ProjectWorkspace } from '@/components/cowork/ProjectWorkspace'
import { TaskHandoff } from '@/components/cowork/TaskHandoff'
import { baseName, TaskListItem, parseRoots } from '@/components/cowork/taskUi'
import { TaskDetail } from '@/components/cowork/TaskDetailPane'
import { useCoworkStore, type CoworkHandoffResult } from '@/stores/cowork'
import { notifyEnabled, setNotifyEnabled } from '@/utils/coworkNotify'
import type { CoworkArtifact, CoworkProject, CoworkTask } from '@/types/cowork'

export default function CoworkView() {
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedTask = searchParams.get('task')
  const tasks = useCoworkStore((state) => state.tasks)
  const selectedId = useCoworkStore((state) => state.selectedId)
  const loading = useCoworkStore((state) => state.loading)
  const error = useCoworkStore((state) => state.error)
  const health = useCoworkStore((state) => state.health)
  const approvals = useCoworkStore((state) => state.approvals)
  const fetchTasks = useCoworkStore((state) => state.fetchTasks)
  const fetchHealth = useCoworkStore((state) => state.fetchHealth)
  const fetchApprovals = useCoworkStore((state) => state.fetchApprovals)
  const selectTask = useCoworkStore((state) => state.selectTask)
  const [projects, setProjects] = useState<CoworkProject[]>([])
  const [projectsLoading, setProjectsLoading] = useState(true)
  const [projectsError, setProjectsError] = useState('')
  const projectId = useCoworkStore((state) => state.projectId)
  const projectTab = useCoworkStore((state) => state.projectTab)
  const setProjectId = useCoworkStore((state) => state.setProjectId)
  const setProjectTab = useCoworkStore((state) => state.setProjectTab)
  const [notice, setNotice] = useState('')
  const [creatingTask, setCreatingTask] = useState(false)
  const [focusCreatedTaskId, setFocusCreatedTaskId] = useState<string | null>(null)
  const [recoveryNotice, setRecoveryNotice] = useState<{ taskId: string; message: string } | null>(null)
  const taskTrigger = useRef<HTMLElement | null>(null)
  const restoreTaskFocus = useRef(false)
  function openTaskForm() {
    taskTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    restoreTaskFocus.current = false
    setCreatingTask(true)
  }
  function closeTaskForm(): void {
    restoreTaskFocus.current = true
    setCreatingTask(false)
  }
  const onTitleFocused = useCallback(() => setFocusCreatedTaskId(null), [])
  function onHandoffCreated(task: CoworkTask, result: CoworkHandoffResult): void {
    taskTrigger.current = null
    restoreTaskFocus.current = false
    setFocusCreatedTaskId(task.id)
    setRecoveryNotice(result.started
      ? null
      : {
          taskId: task.id,
          message: `任务已创建，计划尚未开始${result.startError ? `：${result.startError}` : '。'}`,
        })
    setCreatingTask(false)
  }
  useEffect(() => {
    if (creatingTask || !restoreTaskFocus.current) return
    const trigger = taskTrigger.current
    restoreTaskFocus.current = false
    taskTrigger.current = null
    const frame = requestAnimationFrame(() => {
      const target = trigger?.isConnected
        ? trigger
        : document.querySelector<HTMLElement>('[data-cowork-new-task]')
      target?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [creatingTask])
  const [creatingProject, setCreatingProject] = useState(false)
  const [activityOpen, setActivityOpen] = useState(false)
  const [approvalOpen, setApprovalOpen] = useState(false)
  const [activityCount, setActivityCount] = useState(0)
  const [notifyOn, setNotifyOn] = useState(notifyEnabled())

  const refreshProjects = useCallback(async (): Promise<CoworkProject[]> => {
    setProjectsLoading(true)
    try {
      const { projects: list } = await api.listCoworkProjects()
      setProjects(list)
      setProjectsError('')
      return list
    } catch (err) {
      setProjectsError(err instanceof Error ? err.message : String(err))
      return []
    } finally {
      setProjectsLoading(false)
    }
  }, [])

  useEffect(() => {
    void fetchTasks()
    void fetchHealth()
    void fetchApprovals('pending')
    void refreshProjects()
    void api.coworkActivity(30).then((data) => setActivityCount(data.activity.length)).catch(() => { /* 活动数量失败不影响任务 */ })
  }, [fetchTasks, fetchHealth, fetchApprovals, refreshProjects])

  const project = projectId ? projects.find((item) => item.id === projectId) ?? null : null
  const visibleTasks = projectId ? tasks.filter((task) => task.project_id === projectId) : tasks

  useEffect(() => {
    if (!requestedTask) return
    let active = true
    void (async () => {
      if (!useCoworkStore.getState().tasks.some((task) => task.id === requestedTask)) await fetchTasks()
      if (!active) return
      const target = useCoworkStore.getState().tasks.find((task) => task.id === requestedTask)
      if (target) {
        setProjectId(target.project_id ?? null)
        setCreatingTask(false)
        if (useCoworkStore.getState().selectedId !== target.id) void selectTask(target.id)
      } else {
        setNotice('找不到通知对应的任务。')
      }
      setSearchParams((current) => {
        const next = new URLSearchParams(current)
        if (next.get('task') === requestedTask) next.delete('task')
        return next
      }, { replace: true })
    })()
    return () => { active = false }
  }, [requestedTask, fetchTasks, selectTask, setProjectId, setSearchParams])

  // 切换项目后，旧选择不属于当前项目；只在新项目确有任务时自动选第一个。
  useEffect(() => {
    if (requestedTask || visibleTasks.length === 0) return
    if (!selectedId || !visibleTasks.some((task) => task.id === selectedId)) {
      void selectTask(visibleTasks[0]?.id ?? null)
    }
  }, [requestedTask, visibleTasks, selectedId, selectTask])

  // 选中的项目被删除或列表尚未加载时，回到全部任务；避免空白项目页。
  useEffect(() => {
    if (!projectId || projectsLoading || projectsError) return
    if (!projects.some((item) => item.id === projectId)) {
      setProjectId(null)
    }
  }, [projectId, projects, projectsError, projectsLoading, setProjectId])

  function toggleNotify(): void {
    const next = !notifyOn
    setNotifyEnabled(next)
    setNotifyOn(next)
  }

  function selectProject(id: string): void {
    setProjectId(id)
    setNotice('')
    void selectTask(null)
    void api.getCoworkProject(id).then((detail) => {
      setProjects((list) => list.map((item) => (item.id === detail.project.id ? detail.project : item)))
    }).catch(() => { /* 详情失败保留列表数据 */ })
  }

  async function onProjectCreated(id: string): Promise<void> {
    const list = await refreshProjects()
    if (!list.some((item) => item.id === id)) {
      try {
        const detail = await api.getCoworkProject(id)
        setProjects((current) => [detail.project, ...current.filter((item) => item.id !== id)])
      } catch {
        // 新项目已在后端创建；列表刷新失败时下次刷新会补上。
      }
    }
    setProjectId(id)
    setNotice('项目已创建。先添加资产或建任务。')
  }

  async function download(artifact: CoworkArtifact): Promise<void> {
    const id = useCoworkStore.getState().selectedId
    if (!id) return
    try {
      const url = await api.prepareCoworkArtifact(id, artifact.id)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.rel = 'noopener'
      anchor.download = baseName(artifact.path)
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
    } catch (err) {
      useCoworkStore.setState({ error: err instanceof Error ? err.message : String(err) })
    }
  }

  const detailPane = (
    <TaskDetail key={selectedId}
      onDownload={(artifact) => void download(artifact)}
      onOpenApprovals={() => { setApprovalOpen(true); void fetchApprovals('pending') }}
      recoveryNotice={recoveryNotice?.taskId === selectedId ? recoveryNotice.message : ''}
      autoFocusTitle={focusCreatedTaskId !== null && focusCreatedTaskId === selectedId}
      onTitleFocused={onTitleFocused}
    />
  )
  const empty = !project && !loading && !tasks.length
  const projectRoots = project ? parseRoots(project.workspace_roots_json) : []
  const handoff = (mode: 'empty' | 'create') => (
    <TaskHandoff
      key={`${mode}-${projectId ?? 'all'}`}
      mode={mode}
      projectId={projectId ?? undefined}
      projectTitle={project?.title}
      projectRoots={projectRoots}
      projectDataPolicy={project?.data_policy}
      onCancel={mode === 'create' ? closeTaskForm : undefined}
      onCreated={onHandoffCreated}
    />
  )
  const projectSwitcher = (
    <ProjectSwitcher
      projects={projects}
      tasks={tasks}
      projectId={projectId}
      onSelectProject={selectProject}
      onSelectAll={() => { setProjectId(null); setNotice(''); void selectTask(null) }}
      onCreateProject={() => setCreatingProject(true)}
      onOpenActivity={() => setActivityOpen(true)}
      activityCount={activityCount}
      onOpenApprovals={() => setApprovalOpen(true)}
      approvalCount={approvals.length}
    />
  )

  return (
    <div className="flex h-full min-h-0 flex-col">
      {projectsError && (
        <div className="mx-4 mt-3 flex items-start gap-2 border-l-2 border-destructive bg-destructive/[0.06] px-3 py-2.5 font-mono text-micro text-destructive">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">项目列表读取失败：{projectsError}</span>
        </div>
      )}
      {creatingTask ? (
        <div className="cowork-handoff-host">{handoff('create')}</div>
      ) : (
      <div className={empty ? 'flex min-h-0 flex-1 flex-col' : 'grid min-h-0 flex-1 grid-cols-1 xl:grid-cols-[220px_minmax(0,1fr)]'}>
        {empty ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <header className="flex items-center gap-2 border-b border-[var(--nd-rule)] px-4 py-2">
              {projectSwitcher}
              <Button className="ml-auto" variant="ghost" size="icon-sm" aria-label={notifyOn ? '关闭任务通知' : '开启任务通知'} onClick={toggleNotify}>
                {notifyOn ? <Bell /> : <BellOff />}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => { void fetchTasks(); void fetchHealth() }}><RefreshCw />刷新</Button>
            </header>
            {error
              ? <p role="alert" className="m-auto p-5 text-destructive">{error}</p>
              : <div className="cowork-handoff-host">{handoff('empty')}</div>}
          </div>
        ) : <>

        <CoworkProjectsRail
          projects={projects}
          tasks={tasks}
          projectId={projectId}
          onSelectProject={selectProject}
          onSelectAll={() => { setProjectId(null); setNotice('') }}
          onCreateProject={() => setCreatingProject(true)}
          onOpenActivity={() => setActivityOpen(true)}
          activityCount={activityCount}
          onOpenApprovals={() => setApprovalOpen(true)}
          approvalCount={approvals.length}
          loading={projectsLoading}
        />

        {project ? (
          <ProjectWorkspace
            project={project}
            tasks={visibleTasks}
            tab={projectTab}
            onTabChange={setProjectTab}
            onProjectUpdated={(updated) => setProjects((list) => list.map((item) => (item.id === updated.id ? updated : item)))}
            onNewTask={openTaskForm}
            notifyOn={notifyOn}
            onToggleNotify={toggleNotify}
            notice={notice}
            onNoticeClose={() => setNotice('')}
            navigation={projectSwitcher}
          >
            {visibleTasks.length === 0 && !loading ? (
              <div className="cowork-handoff-host">{handoff('empty')}</div>
            ) : (
              <ProjectTasksPane
                tasks={visibleTasks}
                selectedId={selectedId}
                loading={loading}
                onSelect={(id) => void selectTask(id)}
                onNewTask={openTaskForm}
              >
                {detailPane}
              </ProjectTasksPane>
            )}
          </ProjectWorkspace>
        ) : (
          <div className="flex min-h-0 flex-col">
            <header className="flex shrink-0 flex-wrap items-end justify-between gap-4 border-b border-[var(--nd-rule-strong)] px-5 pb-3 pt-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="nd-eyebrow hidden xl:inline">全部工作区</span>
                  <span className="hidden h-px w-8 bg-[var(--nd-rule-strong)] xl:block" aria-hidden />
                  <span className="xl:hidden">{projectSwitcher}</span>
                  {health && <span className="font-mono text-micro text-muted-foreground">{health.active_sessions} 个运行中会话</span>}
                  <span className="font-mono text-micro text-muted-foreground">{projects.length} 个项目</span>
                </div>
                <h1 className="nd-title-sm mt-1.5 text-foreground">全部任务</h1>
                <p className="mt-1 max-w-[68ch] text-meta leading-relaxed text-muted-foreground">
                  先计划、再执行；过程可审阅、可暂停、可恢复。项目内的任务共享指令、资产与定时。
                </p>
              </div>
              <div className="flex items-center gap-1">
                <Button variant="ghost" size="icon-sm" aria-label={notifyOn ? '关闭任务通知' : '开启任务通知'} onClick={toggleNotify}>
                  {notifyOn ? <Bell className="size-4" aria-hidden /> : <BellOff className="size-4 text-muted-foreground" aria-hidden />}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => { void fetchTasks(); void fetchHealth() }} disabled={loading}>
                  {loading ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <RefreshCw className="size-3.5" aria-hidden />}
                  刷新
                </Button>
                <Button size="sm" data-cowork-new-task onClick={openTaskForm}>
                  <Plus className="size-3.5" aria-hidden />
                  新建任务
                </Button>
              </div>
            </header>

            <div className="grid min-h-0 flex-1 grid-cols-1 max-md:grid-rows-[minmax(6rem,28%)_minmax(0,1fr)] md:grid-cols-[220px_minmax(0,1fr)] xl:grid-cols-[300px_minmax(0,1fr)]">
              <aside className="flex min-h-0 flex-col border-b border-[var(--nd-rule)] md:border-b-0 md:border-r">
                <div className="flex shrink-0 items-center justify-between px-4 pb-2 pt-3">
                  <span className="nd-eyebrow">任务队列</span>
                  <span className="nd-count">{String(tasks.length).padStart(2, '0')}</span>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
                  {loading && tasks.length === 0 ? (
                    <div className="flex items-center gap-2 px-4 py-6 font-mono text-micro text-muted-foreground">
                      <Loader2 className="size-3.5 animate-spin" aria-hidden />
                      正在读取任务
                    </div>
                  ) : tasks.length === 0 ? (
                    <p className="px-4 py-6 text-caption leading-relaxed text-muted-foreground">想交给 Maxma 什么活儿？先建个任务吧。</p>
                  ) : (
                    <div>
                      {tasks.map((task) => (
                        <TaskListItem key={task.id} task={task} active={task.id === selectedId} onSelect={() => void selectTask(task.id)} />
                      ))}
                    </div>
                  )}
                </div>
              </aside>

              <main className="min-h-0 overflow-y-auto scrollbar-thin">
                {error && (
                  <div className="mx-5 mt-4 flex items-start gap-2 border-l-2 border-destructive bg-destructive/[0.06] px-3 py-2.5 font-mono text-micro text-destructive">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <span className="min-w-0 break-words">{error}</span>
                  </div>
                )}
                {detailPane}
              </main>
            </div>
          </div>
        )}
        </>}
      </div>
      )}

      <CoworkApprovalCenter
        open={approvalOpen}
        onOpenChange={setApprovalOpen}
        onOpenTask={(taskId) => {
          setProjectId(null)
          setProjectTab('tasks')
          void selectTask(taskId)
        }}
      />
      <NewProjectDialog open={creatingProject} onOpenChange={setCreatingProject} onCreated={(id) => void onProjectCreated(id)} />
      <CoworkActivityDialog open={activityOpen} onOpenChange={(open) => {
        setActivityOpen(open)
        if (open) void api.coworkActivity(30).then((data) => setActivityCount(data.activity.length)).catch(() => {})
      }} />
    </div>
  )
}
