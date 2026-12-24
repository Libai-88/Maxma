/**
 * 工作台通用工作流状态：brief → research → plan → build → review。
 *
 * 状态随文档持久化（不是常驻提示词），工具返回当前阶段与阻塞项；
 * 关键闸门（大纲批准、导出前复查）由桥接层强制，避免模型跳过步骤。
 */

export type RunbookStage = "brief" | "research" | "plan" | "build" | "review" | "done"
export type RunbookMode = "guided" | "fast"

/** 跳过某个阶段的记录。只有 `approvedBy === "user"` 的跳过才生效。 */
export interface RunbookSkip {
  stage: RunbookStage
  reason: string
  approvedBy: "user" | "model"
  at: number
}

export interface RunbookBrief {
  audience: string
  goal: string
  constraints: string[]
  style: string
  pageCount: number | null
  assumptions: string[]
}

export interface RunbookFinding {
  kind: "fact" | "case" | "visual" | "lesson" | "other"
  question: string
  finding: string
  source: string
  /** 研究记录身份，用于在演示、画布和任务中心追溯同一次研究。 */
  researchId?: string
  runId?: string
  /** 研究结论所依据的会话材料；用于后续制作直接复用 materialId。 */
  materialIds: string[]
}

export function runbookFindingKey(item: Pick<RunbookFinding, 'researchId' | 'source' | 'finding' | 'materialIds'>): string {
  const ids = [...new Set(item.materialIds)].sort()
  return JSON.stringify(item.researchId && ids.length
    ? [item.researchId, ids]
    : [item.researchId ?? '', item.source, ids, item.finding])
}

export interface RunbookPlanItem {
  title: string
  point: string
  layout: string
  detail: string
}

export interface RunbookState {
  version: 1
  mode: RunbookMode
  brief: RunbookBrief
  research: RunbookFinding[]
  plan: RunbookPlanItem[]
  planApproved: boolean
  reviewedRevision: number | null
  skipped: RunbookSkip[]
  lessons: string[]
  updatedAt: number
}

export interface RunbookBlocker {
  code: string
  stage: RunbookStage
  message: string
}

const STAGES: RunbookStage[] = ["brief", "research", "plan", "build", "review"]

function clip(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : ""
}

function stringList(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, maxItems)
    .map((item) => item.slice(0, maxLength))
}

/**
 * 解析跳过记录。
 *
 * 旧数据是字符串数组且没有审批人——按已确认处理，否则历史文档会突然变得不可导出。
 * 新数据必须是对象，`approvedBy` 只有显式 `"user"` 才生效，其余一律算模型自证。
 */
function parseSkips(raw: unknown): RunbookSkip[] {
  if (!Array.isArray(raw)) return []
  const byStage = new Map<RunbookStage, RunbookSkip>()
  for (const item of raw) {
    if (typeof item === "string") {
      if (!(STAGES as string[]).includes(item)) continue
      const stage = item as RunbookStage
      byStage.set(stage, { stage, reason: "", approvedBy: "user", at: 0 })
      continue
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) continue
    const entry = item as Record<string, unknown>
    const stageRaw = clip(entry.stage, 16)
    if (!(STAGES as string[]).includes(stageRaw)) continue
    byStage.set(stageRaw as RunbookStage, {
      stage: stageRaw as RunbookStage,
      reason: clip(entry.reason, 300),
      approvedBy: entry.approvedBy === "user" ? "user" : "model",
      at: typeof entry.at === "number" && Number.isFinite(entry.at) ? Math.floor(entry.at) : Date.now(),
    })
  }
  return [...byStage.values()]
}

/** 该阶段是否已被用户确认跳过（模型自证的跳过不算）。 */
export function isStageSkipped(state: RunbookState | undefined, stage: RunbookStage): boolean {
  return Boolean(state?.skipped?.some((item) => item.stage === stage && item.approvedBy === "user"))
}

export function createRunbookState(mode: RunbookMode = "guided"): RunbookState {
  return {
    version: 1,
    mode,
    brief: { audience: "", goal: "", constraints: [], style: "", pageCount: null, assumptions: [] },
    research: [],
    plan: [],
    planApproved: false,
    reviewedRevision: null,
    skipped: [],
    lessons: [],
    updatedAt: Date.now(),
  }
}

