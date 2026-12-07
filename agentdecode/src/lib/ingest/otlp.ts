/**
 * OTLP/HTTP JSON → AgentDecode spans.
 *
 * Understands the attribute conventions of the major agent instrumentation ecosystems so
 * customers can point any OpenTelemetry exporter at us without our SDK:
 *   • OpenTelemetry GenAI semantic conventions (gen_ai.*)
 *   • OpenLLMetry / Traceloop (gen_ai.prompt.N.*, traceloop.*)
 *   • OpenInference / Arize Phoenix (openinference.span.kind, input.value, llm.*)
 *   • Vercel AI SDK (ai.*)
 */
import type { SpanKind } from '@/db/schema'
import { clampPayload, LIMITS, normalizeKind, parseTime, type NormalizedBatch, type NormalizedSpan, type NormalizedTraceMeta } from './types'

type AnyValue = {
  stringValue?: string
  boolValue?: boolean
  intValue?: string | number
  doubleValue?: number
  arrayValue?: { values?: AnyValue[] }
  kvlistValue?: { values?: KeyValue[] }
  bytesValue?: string
}
type KeyValue = { key: string; value?: AnyValue }

interface OtlpSpan {
  traceId?: string
  spanId?: string
  parentSpanId?: string
  name?: string
  kind?: number | string
  startTimeUnixNano?: string | number
  endTimeUnixNano?: string | number
  attributes?: KeyValue[]
  events?: { name?: string; timeUnixNano?: string | number; attributes?: KeyValue[] }[]
  status?: { code?: number | string; message?: string }
}

interface OtlpRequest {
  resourceSpans?: {
    resource?: { attributes?: KeyValue[] }
    scopeSpans?: { scope?: { name?: string }; spans?: OtlpSpan[] }[]
  }[]
}

function anyValue(v: AnyValue | undefined): unknown {
  if (!v) return null
  if (v.stringValue !== undefined) return v.stringValue
  if (v.boolValue !== undefined) return v.boolValue
  if (v.intValue !== undefined) return Number(v.intValue)
  if (v.doubleValue !== undefined) return v.doubleValue
  if (v.arrayValue) return (v.arrayValue.values ?? []).map(anyValue)
  if (v.kvlistValue) return attrs(v.kvlistValue.values)
  if (v.bytesValue !== undefined) return v.bytesValue
  return null
}

function attrs(list: KeyValue[] | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const kv of list ?? []) if (kv?.key) out[kv.key] = anyValue(kv.value)
  return out
}

/** OTLP JSON ids are hex, but some exporters send base64. Normalize to lowercase hex. */
export function normalizeId(id: string | undefined): string | null {
  if (!id) return null
  if (/^[0-9a-fA-F]+$/.test(id)) {
    return /^0+$/.test(id) ? null : id.toLowerCase()
  }
  try {
    const hex = Buffer.from(id, 'base64').toString('hex')
    return hex && !/^0+$/.test(hex) ? hex : null
  } catch {
    return null
  }
}

function tryJson(v: unknown): unknown {
  if (typeof v !== 'string') return v
  const t = v.trim()
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
    try {
      return JSON.parse(t)
    } catch {
      return v
    }
  }
  return v
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v !== '' ? Number(v) : NaN
  return Number.isFinite(n) ? n : null
}
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
const first = (a: Record<string, unknown>, ...keys: string[]) => {
  for (const k of keys) if (a[k] !== undefined && a[k] !== null && a[k] !== '') return a[k]
  return undefined
}

/** Collect gen_ai.prompt.0.role / gen_ai.prompt.0.content style indexed messages. */
function indexedMessages(a: Record<string, unknown>, prefix: string) {
  const msgs: Record<string, unknown>[] = []
  const re = new RegExp(`^${prefix.replace(/\./g, '\\.')}\\.(\\d+)\\.(.+)$`)
  for (const [k, v] of Object.entries(a)) {
    const m = re.exec(k)
    if (!m) continue
    const i = Number(m[1])
    msgs[i] ??= {}
    msgs[i][m[2]] = v
  }
  return msgs.filter(Boolean)
}

