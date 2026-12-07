import 'server-only'
import type { TraceFilters } from './queries'

/**
 * Shared pieces of the read API (/api/v1/... GET) and the dashboard's export. Field names are
 * snake_case and stable: they are a public contract, so add fields, never rename them.
 */

const STATUSES = ['ok', 'error', 'running', 'flagged'] as const

/** Parse run filters from a query string. Returns an error message for bad input. */
export function parseTraceQuery(params: URLSearchParams, maxLimit = 200): TraceFilters | string {
  const f: TraceFilters = {}
  const status = params.get('status')
  if (status) {
    if (!(STATUSES as readonly string[]).includes(status)) return `status must be one of ${STATUSES.join(', ')}`
    f.status = status as TraceFilters['status']
  }
  for (const k of ['release', 'session', 'user', 'tool', 'model', 'q', 'cursor'] as const) {
    const v = params.get(k === 'session' ? 'session_id' : k === 'user' ? 'user_id' : k)?.trim()
    if (v) f[k] = v.slice(0, 200)
  }
  if (params.get('tool_failed') === 'true') f.toolFailed = true
  for (const k of ['since', 'until'] as const) {
    const v = params.get(k)
    if (!v) continue
    const d = new Date(v)
    if (Number.isNaN(d.getTime())) return `${k} must be an ISO 8601 time, e.g. 2026-12-01T00:00:00Z`
    f[k] = d
  }
  const limit = params.get('limit')
  if (limit) {
    const n = Number(limit)
    if (!Number.isInteger(n) || n < 1 || n > maxLimit) return `limit must be a whole number from 1 to ${maxLimit}`
    f.limit = n
  }
  return f
}

type TraceRow = {
  traceId: string
  name: string
  status: string
  startedAt: Date
  durationMs: number | null
  spanCount: number
  llmCalls: number
  inputTokens: number
  outputTokens: number
  costUsd: number
  sessionId: string | null
  userId: string | null
  issueCount: number
  tags: string[]
  release: string | null
}

export function serializeTrace(t: TraceRow, appUrl: string, projectId: string, pk?: string) {
  return {
    trace_id: t.traceId,
    name: t.name,
    status: t.status,
    has_problems: t.status === 'error' || t.issueCount > 0,
    started_at: t.startedAt.toISOString(),
    duration_ms: t.durationMs,
    steps: t.spanCount,
    llm_calls: t.llmCalls,
    input_tokens: t.inputTokens,
    output_tokens: t.outputTokens,
    cost_usd: Number(t.costUsd),
    session_id: t.sessionId,
    user_id: t.userId,
    release: t.release,
    tags: t.tags,
    issue_count: t.issueCount,
    ...(pk ? { url: `${appUrl}/app/${projectId}/traces/${pk}` } : {}),
  }
}

/** CSV with RFC 4180 quoting. Cells that a spreadsheet would run as a formula are prefixed with '. */
export function toCsv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return ''
  const cols = Object.keys(rows[0])
  const cell = (v: unknown) => {
    let s = v == null ? '' : Array.isArray(v) ? v.join(' ') : typeof v === 'object' ? JSON.stringify(v) : String(v)
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\r\n') + '\r\n'
}
