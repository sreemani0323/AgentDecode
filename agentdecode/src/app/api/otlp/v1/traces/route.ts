import { NextResponse } from 'next/server'
import { apiError, authenticate, ingest, limitResponse, parseJsonBody, readBody } from '@/lib/ingest/http'
import { parseOtlp } from '@/lib/ingest/otlp'
import { decodeOtlpProtobuf } from '@/lib/ingest/otlp-proto'

export const runtime = 'nodejs'
// Upload follow-up jobs (analysis, alert check) run after the response; see runUntilQuiet.
export const maxDuration = 60
export const dynamic = 'force-dynamic'

/**
 * OpenTelemetry OTLP/HTTP trace receiver (http/json and http/protobuf).
 * Point any exporter at it: OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=<app>/api/otlp/v1/traces
 */
export async function POST(req: Request) {
  const auth = await authenticate(req)
  if (auth instanceof Response) return auth
  const body = await readBody(req)
  if (body instanceof Response) return body

  const type = req.headers.get('content-type')?.toLowerCase() ?? ''
  let payload: unknown
  if (type.includes('protobuf')) {
    try {
      payload = decodeOtlpProtobuf(body)
    } catch (err) {
      return apiError(400, `Invalid OTLP protobuf: ${err instanceof Error ? err.message : 'decode failed'}`)
    }
  } else {
    payload = parseJsonBody(body)
    if (payload instanceof Response) return payload
  }

  const parsed = parseOtlp(payload)
  if (!parsed.ok) return apiError(400, parsed.error)
  try {
    const { admission, traces } = await ingest(auth, parsed.batch)
    const limited = limitResponse(admission, traces)
    if (limited) return limited
  } catch {
    return apiError(503, 'Could not store spans. Retry with backoff.', { 'Retry-After': '5' })
  }
  // ExportTraceServiceResponse: an empty message means full success.
  if (type.includes('protobuf')) {
    return new Response(new Uint8Array(), { status: 200, headers: { 'content-type': 'application/x-protobuf' } })
  }
  return NextResponse.json({})
}
