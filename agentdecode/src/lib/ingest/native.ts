import { z } from 'zod'
import { clampPayload, LIMITS, normalizeKind, parseTime, type NormalizedBatch, type NormalizedSpan } from './types'

const id = z.string().trim().min(1).max(128)
const time = z.union([z.string(), z.number()])

const spanSchema = z.object({
  trace_id: id,
  span_id: id,
  parent_span_id: id.nullish(),
  name: z.string().trim().min(1).max(512),
  kind: z.string().max(32).optional(),
  status: z.enum(['ok', 'error']).optional(),
  status_message: z.string().max(8192).nullish(),
  /** Optional: defaults to when the server received it (handy for quick tests). */
  start_time: time.optional(),
  end_time: time.nullish(),
  /** Alternative to end_time. Without start_time, the span is taken to have just finished. */
  duration_ms: z.number().nonnegative().max(86_400_000).optional(),
  model: z.string().max(256).nullish(),
  provider: z.string().max(128).nullish(),
  input: z.unknown().optional(),
  output: z.unknown().optional(),
  usage: z
    .object({
      input_tokens: z.number().int().nonnegative().nullish(),
      output_tokens: z.number().int().nonnegative().nullish(),
    })
    .nullish(),
  cost_usd: z.number().nonnegative().nullish(),
  attributes: z.record(z.string(), z.unknown()).nullish(),
})

const traceSchema = z.object({
  trace_id: id,
  name: z.string().max(512).optional(),
  session_id: z.string().max(256).nullish(),
  user_id: z.string().max(256).nullish(),
  /** Your app's version or deploy id, to compare releases. */
  release: z.string().trim().max(128).nullish(),
  input: z.unknown().optional(),
  output: z.unknown().optional(),
  tags: z.array(z.string().max(64)).max(32).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
})

export const nativeBatchSchema = z
  .object({
    spans: z.array(spanSchema).max(LIMITS.maxSpansPerRequest).default([]),
    traces: z.array(traceSchema).max(LIMITS.maxSpansPerRequest).default([]),
    /** Applies to every trace in the batch that doesn't set its own. SDKs send it from AGENTDECODE_RELEASE. */
    release: z.string().trim().max(128).nullish(),
  })
  .refine((b) => b.spans.length + b.traces.length > 0, { message: 'Send at least one span or trace' })

export type NativeBatch = z.input<typeof nativeBatchSchema>

export function parseNativeBatch(body: unknown): { ok: true; batch: NormalizedBatch } | { ok: false; error: string } {
  const parsed = nativeBatchSchema.safeParse(body)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return { ok: false, error: `${issue.path.join('.') || 'body'}: ${issue.message}` }
  }
  const spans: NormalizedSpan[] = []
  for (const [i, s] of parsed.data.spans.entries()) {
    const now = Date.now()
    const startedAt = s.start_time === undefined ? new Date(now - (s.duration_ms ?? 0)) : parseTime(s.start_time)
    if (!startedAt) return { ok: false, error: `spans.${i}.start_time: invalid timestamp` }
    const endedAt = parseTime(s.end_time) ?? (s.duration_ms !== undefined ? new Date(startedAt.getTime() + s.duration_ms) : null)
    spans.push({
      traceId: s.trace_id,
      spanId: s.span_id,
      parentSpanId: s.parent_span_id || null,
      name: s.name,
      kind: normalizeKind(s.kind),
      status: s.status ?? (s.status_message ? 'error' : 'ok'),
      statusMessage: s.status_message ?? null,
      startedAt,
      endedAt: endedAt && endedAt < startedAt ? startedAt : endedAt,
      model: s.model ?? null,
      provider: s.provider ?? null,
      input: clampPayload(s.input),
      output: clampPayload(s.output),
      inputTokens: s.usage?.input_tokens ?? null,
      outputTokens: s.usage?.output_tokens ?? null,
      costUsd: s.cost_usd ?? null,
      attributes: (clampPayload(s.attributes ?? {}, LIMITS.maxAttributesChars) as Record<string, unknown>) ?? {},
    })
  }
  const batchRelease = parsed.data.release || undefined
  const traces: NormalizedBatch['traces'] = parsed.data.traces.map((t) => ({
    traceId: t.trace_id,
    name: t.name,
    sessionId: t.session_id ?? undefined,
    userId: t.user_id ?? undefined,
    release: t.release || batchRelease,
    input: t.input === undefined ? undefined : clampPayload(t.input),
    output: t.output === undefined ? undefined : clampPayload(t.output),
    tags: t.tags,
    metadata: t.metadata,
  }))
  // A batch-level release also covers traces that only appear through their spans.
  if (batchRelease) {
    const known = new Set(traces.map((t) => t.traceId))
    for (const s of spans) {
      if (known.has(s.traceId)) continue
      known.add(s.traceId)
      traces.push({ traceId: s.traceId, release: batchRelease })
    }
  }
  return { ok: true, batch: { spans, traces } }
}