export function normalizeRunbookState(raw: unknown): RunbookState | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  if (record.version !== 1) return undefined
  const briefRaw = record.brief && typeof record.brief === "object" && !Array.isArray(record.brief)
    ? record.brief as Record<string, unknown>
    : {}
  const research = [...new Map((Array.isArray(record.research) ? record.research : []).slice(0, 30).flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return []
    const entry = item as Record<string, unknown>
    const finding = clip(entry.finding, 800)
    if (!finding) return []
    const kindRaw = clip(entry.kind, 16)
    const kind = (["fact", "case", "visual", "lesson", "other"].includes(kindRaw) ? kindRaw : "other") as RunbookFinding["kind"]
    const materialIds = stringList(entry.materialIds, 12, 80)
    const researchId = clip(entry.researchId, 160)
    const runId = clip(entry.runId, 160)
    const source = clip(entry.source, 500)
    const key = runbookFindingKey({ researchId, source, materialIds, finding })
    return [[key, { kind, question: clip(entry.question, 300), finding, source, ...(researchId ? { researchId } : {}), ...(runId ? { runId } : {}), materialIds }] as const]
  })).values()]
  const plan = (Array.isArray(record.plan) ? record.plan : []).slice(0, 40).flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return []
    const entry = item as Record<string, unknown>
    const title = clip(entry.title, 160)
    if (!title) return []
    return [{
      title,
      point: clip(entry.point, 300),
      layout: clip(entry.layout, 40),
      detail: clip(entry.detail, 500),
    }]
  })
  const skipped = parseSkips(record.skipped)
  const pageCountRaw = briefRaw.pageCount
  const pageCount = typeof pageCountRaw === "number" && Number.isFinite(pageCountRaw)
    ? Math.min(80, Math.max(1, Math.round(pageCountRaw)))
    : null
  return {
    version: 1,
    mode: record.mode === "fast" ? "fast" : "guided",
    brief: {
      audience: clip(briefRaw.audience, 200),
      goal: clip(briefRaw.goal, 400),
      constraints: stringList(briefRaw.constraints, 10, 200),
      style: clip(briefRaw.style, 200),
      pageCount,
      assumptions: stringList(briefRaw.assumptions, 10, 200),
    },
    research,
    plan,
    planApproved: record.planApproved === true,
    reviewedRevision: typeof record.reviewedRevision === "number" && Number.isFinite(record.reviewedRevision)
      ? Math.floor(record.reviewedRevision)
      : null,
    skipped,
    lessons: stringList(record.lessons, 20, 300),
    updatedAt: typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt) ? record.updatedAt : Date.now(),
  }
}

export function hasBrief(state: RunbookState): boolean {
  return Boolean(state.brief.goal || state.brief.audience)
}

/** 当前所处阶段（按状态推导，不信任模型自报）。 */
export function runbookStageOf(state: RunbookState, revision: number): RunbookStage {
  if (state.mode === "fast") return "done"
  if (!hasBrief(state) && !isStageSkipped(state, "brief")) return "brief"
  if (state.research.length === 0 && !isStageSkipped(state, "research")) return "research"
  if ((state.plan.length === 0 || !state.planApproved) && !isStageSkipped(state, "plan")) return "plan"
  if (state.reviewedRevision === revision && !isStageSkipped(state, "review")) return "done"
  return state.reviewedRevision === null ? "build" : "review"
}

/**
 * 研究阶段的阻塞项：进大纲之前必须有研究记录，或用户确认跳过研究。
 *
 * 只拦「写大纲」这一步，不拦所有内容操作——否则还没研究就没法开始任何动作，会死锁。
 */
export function researchBlockers(state: RunbookState | undefined): RunbookBlocker[] {
  if (!state || state.mode === "fast") return []
  if (state.research.length > 0 || isStageSkipped(state, "research")) return []
  return [{
    code: "RESEARCH_MISSING",
    stage: "research",
    message:
      "还没有记录研究：先用 material_research 查当前会话材料，资料不足时联网入库；或用 web_search / web_fetch 查资料与同类案例，再用 add_research 记下结论与来源" +
      "（source 必须是本会话抓取过的 URL、工作区内的文件路径，或写明“用户提供”；有材料时同时保留 materialIds）。" +
      "确实不做外部研究时用 skip_stage stages=[\"research\"]——那会弹出确认卡请用户决定。",
  }]
}

