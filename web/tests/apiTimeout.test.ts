/**
 * web/tests/apiTimeout.test.ts — request 超时按 URL 区分长任务。
 *
 * recap/compact 走模型生成、workspace run 后端允许 60–120s；统一 30s 会先 abort
 * 但后端继续跑，用户只看到"失败(0)"，后续操作被 409 挡住。
 */
import { describe, expect, test } from 'bun:test'
import { timeoutForUrl } from '../src/api'

describe('timeoutForUrl', () => {
  test('普通请求 30s', () => {
    expect(timeoutForUrl('/api/sessions')).toBe(30_000)
    expect(timeoutForUrl('/api/settings')).toBe(30_000)
  })

  test('recap / compact 用长超时（不带 query 与带 query 都要命中）', () => {
    expect(timeoutForUrl('/api/sessions/abc/recap')).toBe(130_000)
    expect(timeoutForUrl('/api/sessions/abc/compact?keep_last=20')).toBe(130_000)
  })

  test('workspace run 真实路由命中长超时；其它 workspace 路径不受影响', () => {
    expect(timeoutForUrl('/workspace/run')).toBe(130_000)
    expect(timeoutForUrl('/api/workspace/run')).toBe(130_000)
    expect(timeoutForUrl('/workspace/run/cancel')).toBe(30_000)
    expect(timeoutForUrl('/workspace/file')).toBe(30_000)
    expect(timeoutForUrl('/workspace/roots/r1/files')).toBe(30_000)
  })

  test('git push / pr 命中长超时；普通 git 查询仍为 30s', () => {
    expect(timeoutForUrl('/git/push')).toBe(130_000)
    expect(timeoutForUrl('/git/pr')).toBe(130_000)
    expect(timeoutForUrl('/git/status?root_id=r1')).toBe(30_000)
  })

  test('模型 OAuth 登录要等用户授权，不能按普通请求 30s 超时', () => {
    expect(timeoutForUrl('/api/model-auth/login')).toBe(610_000)
    expect(timeoutForUrl('/api/model-auth/login?x=1')).toBe(610_000)
    expect(timeoutForUrl('/api/model-auth/providers')).toBe(30_000)
  })
})
