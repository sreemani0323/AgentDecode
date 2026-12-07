import { and, eq } from 'drizzle-orm'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { getDb } from '@/db'
import { scores, traces } from '@/db/schema'
import { apiError, authenticate, parseJsonBody, readBody } from '@/lib/ingest/http'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const schema = z.object({
  trace_id: z.string().min(1).max(128),
  span_id: z.string().max(128).optional(),
  name: z.string().trim().min(1).max(64),
  value: z.number().finite(),
  comment: z.string().max(2000).optional(),
})

/** Attach a score (user feedback, test result, custom eval) to a trace or span. */
export async function POST(req: Request) {
  const auth = await authenticate(req)
  if (auth instanceof Response) return auth
  const body = await readBody(req)
  if (body instanceof Response) return body
  const json = parseJsonBody(body)
  if (json instanceof Response) return json
  const parsed = schema.safeParse(json)
  if (!parsed.success) return apiError(400, parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '))
  const s = parsed.data
  const db = await getDb()
  const trace = await db.query.traces.findFirst({
    where: and(eq(traces.projectId, auth.projectId), eq(traces.traceId, s.trace_id)),
    columns: { id: true },
  })
  if (!trace) return apiError(404, 'Trace not found. Scores can be sent once the trace has been ingested.')
  await db
    .insert(scores)
    .values({ projectId: auth.projectId, tracePk: trace.id, spanId: s.span_id ?? '', name: s.name, value: s.value, comment: s.comment ?? null, source: 'api' })
    .onConflictDoUpdate({
      target: [scores.tracePk, scores.spanId, scores.name, scores.source],
      set: { value: s.value, comment: s.comment ?? null, createdAt: new Date() },
    })
  return NextResponse.json({ ok: true }, { status: 201 })
}