/** 开始制作（add_slide 等）前的阻塞项；空数组表示可进入制作。 */
export function buildBlockers(state: RunbookState | undefined): RunbookBlocker[] {
  if (!state || state.mode === "fast") return []
  const blockers: RunbookBlocker[] = []
  if (!state.planApproved && !isStageSkipped(state, "plan")) {
    blockers.push({
      code: "PLAN_NOT_APPROVED",
      stage: "plan",
      message: state.plan.length === 0
        ? "还没有逐页大纲：先 deck_apply set_outline，再 approve_outline 让用户确认"
        : "大纲尚未获得用户确认：deck_apply approve_outline（会弹出确认卡）",
    })
  }
  return blockers
}

/** 导出前的阻塞项（视觉复查必须在最后一次修改之后）。`extra` 供验收判据（来源可追溯）并入。 */
export function exportBlockers(
  state: RunbookState | undefined,
  revision: number,
  extra: RunbookBlocker[] = [],
): RunbookBlocker[] {
  if (!state || state.mode === "fast") return []
  const blockers: RunbookBlocker[] = []
  if ((state.plan.length === 0 || !state.planApproved) && !isStageSkipped(state, "plan")) {
    blockers.push({ code: "PLAN_NOT_APPROVED", stage: "plan", message: "大纲尚未确认，先完成大纲并与用户对齐" })
  }
  if (state.reviewedRevision === null || state.reviewedRevision !== revision) {
    if (!isStageSkipped(state, "review")) {
      blockers.push({
        code: "REVIEW_STALE",
        stage: "review",
        message: state.reviewedRevision === null
          ? "导出前需要先做视觉审阅：deck_read visual=true 查看渲染图"
          : "最后一次修改后还没重新看渲染图：再次 deck_read visual=true 后再导出",
      })
    }
  }
  for (const blocker of extra) {
    if (!blockers.some((item) => item.code === blocker.code && item.message === blocker.message)) {
      blockers.push(blocker)
    }
  }
  return blockers
}

export interface RunbookSummary {
  stage: RunbookStage
  mode: RunbookMode
  brief: RunbookBrief
  researchCount: number
  /** 当前研究记录引用的会话材料 ID，供后续制作直接复用。 */
  researchMaterialIds: string[]
  /** 面向工作台的紧凑研究记录，避免前端为查看来源再读取整份文档。 */
  researchRecords: RunbookFinding[]
  researchIds: string[]
  runIds: string[]
  planCount: number
  plan: RunbookPlanItem[]
  planApproved: boolean
  reviewedRevision: number | null
  skipped: RunbookSkip[]
  lessons: string[]
  blockers: RunbookBlocker[]
}

export function runbookSummary(state: RunbookState | undefined, revision: number): RunbookSummary | null {
  if (!state) return null
  const build = buildBlockers(state)
  const research = researchBlockers(state)
  const exp = exportBlockers(state, revision)
  const merged = [...build]
  for (const blocker of [...research, ...exp]) {
    if (!merged.some((item) => item.code === blocker.code)) merged.push(blocker)
  }
  return {
    stage: runbookStageOf(state, revision),
    mode: state.mode,
    brief: state.brief,
    researchCount: state.research.length,
    researchMaterialIds: [...new Set(state.research.flatMap((item) => item.materialIds))].slice(0, 50),
    researchRecords: state.research.slice(-10).map((item) => ({
      ...item,
      question: clip(item.question, 180),
      finding: clip(item.finding, 360),
      source: clip(item.source, 240),
    })),
    researchIds: [...new Set(state.research.flatMap((item) => item.researchId ? [item.researchId] : []))].slice(0, 30),
    runIds: [...new Set(state.research.flatMap((item) => item.runId ? [item.runId] : []))].slice(0, 30),
    planCount: state.plan.length,
    plan: state.plan,
    planApproved: state.planApproved,
    reviewedRevision: state.reviewedRevision,
    skipped: state.skipped,
    lessons: state.lessons,
    blockers: merged,
  }
}

