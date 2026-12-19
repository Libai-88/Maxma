import type {
  LlmUsageCall,
  MetricsHistoryResponse,
  MetricsSnapshot,
} from '@/types'

export type DiagnosisState = 'observed' | 'idle' | 'issue' | 'unknown'

export interface DiagnosisLamp {
  id: 'service' | 'model' | 'tools'
  label: string
  state: DiagnosisState
  value: string
  detail: string
}

export interface DiagnosisFinding {
  id: string
  tone: 'issue' | 'notice'
  title: string
  detail: string
  targetId: 'metrics-overview' | 'metric-http' | 'metric-history'
}

export interface MetricDiagnosis {
  summary: string
  lamps: DiagnosisLamp[]
  findings: DiagnosisFinding[]
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms)) return '—'
  if (ms >= 1000) return `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)} 秒`
  return `${Math.round(ms)}ms`
}

export function buildMetricDiagnosis(
  snapshot: MetricsSnapshot,
  history: MetricsHistoryResponse | null,
  recentCalls: readonly LlmUsageCall[],
): MetricDiagnosis {
  const runtimeErrors = Object.values(snapshot.errors).reduce((sum, count) => sum + count, 0)
  const fiveXx = Object.entries(snapshot.http.status_codes)
    .filter(([code]) => code.startsWith('5'))
    .reduce((sum, [, count]) => sum + count, 0)
  const serviceIssue = runtimeErrors > 0 || fiveXx > 0
  const toolIssue = snapshot.tools.total_errors > 0
  const modelCalls = snapshot.llm.total_calls
  const toolCalls = snapshot.tools.total_calls
  const http = snapshot.http

  const serviceState: DiagnosisState = serviceIssue
    ? 'issue'
    : http.total_requests > 0
      ? 'observed'
      : 'idle'
  const modelState: DiagnosisState = modelCalls > 0 ? 'observed' : 'idle'
  const toolState: DiagnosisState = toolIssue
    ? 'issue'
    : toolCalls > 0
      ? 'observed'
      : 'idle'

  const lamps: DiagnosisLamp[] = [
    {
      id: 'service',
      label: '后端服务',
      state: serviceState,
      value: serviceIssue ? '需要处理' : http.total_requests > 0 ? '已观察' : '未观察',
      detail: serviceIssue
        ? `${runtimeErrors} 个应用错误，${fiveXx} 个 5xx`
        : `${http.total_requests} 次请求，${http.latency_ms.count} 个延迟样本`,
    },
    {
      id: 'model',
      label: '模型调用',
      state: modelState,
      value: modelCalls > 0 ? `${modelCalls} 次` : '未观察',
      detail: modelCalls > 0
        ? `输入 ${snapshot.llm.total_tokens_in.toLocaleString()}，输出 ${snapshot.llm.total_tokens_out.toLocaleString()} tokens`
        : '尚未出现模型请求样本',
    },
    {
      id: 'tools',
      label: '工具调用',
      state: toolState,
      value: toolCalls > 0 ? `${toolCalls} 次` : '未观察',
      detail: toolCalls > 0
        ? `${Object.keys(snapshot.tools.by_tool).length} 种工具，${snapshot.tools.total_errors} 次错误`
        : '尚未出现工具调用样本',
    },
  ]

  let summary = `后端已记录 ${http.total_requests} 次界面请求，平均 ${formatDuration(http.latency_ms.avg_ms)}，峰值 ${formatDuration(http.latency_ms.max_ms)}。`
  if (serviceIssue) {
    summary = `后端服务需要处理，当前窗口累计 ${runtimeErrors} 个应用错误与 ${fiveXx} 个 5xx 响应。`
  } else if (modelCalls === 0 && toolCalls === 0) {
    summary += '模型与工具尚无活动样本，目前能确认的是界面请求与服务响应。'
  } else {
    const activity: string[] = []
    if (modelCalls > 0) activity.push(`${modelCalls} 次模型请求`)
    if (toolCalls > 0) activity.push(`${toolCalls} 次工具调用`)
    summary += `已观察 ${activity.join('、')}。`
  }

  const findings: DiagnosisFinding[] = []

  if (serviceIssue) {
    findings.push({
      id: 'service-errors',
      tone: 'issue',
      title: '先处理服务错误',
      detail: `${runtimeErrors} 个应用错误，${fiveXx} 个 5xx 响应。状态码与错误分类已列在 HTTP 证据区。`,
      targetId: 'metric-http',
    })
  }

  const slowestPath = Object.entries(http.top_paths)
    .map(([path, value]) => ({ path, maxMs: value.max_ms }))
    .sort((a, b) => b.maxMs - a.maxMs)[0]
  if (slowestPath && slowestPath.maxMs >= 1000) {
    findings.push({
      id: 'slow-path',
      tone: 'notice',
      title: `长尾出现在 ${slowestPath.path}`,
      detail: `该路径峰值 ${formatDuration(slowestPath.maxMs)}。展开 HTTP 证据可核对状态码与请求分布。`,
      targetId: 'metric-http',
    })
  }

  if (modelCalls === 0 && toolCalls === 0) {
    const failedCalls = recentCalls.filter((call) => call.usage_status === 'missing').length
    findings.push({
      id: 'idle-model-tools',
      tone: 'notice',
      title: '模型与工具尚未形成活动样本',
      detail: failedCalls > 0
        ? `近 30 天有 ${failedCalls} 次请求缺少用量，仍需一次完整对话来确认执行链。`
        : '完成一轮含模型回复或工具调用的对话后，这里才能判断对应链路。',
      targetId: 'metrics-overview',
    })
  }

  const samples = history?.snapshots.length ?? 0
  if (samples < 2) {
    findings.push({
      id: 'history-pending',
      tone: 'notice',
      title: '历史趋势还差一个采样点',
      detail: `当前 ${samples}/2 个采样点。达到两个后再读取走势，避免用单点判断变化。`,
      targetId: 'metric-history',
    })
  }

  return { summary, lamps, findings: findings.slice(0, 3) }
}
