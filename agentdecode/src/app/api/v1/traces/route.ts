import { NextResponse } from 'next/server'
import { apiError, authenticate, ingest, parseJsonBody, readBody } from '@/lib/ingest/http'
import { parseNativeBatch } from '@/lib/ingest/native'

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
    const result = await ingest(auth.projectId, parsed.batch)
    return NextResponse.json({ accepted: result }, { status: 202 })
  } catch {
    return apiError(503, 'Could not store the batch. Retry with backoff.', { 'Retry-After': '5' })
  }
}