/** 把工作流操作合并进状态；纯函数，桥接层调用后写回文档。 */
export function applyRunbookOperation(state: RunbookState | undefined, operation: Record<string, unknown>): RunbookState {
  const current = state ?? createRunbookState()
  const op = typeof operation.op === "string" ? operation.op : ""
  const now = Date.now()
  if (op === "set_brief") {
    const brief = operation.brief && typeof operation.brief === "object" && !Array.isArray(operation.brief)
      ? operation.brief as Record<string, unknown>
      : operation
    return {
      ...current,
      brief: {
        audience: clip(brief.audience, 200) || current.brief.audience,
        goal: clip(brief.goal, 400) || current.brief.goal,
        constraints: Array.isArray(brief.constraints) ? stringList(brief.constraints, 10, 200) : current.brief.constraints,
        style: clip(brief.style, 200) || current.brief.style,
        pageCount: typeof brief.pageCount === "number" && Number.isFinite(brief.pageCount)
          ? Math.min(80, Math.max(1, Math.round(brief.pageCount)))
          : current.brief.pageCount,
        assumptions: Array.isArray(brief.assumptions) ? stringList(brief.assumptions, 10, 200) : current.brief.assumptions,
      },
      updatedAt: now,
    }
  }
  if (op === "add_research") {
    const incoming = Array.isArray(operation.findings) ? operation.findings : [operation]
    const findings = incoming.slice(0, 10).flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return []
      const entry = item as Record<string, unknown>
      const finding = clip(entry.finding, 800)
      if (!finding) return []
      const kindRaw = clip(entry.kind, 16)
      return [{
        kind: (["fact", "case", "visual", "lesson", "other"].includes(kindRaw) ? kindRaw : "other") as RunbookFinding["kind"],
        question: clip(entry.question, 300),
        finding,
        source: clip(entry.source, 500),
        ...(clip(entry.researchId, 160) ? { researchId: clip(entry.researchId, 160) } : {}),
        ...(clip(entry.runId, 160) ? { runId: clip(entry.runId, 160) } : {}),
        materialIds: stringList(entry.materialIds, 12, 80),
      }]
    })
    const merged = new Map(current.research.map((item) => [runbookFindingKey(item), item]))
    let changed = false
    for (const item of findings) {
      const key = runbookFindingKey(item)
      if (JSON.stringify(merged.get(key)) === JSON.stringify(item)) continue
      merged.set(key, item)
      changed = true
    }
    return changed ? { ...current, research: [...merged.values()].slice(-30), updatedAt: now } : current
  }
  if (op === "set_outline") {
    const items = Array.isArray(operation.items) ? operation.items : []
    const plan = items.slice(0, 40).flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return []
      const entry = item as Record<string, unknown>
      const title = clip(entry.title, 160)
      if (!title) return []
      return [{
        title,
        point: clip(entry.point, 300),
        layout: clip(entry.layout, 40),
        detail: clip(entry.detail, 500),
      }]
    })
    return { ...current, plan, planApproved: false, updatedAt: now }
  }
  if (op === "approve_outline") {
    return { ...current, planApproved: current.plan.length > 0, updatedAt: now }
  }
  if (op === "skip_stage") {
    const stages = (Array.isArray(operation.stages) ? operation.stages : [])
      .filter((item): item is RunbookStage => typeof item === "string" && (STAGES as string[]).includes(item))
    if (stages.length === 0) return current
    // 只有工具层在拿到用户确认后才会把 approvedBy 置成 "user"；模型自己写的一律算自证。
    const approvedBy: RunbookSkip["approvedBy"] = operation.approvedBy === "user" ? "user" : "model"
    const reason = clip(operation.reason, 300)
    const kept = current.skipped.filter((item) => !stages.includes(item.stage))
    const added: RunbookSkip[] = stages.map((stage) => ({ stage, reason, approvedBy, at: now }))
    return { ...current, skipped: [...kept, ...added], updatedAt: now }
  }
  if (op === "set_mode") {
    return { ...current, mode: operation.mode === "fast" ? "fast" : "guided", updatedAt: now }
  }
  if (op === "add_lesson") {
    const lesson = clip(operation.lesson, 300)
    if (!lesson) return current
    return { ...current, lessons: [...current.lessons, lesson].slice(-20), updatedAt: now }
  }
  return current
}

export const RUNBOOK_OPERATIONS = new Set([
  "set_brief",
  "add_research",
  "set_outline",
  "approve_outline",
  "skip_stage",
  "set_mode",
  "add_lesson",
])

export function markRunbookReviewed(state: RunbookState | undefined, revision: number): RunbookState {
  const current = state ?? createRunbookState()
  return { ...current, reviewedRevision: revision, updatedAt: Date.now() }
}
