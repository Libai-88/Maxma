import { History } from 'lucide-react'
import type { CoworkEvent } from '@/types/cowork'
import { baseName, parseCoworkJson } from './taskUi'

function describeEvent(event: CoworkEvent): string {
  const payload = event.payload ?? parseCoworkJson(event.payload_json)
  switch (event.type) {
    case 'cowork.task.created': return '任务已创建'
    case 'cowork.task.inputs.updated': return '任务输入已更新'
    case 'cowork.schedule.created': return '定时任务已创建'
    case 'cowork.schedule.triggered': return '定时任务已触发'
    case 'cowork.schedule.skipped': return `定时任务已跳过：${payload.reason ?? ''}`.trim()
    case 'cowork.schedule.failed': return `定时任务失败：${payload.error ?? ''}`.trim()
    case 'cowork.run.started': return `开始第 ${payload.attempt ?? '?'} 次运行`
    case 'cowork.plan.requested': return '已请求计划，等待模型提交'
    case 'cowork.plan.proposed': return '计划已提交，等待批准'
    case 'cowork.plan.approved': return '计划已批准'
    case 'cowork.plan.rejected': return '计划被拒绝'
    case 'cowork.plan.completed': return '计划阶段完成'
    case 'cowork.approval.requested': return `请求${payload.kind === 'plan' ? '计划' : '操作'}审批`
    case 'cowork.approval.resolved': return `审批已处理：${payload.status ?? ''}`
    case 'cowork.steps.updated': return `步骤更新${payload.count ? `（${payload.count} 项）` : ''}`
    case 'cowork.tool.started': return `调用工具 ${payload.tool_name ?? ''}`.trim()
    case 'cowork.tool.completed': return `工具完成 ${payload.tool_name ?? ''}`.trim()
    case 'cowork.tool.failed': return `工具失败 ${payload.tool_name ?? ''}`.trim()
    case 'cowork.tool.decided': return `工具审批：${payload.decision ?? payload.status ?? ''}`
    case 'cowork.artifact.created': return `生成产物 ${payload.path ? baseName(String(payload.path)) : ''}`.trim()
    case 'cowork.deck.submitted': return '演示已送交验收'
    case 'cowork.deck.returned': return '演示已退回修改'
    case 'cowork.artifact.exported': return `产物已导出 ${payload.path ? baseName(String(payload.path)) : ''}`.trim()
    case 'cowork.artifact.deleted': return `产物已移入回收站 ${payload.path ? baseName(String(payload.path)) : ''}`.trim()
    case 'cowork.file.restored': return '文件已从备份恢复'
    case 'cowork.model.routed': return `模型路由：${payload.provider_label ?? payload.provider_id ?? ''} · ${payload.model ?? ''}`.trim()
    case 'cowork.approval.batch': return '低风险只读操作已批量批准'
    case 'cowork.answer': return 'Agent 回复已记录'
    case 'cowork.run.paused': return '任务已暂停'
    case 'cowork.run.resumed': return '任务已恢复'
    case 'cowork.run.interrupted': return '应用重启，任务已转为暂停'
    case 'cowork.run.completed': return '运行完成，等待验收'
    case 'cowork.run.failed': return `运行失败：${payload.error ?? ''}`.trim()
    case 'cowork.run.cancelled': return '任务已取消'
    case 'cowork.task.completed': return '任务已验收完成'
    case 'cowork.agent.error': return `Agent 错误：${payload.message ?? ''}`.trim()
    default: return event.type
  }
}

export function EventLog({ events }: { events: CoworkEvent[] }) {
  if (events.length === 0) return <p className="px-4 py-5 text-sm text-muted-foreground">还没有运行事件。</p>
  const last = events.slice(-20)
  return (
    <ul>
      {last.map((event) => (
        <li key={event.id} className="flex items-start gap-2.5 border-b border-[var(--nd-rule)] py-2.5 last:border-b-0">
          <History className="mt-0.5 size-3 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-meta leading-relaxed text-foreground">{describeEvent(event)}</p>
            <p className="mt-0.5 font-mono text-micro text-muted-foreground">
              #{event.id} <span aria-hidden>·</span> {new Date(event.created_at).toLocaleTimeString('zh-CN')}
            </p>
          </div>
        </li>
      ))}
    </ul>
  )
}
