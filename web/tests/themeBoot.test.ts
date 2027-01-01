/**
 * web/tests/themeBoot.test.ts — 首屏引导脚本与外观模块不许各写一套。
 *
 * `web/public/theme-boot.js` 在 bundle 之前同步跑，读的是 localStorage 里的字面量键；
 * 而真值是 `lib/theme.ts` / `lib/density.ts` / `lib/material.ts` 里的常量。
 * 两边一旦漂移（改键名、加主题家族），轻则首屏闪回深色，重则用户选的浅色主题
 * 每次启动都被打回默认，且没有任何报错。
 */

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

import { DENSITY_STORAGE_KEY } from '../src/lib/density'
import { FRONTEND_STORAGE_KEY } from '../src/lib/frontend'
import { MATERIAL_STORAGE_KEY } from '../src/lib/material'
import { THEME_FAMILY_IDS, THEME_STORAGE_KEY } from '../src/lib/theme'
import { CODE_SCALE_STORAGE_KEY, UI_SCALE_STORAGE_KEY } from '../src/lib/typography'

const boot = readFileSync(new URL('../public/theme-boot.js', import.meta.url), 'utf8')
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')

describe('theme-boot.js 与外观模块', () => {
  const runBoot = (storedTheme: string | null, storedFrontend: string | null = null) => {
    const attrs: Record<string, string> = {}
    const classes = new Set<string>()
    const root = {
      setAttribute: (key: string, value: string) => { attrs[key] = value },
      classList: {
        toggle: (name: string, force?: boolean) => {
          if (force) classes.add(name)
          else classes.delete(name)
        },
      },
    }
    new Function('document', 'localStorage', boot)(
      { documentElement: root },
      {
        getItem: (key: string) => {
          if (key === THEME_STORAGE_KEY) return storedTheme
          if (key === FRONTEND_STORAGE_KEY) return storedFrontend
          return null
        },
      },
    )
    return { attrs, classes }
  }

  test('六个存储键与常量一致', () => {
    expect(boot).toContain(THEME_STORAGE_KEY)
    expect(boot).toContain(DENSITY_STORAGE_KEY)
    expect(boot).toContain(MATERIAL_STORAGE_KEY)
    expect(boot).toContain(FRONTEND_STORAGE_KEY)
    expect(boot).toContain(UI_SCALE_STORAGE_KEY)
    expect(boot).toContain(CODE_SCALE_STORAGE_KEY)
  })

  test('默认启用 Kanna 壳层，本地缓存经典选择时可恢复', () => {
    expect(runBoot(null).attrs['data-frontend']).toBe('kanna')
    expect(runBoot(null, 'classic').attrs['data-frontend']).toBe('classic')
  })

  test('每个主题家族都在脚本的白名单里（新增主题忘了同步会打回默认）', () => {
    for (const family of THEME_FAMILY_IDS) {
      expect(boot).toContain(`'${family}'`)
    }
  })

  test('后加的浅色主题在首帧就得到浅色引导色', () => {
    for (const id of ['camellia-light', 'letterpress-light', 'catppuccin-light', 'rosepine-light', 'ayu-light', 'vitesse-light']) {
      const { attrs, classes } = runBoot(id)
      expect(attrs['data-theme']).toBe(id)
      expect(attrs['data-boot-tone']).toBe('light')
      expect(classes.has('dark')).toBe(false)
    }
  })

  test('深色主题在首帧前保留 dark class', () => {
    for (const id of ['letterpress-dark', 'catppuccin-dark', 'rosepine-dark', 'ayu-dark', 'vitesse-dark']) {
      const { attrs, classes } = runBoot(id)
      expect(attrs['data-theme']).toBe(id)
      expect(attrs['data-boot-tone']).toBe('dark')
      expect(classes.has('dark')).toBe(true)
    }
  })

  test('旧主题 ID 在首帧前迁移并保留明暗模式', () => {
    expect(runBoot('sakura-light').attrs).toMatchObject({
      'data-theme': 'camellia-light',
      'data-boot-tone': 'light',
    })
    expect(runBoot('wisteria-dark').attrs).toMatchObject({
      'data-theme': 'kanagawa-dark',
      'data-boot-tone': 'dark',
    })
    for (const [oldId, nextId, tone] of [
      ['soda-light', 'catppuccin-light', 'light'],
      ['sunset-dark', 'ayu-dark', 'dark'],
      ['peach-light', 'rosepine-light', 'light'],
      ['tide-dark', 'vitesse-dark', 'dark'],
    ]) {
      expect(runBoot(oldId).attrs['data-theme']).toBe(nextId)
      expect(runBoot(oldId).attrs['data-boot-tone']).toBe(tone)
    }
    expect(runBoot('light').attrs['data-theme']).toBe('graphite-light')
    expect(runBoot('dark').attrs['data-theme']).toBe('graphite-dark')
    expect(runBoot('retired-purple-dark').attrs['data-theme']).toBe('graphite-dark')
  })

  test('index.html 在 bundle 之前同步加载它', () => {
    const bootAt = html.indexOf('/theme-boot.js')
    const bundleAt = html.indexOf('/src/main.tsx')
    expect(bootAt).toBeGreaterThan(-1)
    expect(bundleAt).toBeGreaterThan(-1)
    expect(bootAt).toBeLessThan(bundleAt)
    // 必须是同步外链：加 defer/async 就挡不住首帧。
    expect(html).toMatch(/<script src="\/theme-boot\.js"><\/script>/)
  })
})
