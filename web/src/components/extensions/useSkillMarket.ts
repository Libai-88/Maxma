/**
 * components/extensions/useSkillMarket.ts - 社区技能市场的状态与动作。
 *
 * 从 `views/ExtensionView.tsx` 抽出(体量棘轮)。
 *
 * 为什么是 hook 而不是塞进 `SkillMarket` 组件:市场区只在 `activeTab === 'skills'`
 * 时渲染,state 放进组件会随切换 tab 卸载而清空--用户搜完技能去工具页看一眼再回来,
 * 结果就没了。状态留在页面层(由本 hook 持有)才能保持切 tab 不丢。
 */

import { useRef, useState } from 'react'

import { api } from '@/api'
import { confirmAction } from '@/components/common/ConfirmDialog'
import type { MarketSkill } from '@/components/extensions/types'

export const MARKET_PAGE_SIZE = 12

export interface SkillMarketState {
  skillQuery: string
  setSkillQuery: (v: string) => void
  loading: boolean
  error: string
  skills: MarketSkill[]
  total: number
  page: number
  pageSize: number
  installing: string
  search: () => void
  changePage: (delta: number) => void
  install: (skill: MarketSkill) => void
}

/**
 * @param onInstalled 安装成功后重新拉取已发现技能(父层的 `load`)。
 */
export function useSkillMarket(onInstalled: () => Promise<void> | void): SkillMarketState {
  const [skillQuery, setSkillQuery] = useState('')
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [skills, setSkills] = useState<MarketSkill[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [installing, setInstalling] = useState('')

  const requestSeq = useRef(0)
  async function fetchPage(target: number) {
    const seq = ++requestSeq.current
    setLoading(true)
    setError('')
    try {
      const query = new URLSearchParams({ page_size: String(MARKET_PAGE_SIZE), page: String(target) })
      if (skillQuery.trim()) query.set('q', skillQuery.trim())
      const result = await api.request<{ skills: MarketSkill[]; total: number }>('/skills/market?' + query.toString())
      if (seq !== requestSeq.current) return
      setSkills(result.skills || [])
      setTotal(result.total || 0)
    } catch (e) {
      if (seq !== requestSeq.current) return
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (seq === requestSeq.current) setLoading(false)
    }
  }

  function search() {
    // 搜索永远回到第 1 页;setPage 是异步的,所以直接按 1 发请求。
    setPage(1)
    void fetchPage(1)
  }

  function changePage(delta: number) {
    const next = Math.max(1, page + delta)
    setPage(next)
    // 同上:按 next 发请求,不等 state 生效。
    void fetchPage(next)
  }

  function install(skill: MarketSkill) {
    void (async () => {
      if (!(await confirmAction({ message: `确认安装社区技能"${skill.name || skill.slug}"?技能内容来自外部来源,请先确认其可信度。` }))) return
      setInstalling(skill.slug)
      try {
        await api.request('/skills/market/install', { method: 'POST', body: JSON.stringify({ slug: skill.slug }) })
        await onInstalled()
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
      } finally {
        setInstalling('')
      }
    })()
  }

  return {
    skillQuery,
    setSkillQuery,
    loading,
    error,
    skills,
    total,
    page,
    pageSize: MARKET_PAGE_SIZE,
    installing,
    search,
    changePage,
    install,
  }
}