function detectKind(name: string, a: Record<string, unknown>): SpanKind {
  const oi = str(a['openinference.span.kind'])
  if (oi) return normalizeKind(oi === 'RETRIEVER' ? 'retrieval' : oi === 'EMBEDDING' ? 'llm' : oi === 'RERANKER' ? 'retrieval' : oi)
  const tl = str(a['traceloop.span.kind'])
  if (tl) return normalizeKind(tl === 'workflow' ? 'agent' : tl)
  const op = str(a['gen_ai.operation.name'])
  if (op) return normalizeKind(op)
  if (a['gen_ai.tool.name'] || a['ai.toolCall.name'] || a['tool.name']) return 'tool'
  if (a['gen_ai.request.model'] || a['ai.model.id'] || a['llm.model_name'] || a['gen_ai.system']) return 'llm'
  if (/retriev|vector|search|rerank/i.test(name)) return 'retrieval'
  if (/agent/i.test(name)) return 'agent'
  return 'other'
}

export function mapOtlpSpan(s: OtlpSpan, resource: Record<string, unknown>): { span: NormalizedSpan; meta: NormalizedTraceMeta } | null {
  const traceId = normalizeId(s.traceId)
  const spanId = normalizeId(s.spanId)
  const startedAt = parseTime(s.startTimeUnixNano)
  if (!traceId || !spanId || !startedAt) return null
  const a = attrs(s.attributes)
  const name = (s.name || 'span').slice(0, 512)
  const kind = detectKind(name, a)

  const model = str(first(a, 'gen_ai.response.model', 'gen_ai.request.model', 'llm.model_name', 'ai.model.id', 'ai.response.model'))
  const provider = str(first(a, 'gen_ai.provider.name', 'gen_ai.system', 'llm.provider', 'llm.system', 'ai.model.provider'))

  // Input / output: prefer structured messages, fall back through each convention.
  let input = first(a, 'gen_ai.input.messages', 'input.value', 'ai.prompt.messages', 'ai.prompt', 'traceloop.entity.input', 'gen_ai.tool.call.arguments', 'ai.toolCall.args')
  let output = first(a, 'gen_ai.output.messages', 'output.value', 'ai.response.text', 'ai.response.object', 'ai.response.toolCalls', 'traceloop.entity.output', 'gen_ai.tool.call.result', 'ai.toolCall.result')
  if (input === undefined) {
    const msgs = indexedMessages(a, 'gen_ai.prompt')
    if (msgs.length) input = msgs
  }
  if (output === undefined) {
    const msgs = indexedMessages(a, 'gen_ai.completion')
    if (msgs.length) output = msgs
  }
  const sysInstr = a['gen_ai.system_instructions']
  if (sysInstr !== undefined && input !== undefined) input = { system: tryJson(sysInstr), messages: tryJson(input) }

  const inputTokens = num(first(a, 'gen_ai.usage.input_tokens', 'gen_ai.usage.prompt_tokens', 'llm.token_count.prompt', 'ai.usage.promptTokens', 'ai.usage.inputTokens'))
  const outputTokens = num(first(a, 'gen_ai.usage.output_tokens', 'gen_ai.usage.completion_tokens', 'llm.token_count.completion', 'ai.usage.completionTokens', 'ai.usage.outputTokens'))
  const costUsd = num(first(a, 'gen_ai.usage.cost', 'llm.cost.total', 'agentdecode.cost_usd'))

  // Status: OTLP code 2 / "STATUS_CODE_ERROR" is an error; exception events carry the message.
  const code = s.status?.code
  let status: 'ok' | 'error' = code === 2 || code === 'STATUS_CODE_ERROR' ? 'error' : 'ok'
  let statusMessage = s.status?.message || null
  const exc = (s.events ?? []).find((e) => e.name === 'exception')
  if (exc) {
    const ea = attrs(exc.attributes)
    const excMsg = [str(ea['exception.type']), str(ea['exception.message'])].filter(Boolean).join(': ')
    if (!statusMessage && excMsg) statusMessage = excMsg
    if (status === 'ok' && code !== 1 && code !== 'STATUS_CODE_OK') status = 'error'
  }
  if (a['error.type'] && status === 'ok' && code !== 1) {
    status = 'error'
    statusMessage ??= String(a['error.type'])
  }

  // Keep remaining attributes for display, minus bulky payload keys already extracted.
  const skip = /^(gen_ai\.(input|output)\.messages|gen_ai\.(prompt|completion)\.\d+\.|input\.value|output\.value|ai\.prompt|ai\.response\.(text|object)|traceloop\.entity\.(input|output))/
  const keep: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(a)) if (!skip.test(k)) keep[k] = v
  const finish = first(a, 'gen_ai.response.finish_reasons', 'ai.response.finishReason', 'llm.finish_reason')
  if (finish !== undefined) keep.finish_reason = Array.isArray(finish) ? finish[0] : finish
  if (resource['service.name']) keep['service.name'] = resource['service.name']

  const endedAt = parseTime(s.endTimeUnixNano)
  const span: NormalizedSpan = {
    traceId,
    spanId,
    parentSpanId: normalizeId(s.parentSpanId),
    name: kind === 'tool' && str(first(a, 'gen_ai.tool.name', 'ai.toolCall.name', 'tool.name')) && /^(execute_tool|ai\.toolCall)/.test(name)
      ? String(first(a, 'gen_ai.tool.name', 'ai.toolCall.name', 'tool.name'))
      : name,
    kind,
    status,
    statusMessage: statusMessage ? statusMessage.slice(0, 8192) : null,
    startedAt,
    endedAt: endedAt && endedAt >= startedAt ? endedAt : endedAt ? startedAt : null,
    model,
    provider,
    input: clampPayload(tryJson(input)),
    output: clampPayload(tryJson(output)),
    inputTokens: inputTokens != null ? Math.round(inputTokens) : null,
    outputTokens: outputTokens != null ? Math.round(outputTokens) : null,
    costUsd,
    attributes: clampPayload(keep, LIMITS.maxAttributesChars) as Record<string, unknown>,
  }

  const meta: NormalizedTraceMeta = { traceId }
  const sessionId = str(first(a, 'session.id', 'gen_ai.conversation.id', 'ai.telemetry.metadata.sessionId', 'traceloop.association.properties.session_id'))
  const userId = str(first(a, 'user.id', 'enduser.id', 'ai.telemetry.metadata.userId', 'traceloop.association.properties.user_id'))
  if (sessionId) meta.sessionId = sessionId
  if (userId) meta.userId = userId
  const release = str(first({ ...resource, ...a }, 'service.version', 'deployment.version', 'app.version', 'release'))
  if (release) meta.release = release.slice(0, 128)
  return { span, meta }
}

