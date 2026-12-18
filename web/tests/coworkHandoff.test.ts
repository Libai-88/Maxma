import { describe, expect, test } from 'bun:test'
import {
  compactPath,
  deriveTaskTitle,
  getHandoffBlocker,
  isWorkspaceInsideRoots,
  routeCostText,
  routeIdentity,
  workspaceProblem,
} from '@/components/cowork/handoffModel'
import type { CoworkModelRouteSummary } from '@/types/cowork'

const localRoute: CoworkModelRouteSummary = {
  provider_id: 'local',
  provider_label: '本机',
  model: 'qwen-local',
  location: 'local',
  profile: 'balanced',
  fit: true,
  reason: '优先使用本机模型',
  fallback: null,
  cost: { estimated_usd: null, note: '', pricing_known: false },
  data_policy: 'cloud',
}

describe('cowork handoff model', () => {
  test('derives a deterministic short title from the first sentence', () => {
    expect(deriveTaskTitle('整理本周实验记录。另外检查缺失值。')).toBe('整理本周实验记录')
    expect(deriveTaskTitle('\n  阅读论文并总结方法，标注来源  ')).toBe('阅读论文并总结方法，标注来源')
    expect(deriveTaskTitle('这是一个非常非常非常非常非常非常非常非常非常非常长的任务描述')).toHaveLength(24)
    expect(deriveTaskTitle('   ')).toBe('')
  })

  test('keeps the root and final directory when shortening paths', () => {
    expect(compactPath('D:\\资料\\实验室\\2026\\论文', 12)).toBe('D:\\…\\2026\\论文')
    expect(compactPath('/home/libai/projects/maxma', 12)).toBe('/…/projects/maxma')
    expect(compactPath('D:\\短路径')).toBe('D:\\短路径')
  })

  test('validates project workspace boundaries before submission', () => {
    const roots = ['D:\\Lab']
    expect(isWorkspaceInsideRoots('D:\\Lab\\paper', roots)).toBe(true)
    expect(isWorkspaceInsideRoots('d:/lab/paper', roots)).toBe(true)
    expect(isWorkspaceInsideRoots('D:\\Laboratory', roots)).toBe(false)
    expect(isWorkspaceInsideRoots('relative\\paper', roots)).toBe(false)
    expect(workspaceProblem('', roots, true)).toBe('还需要选择工作区')
    expect(workspaceProblem('D:\\Other', roots, true)).toBe('工作区必须位于项目允许的目录内')
    expect(workspaceProblem('D:\\Other', [], true)).toBe('')
  })

  test('describes route cost and identity without inventing a price', () => {
    expect(routeCostText(localRoute)).toBe('无 API 费用')
    expect(routeCostText({
      ...localRoute,
      location: 'cloud',
      cost: { estimated_usd: null, note: '暂无价格表', pricing_known: false },
    })).toBe('价格未知')
    expect(routeCostText({
      ...localRoute,
      location: 'cloud',
      cost: { estimated_usd: 0.0123, note: '按当前输入估算', pricing_known: true },
    })).toBe('约 $0.0123（估算）')
    expect(routeIdentity(localRoute)).toBe('local\u0000local\u0000qwen-local')
  })

  test('reports the first actionable blocker in task order', () => {
    const base = {
      title: '任务',
      objective: '目标',
      workspaceProblem: '',
      routePending: false,
      routeError: '',
      hasRoute: true,
      requiresConsent: true,
      cloudConsent: true,
    }
    expect(getHandoffBlocker({ ...base, objective: '' }).target).toBe('objective')
    expect(getHandoffBlocker({ ...base, workspaceProblem: '工作区必须位于项目允许的目录内' }).target).toBe('workspace')
    expect(getHandoffBlocker({ ...base, routePending: true }).text).toBe('正在核对模型路线')
    expect(getHandoffBlocker({ ...base, cloudConsent: false })).toEqual({
      target: 'consent',
      text: '确认本次云端使用范围',
    })
    expect(getHandoffBlocker(base)).toEqual({
      target: null,
      text: '边界明确，可以交给 Maxma',
    })
  })
})
