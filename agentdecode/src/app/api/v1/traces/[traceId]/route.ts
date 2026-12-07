import { and, eq } from 'drizzle-orm'
import { NextResponse } from 'next/server'
import { getDb } from '@/db'
import { traces } from '@/db/schema'
import { env } from '@/lib/env'
import { apiError, authenticate } from '@/lib/ingest/http'
import { getTrace } from '@/lib/queries'
import { serializeTrace } from '@/lib/read-api'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** One run with every step, its problems and scores, by the trace id your agent sent. */
export async function GET(req: Request, { params }: { params: Promise<{ traceId: string }> }) {
  const auth = await authenticate(req, 'read')
  if (auth instanceof Response) return auth
  const { traceId } = await params
  const db = await getDb()
  const row = await db.query.traces.findFirst({ where: and(eq(traces.projectId, auth.projectId), eq(traces.traceId, decodeURIComponent(traceId))), columns: { id: true } })
  const full = row ? await getTrace(auth.projectId, row.id) : null
  if (!full) return apiError(404, 'Run not found')
  const { trace, spans, issues, scores } = full
  return NextResponse.json({
    data: {
      ...serializeTrace(trace, env.appUrl, auth.projectId, trace.id),
      input: trace.input,
      output: trace.output,
      metadata: trace.metadata,
      steps: spans.map((s) => ({
        span_id: s.spanId,
        parent_span_id: s.parentSpanId,
        name: s.name,
        kind: s.kind,
        status: s.status,
        status_message: s.statusMessage,
        started_at: s.startedAt.toISOString(),
        ended_at: s.endedAt?.toISOString() ?? null,
        duration_ms: s.durationMs,
        model: s.model,
        input: s.input,
        output: s.output,
        input_tokens: s.inputTokens,
        output_tokens: s.outputTokens,
        cost_usd: s.costUsd,
        attributes: s.attributes,
      })),
      problems: issues.map((i) => ({ issue_id: i.id, type: i.type, title: i.title, status: i.status, span_id: i.spanId || null, message: i.message })),
      scores: scores.map((s) => ({ name: s.name, value: s.value, comment: s.comment, source: s.source, span_id: s.spanId || null })),
    },
  })
}
