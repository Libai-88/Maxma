/**
 * hooks/useSetting.ts — 读取单个引擎/界面设置，并跟随设置页的保存即时更新。
 *
 * SettingsView 的本地 state 不在全局 store 里；这里通过 `maxma:setting-changed`
 * 事件同步，避免为了一个开关把设置页整体改成全局 store。首次挂载从后端读真值，
 * 读取失败时用调用方给的默认值（设置项本身有引擎默认值，UI 不应因此崩）。
 */

import { useEffect, useState } from 'react'

import { api } from '@/api'

export function useSetting<T>(key: string, fallback: T): T {
  const [value, setValue] = useState<T>(fallback)

  useEffect(() => {
    let alive = true
    void api.getSettings([key])
      .then((settings) => {
        if (!alive || !(key in settings)) return
        setValue(settings[key] as T)
      })
      .catch(() => { /* 设置读取失败时保留调用方默认值 */ })

    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<{ key?: string; value?: unknown }>).detail
      if (detail?.key !== key) return
      setValue(detail.value as T)
    }
    window.addEventListener('maxma:setting-changed', onChange)
    return () => {
      alive = false
      window.removeEventListener('maxma:setting-changed', onChange)
    }
  }, [key])

  return value
}