export function parseOtlp(body: unknown): { ok: true; batch: NormalizedBatch } | { ok: false; error: string } {
  const req = body as OtlpRequest
  if (!req || typeof req !== 'object' || !Array.isArray(req.resourceSpans)) {
    return { ok: false, error: 'Expected an OTLP ExportTraceServiceRequest with resourceSpans (protocol http/json)' }
  }
  const spans: NormalizedSpan[] = []
  const metas = new Map<string, NormalizedTraceMeta>()
  for (const rs of req.resourceSpans) {
    const resource = attrs(rs.resource?.attributes)
    for (const ss of rs.scopeSpans ?? []) {
      for (const s of ss.spans ?? []) {
        const mapped = mapOtlpSpan(s, resource)
        if (!mapped) continue
        spans.push(mapped.span)
        if (mapped.meta.sessionId || mapped.meta.userId || mapped.meta.release) {
          metas.set(mapped.meta.traceId, { ...metas.get(mapped.meta.traceId), ...mapped.meta })
        }
        if (spans.length > LIMITS.maxSpansPerRequest) {
          return { ok: false, error: `Too many spans in one request (max ${LIMITS.maxSpansPerRequest})` }
        }
      }
    }
  }
  return { ok: true, batch: { spans, traces: [...metas.values()] } }
}
