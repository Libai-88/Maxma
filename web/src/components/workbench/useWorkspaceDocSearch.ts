import { useCallback, useLayoutEffect, useRef, useState } from 'react'

import { api } from '@/api'
import type { DocSearchHit } from '@/types/workspace'

export type DocSearchResult =
  | { status: 'idle' | 'searching' }
  | { status: 'ready'; hits: DocSearchHit[] }
  | { status: 'error'; message: string }

export function useWorkspaceDocSearch(rootId: string) {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<DocSearchResult>({ status: 'idle' })
  const request = useRef<AbortController | null>(null)

  const abort = useCallback(() => {
    const pending = request.current
    request.current = null
    pending?.abort()
  }, [])

  useLayoutEffect(() => {
    setQuery('')
    setResult({ status: 'idle' })
    return abort
  }, [abort, rootId])

  function clearResult() {
    abort()
    setResult({ status: 'idle' })
  }

  function changeQuery(value: string) {
    if (value.trim() !== query.trim()) clearResult()
    setQuery(value)
  }

  async function search() {
    const keyword = query.trim()
    if (!rootId || !keyword || request.current) return

    const controller = new AbortController()
    request.current = controller
    setResult({ status: 'searching' })
    const timeout = setTimeout(() => controller.abort(new Error('文档检索超时，请重试')), 30_000)
    try {
      const { hits } = await api.docIndexSearch(keyword, rootId, 20, controller.signal)
      if (request.current === controller) setResult({ status: 'ready', hits })
    } catch (error) {
      if (request.current !== controller) return
      const reason = controller.signal.reason ?? error
      setResult({ status: 'error', message: reason instanceof Error ? reason.message : String(reason) })
    } finally {
      clearTimeout(timeout)
      if (request.current === controller) request.current = null
    }
  }

  return { query, result, changeQuery, clearResult, search }
}
