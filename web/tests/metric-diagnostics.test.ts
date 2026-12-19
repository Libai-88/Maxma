import { describe, expect, test } from 'bun:test'
import type { MetricsHistoryResponse, MetricsSnapshot } from '@/types'
import { buildMetricDiagnosis } from '@/lib/metricDiagnostics'

function snapshot(overrides: Partial<MetricsSnapshot> = {}): MetricsSnapshot {
  return {
    uptime_seconds: 120,
    http: {
      total_requests: 0,
      status_codes: {},
      latency_ms: { count: 0, avg_ms: 0, min_ms: 0, max_ms: 0 },
      top_paths: {},
    },
    tools: {
      total_calls: 0,
      total_errors: 0,
      by_tool: {},
    },
    llm: {
      total_calls: 0,
      total_tokens_in: 0,
      total_tokens_out: 0,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      cache_hit_rate: null,
      latency_ms: { count: 0, avg_ms: 0, min_ms: 0, max_ms: 0 },
      by_model: {},
    },
    errors: {},
    ...overrides,
  }
}

describe('metric diagnosis', () => {
  test('treats missing model and tool samples as idle instead of healthy', () => {
    const diagnosis = buildMetricDiagnosis(snapshot(), null, [])

    expect(diagnosis.lamps.map((lamp) => lamp.state)).toEqual(['idle', 'idle', 'idle'])
    expect(diagnosis.summary).toContain('尚无活动样本')
    expect(diagnosis.findings.map((finding) => finding.id)).toEqual([
      'idle-model-tools',
      'history-pending',
    ])
  })

  test('ranks service errors first and points to HTTP evidence', () => {
    const history: MetricsHistoryResponse = {
      window_seconds: 900,
      snapshots: [
        { timestamp: '2026-01-01T00:00:00Z', uptime_seconds: 1, http: {}, tools: {}, llm: {}, errors: {} },
        { timestamp: '2026-01-01T00:05:00Z', uptime_seconds: 2, http: {}, tools: {}, llm: {}, errors: {} },
      ],
    }
    const diagnosis = buildMetricDiagnosis(
      snapshot({
        http: {
          total_requests: 4,
          status_codes: { '200': 3, '503': 1 },
          latency_ms: { count: 4, avg_ms: 260, min_ms: 40, max_ms: 1800 },
          top_paths: { '/api/chat': { count: 2, avg_ms: 800, min_ms: 100, max_ms: 1800 } },
        },
        tools: {
          total_calls: 3,
          total_errors: 1,
          by_tool: { read: { count: 3, errors: 1 } },
        },
        llm: {
          total_calls: 2,
          total_tokens_in: 1200,
          total_tokens_out: 320,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          cache_hit_rate: null,
          latency_ms: { count: 2, avg_ms: 500, min_ms: 300, max_ms: 700 },
          by_model: { 'qwen2.5': 2 },
        },
        errors: { backend: 2 },
      }),
      history,
      [],
    )

    expect(diagnosis.lamps.map((lamp) => lamp.state)).toEqual(['issue', 'observed', 'issue'])
    expect(diagnosis.summary).toContain('需要处理')
    expect(diagnosis.findings[0]).toMatchObject({
      id: 'service-errors',
      targetId: 'metric-http',
    })
    expect(diagnosis.findings.some((finding) => finding.id === 'slow-path')).toBe(true)
  })
})
