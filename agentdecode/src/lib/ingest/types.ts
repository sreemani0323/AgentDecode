import type { SpanKind } from '@/db/schema'

/** The shape every ingest path (native JSON, OTLP) is normalized into before writing. */
export interface NormalizedSpan {
  traceId: string
  spanId: string
  parentSpanId: string | null
  name: string
  kind: SpanKind
  status: 'ok' | 'error'
  statusMessage: string | null
  startedAt: Date
  endedAt: Date | null
  model: string | null
  provider: string | null
  input: unknown
  output: unknown
  inputTokens: number | null
  outputTokens: number | null
  costUsd: number | null
  attributes: Record<string, unknown>
}

export interface NormalizedTraceMeta {
  traceId: string
  name?: string
  sessionId?: string
  userId?: string
  /** App version / deploy that produced the run. */
  release?: string
  input?: unknown
  output?: unknown
  tags?: string[]
  metadata?: Record<string, unknown>
}

export interface NormalizedBatch {
  spans: NormalizedSpan[]
  traces: NormalizedTraceMeta[]
}

export const LIMITS = {
  maxBodyBytes: 5 * 1024 * 1024,
  maxSpansPerRequest: 2000,
  /** input/output payloads larger than this are truncated (stored with a marker). */
  maxPayloadChars: 64 * 1024,
  maxAttributesChars: 16 * 1024,
}

/** Keep JSON payloads bounded so one chatty agent cannot bloat the database. */
export function clampPayload(value: unknown, maxChars = LIMITS.maxPayloadChars): unknown {
  if (value === undefined || value === null) return null
  const json = typeof value === 'string' ? value : JSON.stringify(value)
  if (json === undefined) return null
  if (json.length <= maxChars) return value
  return { _truncated: true, _originalChars: json.length, preview: json.slice(0, maxChars) }
}

/** Accepts ISO strings or epoch numbers in s / ms / µs / ns and returns a Date. */
export function parseTime(v: unknown): Date | null {
  if (v === undefined || v === null || v === '') return null
  if (typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v))) {
    const n = Number(v)
    if (!Number.isFinite(n) || n <= 0) return null
    const ms = n < 1e11 ? n * 1000 : n < 1e14 ? n : n < 1e17 ? n / 1e3 : n / 1e6
    return new Date(ms)
  }
  if (typeof v === 'string') {
    const d = new Date(v)
    return Number.isNaN(d.getTime()) ? null : d
  }
  return null
}

const KINDS: SpanKind[] = ['agent', 'llm', 'tool', 'retrieval', 'chain', 'other']

export function normalizeKind(v: unknown): SpanKind {
  const s = String(v ?? '').toLowerCase()
  if ((KINDS as string[]).includes(s)) return s as SpanKind
  if (['generation', 'chat', 'completion', 'text_completion', 'embedding', 'embeddings'].includes(s)) return 'llm'
  if (['function', 'execute_tool', 'tool_call'].includes(s)) return 'tool'
  if (['retriever', 'rerank', 'reranker', 'vector_search', 'search'].includes(s)) return 'retrieval'
  if (['invoke_agent', 'create_agent', 'workflow'].includes(s)) return 'agent'
  if (['task', 'step', 'span'].includes(s)) return 'chain'
  return 'other'
}
