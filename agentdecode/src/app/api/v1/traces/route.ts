import { NextResponse } from 'next/server'
import { apiError, authenticate, ingest, limitResponse, parseJsonBody, readBody } from '@/lib/ingest/http'
import { parseNativeBatch } from '@/lib/ingest/native'
import { env } from '@/lib/env'
import { listTraces } from '@/lib/queries'
import { parseTraceQuery, serializeTrace } from '@/lib/read-api'

export const runtime = 'nodejs'
// Upload follow-up jobs (analysis, alert check) run after the response; see runUntilQuiet.
export const maxDuration = 60
export const dynamic = 'force-dynamic'

/** Native ingest endpoint used by the AgentDecode SDKs. See /docs#rest-api. */
export async function POST(req: Request) {
  const auth = await authenticate(req)
  if (auth instanceof Response) return auth
  const body = await readBody(req)
  if (body instanceof Response) return body
  const json = parseJsonBody(body)
  if (json instanceof Response) return json
  const parsed = parseNativeBatch(json)
  if (!parsed.ok) return apiError(400, parsed.error)
  try {
    const { admission, ...accepted } = await ingest(auth, parsed.batch)
    const limited = limitResponse(admission, accepted.traces)
    if (limited) return limited
    const dropped = admission.limited || admission.sampledOut ? { dropped: { over_daily_limit: admission.limited, sampled_out: admission.sampledOut } } : {}
    return NextResponse.json({ accepted, ...dropped }, { status: 202 })
  } catch {
    return apiError(503, 'Could not store the batch. Retry with backoff.', { 'Retry-After': '5' })
  }
}

/**
 * List runs, newest first, with a read key. Filters: status, release, session_id, user_id, tool,
 * tool_failed, model, q, since, until. Page with limit (≤ 200) and the returned next_cursor.
 */
export async function GET(req: Request) {
  const auth = await authenticate(req, 'read')
  if (auth instanceof Response) return auth
  const f = parseTraceQuery(new URL(req.url).searchParams)
  if (typeof f === 'string') return apiError(400, f)
  const { rows, nextCursor } = await listTraces(auth.projectId, f)
  return NextResponse.json({ data: rows.map((r) => serializeTrace(r, env.appUrl, auth.projectId, r.id)), next_cursor: nextCursor })
}
