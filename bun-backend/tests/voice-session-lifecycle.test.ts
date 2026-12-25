import { describe, expect, test } from 'bun:test';
import { Hono } from 'hono';

import { registerSessionRead } from '../src/routes/sessions/register-session-read';
import { registerSessionCreate } from '../src/routes/sessions/register-session-create';
import type { SessionsRouteCtx } from '../src/routes/sessions/context';

function makeRecord(runtimeMode?: string) {
  return {
    engine: 'pi',
    cwd: '',
    currentGuard: null,
    session: { messages: [], sessionName: '' },
    ...(runtimeMode ? { runtimeMode } : {}),
  };
}

describe('desktop-voice 专用会话生命周期与列表隔离', () => {
  test('GET /api/sessions 不返回内部语音专用会话，普通会话照常返回', async () => {
    const app = new Hono();
    const sessions = new Map<string, unknown>([
      ['sid-normal-1', makeRecord()],
      ['sid-voice-1', makeRecord('desktop-voice')],
    ]);
    const ctx = {
      app,
      deps: { hub: { sessions } },
      createSessionViaKernel: async () => ({ ok: true, result: { session_id: 'x' } }),
      rehydrateMw: () => async (_c: unknown, next: () => Promise<void>) => next(),
    } as unknown as SessionsRouteCtx;
    registerSessionRead(ctx);

    const res = await app.request('/api/sessions');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { sessions: Array<{ session_id: string }> };
    const ids = body.sessions.map((s) => s.session_id);
    expect(ids).toEqual(['sid-normal-1']);
    expect(ids).not.toContain('sid-voice-1');
  });

  test('POST /api/sessions 对 desktop-voice 透传 in_memory:true（不落盘不进历史），普通会话不传', async () => {
    const app = new Hono();
    const sessions = new Map<string, unknown>();
    const captured: Array<Record<string, unknown>> = [];
    let seq = 0;
    const ctx = {
      app,
      deps: { hub: { sessions } },
      createSessionViaKernel: async (extra?: Record<string, unknown>) => {
        const id = `created-${++seq}`;
        captured.push(extra || {});
        sessions.set(id, makeRecord(extra?.runtime_mode === 'desktop-voice' ? 'desktop-voice' : undefined));
        return { ok: true, result: { session_id: id } };
      },
      rehydrateMw: () => async (_c: unknown, next: () => Promise<void>) => next(),
    } as unknown as SessionsRouteCtx;
    registerSessionCreate(ctx);

    const r1 = await app.request('/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ runtime_mode: 'desktop-voice' }) });
    expect(r1.status).toBe(200);
    expect(captured[0]).toMatchObject({ runtime_mode: 'desktop-voice', in_memory: true });

    const r2 = await app.request('/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
    expect(r2.status).toBe(200);
    expect(captured[1]).not.toHaveProperty('in_memory');
    expect(captured[1]).not.toHaveProperty('runtime_mode');
  });
});
