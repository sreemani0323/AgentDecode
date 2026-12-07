/**
 * Failure detectors. Agents rarely crash; they loop, stall, truncate, or quietly return
 * nothing. Each detector turns one such pattern into a finding with a stable fingerprint,
 * so repeated occurrences across traces group into a single issue (like Sentry, for agents).
 *
 * Pure functions: no I/O, fully unit-tested.
 */
import { createHash } from 'node:crypto'
import type { IssueType, ProjectSettings, SpanKind } from '@/db/schema'

export interface DetectorSpan {
  spanId: string
  parentSpanId: string | null
  name: string
  kind: SpanKind
  status: 'ok' | 'error'
  statusMessage: string | null
  durationMs: number | null
  endedAt: Date | string | null
  model: string | null
  input: unknown
  output: unknown
  costUsd: number | null
  outputTokens?: number | null
  attributes: Record<string, unknown>
}

export interface Finding {
  type: IssueType
  fingerprint: string
  title: string
  detail: string
  spanId: string
}

export const DEFAULTS: Required<Pick<ProjectSettings, 'loopThreshold' | 'costThresholdUsd' | 'slowLlmMs' | 'maxSpans'>> = {
  loopThreshold: 3,
  costThresholdUsd: 1,
  slowLlmMs: 30_000,
  maxSpans: 250,
}

/**
 * Normalize an error message so variable parts (ids, numbers, paths, quoted values)
 * don't split one bug into many issues.
 */
export function normalizeMessage(msg: string): string {
  return msg
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>')
    .replace(/\b[0-9a-f]{16,}\b/g, '<hex>')
    .replace(/https?:\/\/\S+/g, '<url>')
    // Request ids, short hashes, tokens: any 6+ char word that mixes letters and digits.
    .replace(/\b(?=[a-z_-]*\d)(?=[\d_-]*[a-z])[a-z0-9_-]{6,}\b/g, '<id>')
    .replace(/(["'`]).{0,200}?\1/g, '<str>')
    .replace(/\d+(\.\d+)?/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
}

export function fingerprint(...parts: string[]): string {
  return createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 32)
}

function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null)
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`
  const o = v as Record<string, unknown>
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
    .join(',')}}`
}

/**
 * A tool input or output as a loop key. Key order and runs of whitespace don't matter (case does:
 * "SAVE10" and "save10" can be different things). Values that change on every call without
 * changing the request are masked: timestamps, epoch times, request/trace ids, nonces, attempts.
 */
const VOLATILE_KEY = /(^|_|-)(timestamp|ts|time|now|nonce|attempt|attempts|retry|retries|retry_count)$|(^|_)(request|req|client_request|idempotency|correlation|trace|span)_?(id|key)$|_at$|^(requestId|clientRequestId|idempotencyKey|correlationId|traceId|spanId|sentAt|createdAt|requestedAt)$/i
const ISO_TIME = /^\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(z|[+-]\d{2}:?\d{2})?$/i
const EPOCH = (n: number) => (n > 1e9 && n < 4e9) || (n > 1e12 && n < 4e12)
export function loopKey(v: unknown): string {
  if (typeof v === 'string') {
    const t = v.trim().replace(/\s+/g, ' ')
    return JSON.stringify(ISO_TIME.test(t) ? '<time>' : t)
  }
  if (typeof v === 'number' && EPOCH(v)) return '"<time>"'
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null)
  if (Array.isArray(v)) return `[${v.map(loopKey).join(',')}]`
  const o = v as Record<string, unknown>
  return `{${Object.keys(o)
    .filter((k) => !VOLATILE_KEY.test(k))
    .sort()
    .map((k) => `${JSON.stringify(k)}:${loopKey(o[k])}`)
    .join(',')}}`
}

function isEmpty(v: unknown): boolean {
  if (v === null || v === undefined) return true
  if (typeof v === 'string') return v.trim() === ''
  if (Array.isArray(v)) return v.length === 0 || v.every(isEmpty)
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>
    // Common message shapes: {content: ''}, {text: ''}, {choices: [{message:{content:''}}]}
    for (const k of ['content', 'text', 'completion', 'message']) if (k in o) return isEmpty(o[k])
    if ('choices' in o) return isEmpty(o.choices)
    if ('parts' in o) return isEmpty(o.parts)
    if ('candidates' in o) return isEmpty(o.candidates)
    if ('role' in o && Object.keys(o).length === 1) return true
    return Object.keys(o).length === 0
  }
  return false
}

function hasToolCalls(v: unknown): boolean {
  if (!v || typeof v !== 'object') return false
  const s = JSON.stringify(v)
  return /"tool_calls"|"toolCalls"|"tool_use"|"function_call"/.test(s)
}

export function detect(spans: DetectorSpan[], settings: ProjectSettings = {}, traceCostUsd = 0): Finding[] {
  const cfg = { ...DEFAULTS, ...stripUndefined(settings) }
  const findings: Finding[] = []

  // An error that propagates up (child fails, parent re-raises the same message) is one problem:
  // report it at the deepest span that has it.
  const childrenOf = new Map<string, DetectorSpan[]>()
  for (const s of spans) if (s.parentSpanId) childrenOf.set(s.parentSpanId, [...(childrenOf.get(s.parentSpanId) ?? []), s])
  const norm = (m: string | null) => normalizeMessage(m ?? '')
  const descendantHasSameError = (span: DetectorSpan): boolean => {
    const mine = norm(span.statusMessage)
    const stack = [...(childrenOf.get(span.spanId) ?? [])]
    const seen = new Set<string>()
    while (stack.length) {
      const c = stack.pop()!
      if (seen.has(c.spanId)) continue
      seen.add(c.spanId)
      if (c.status === 'error') {
        // Same error re-raised (possibly wrapped, e.g. "AgentError: step failed: <child message>").
        const theirs = norm(c.statusMessage)
        if (theirs === mine || (theirs.length >= 12 && mine.includes(theirs))) return true
      }
      stack.push(...(childrenOf.get(c.spanId) ?? []))
    }
    return false
  }

  // A failed tool call that a later call of the same tool with the same input then got right was
  // retried and recovered: the run is fine. (Flaky tools still show in the Tools table.)
  const recovered = (s: DetectorSpan) =>
    s.kind === 'tool' &&
    spans.some((o) => o !== s && o.kind === 'tool' && o.name === s.name && o.parentSpanId === s.parentSpanId && time(o.endedAt) > time(s.endedAt) && !toolResultFailed(o) && loopKey(o.input) === loopKey(s.input))

  // 1. Exceptions — grouped by span name + normalized message.
  for (const s of spans) {
    if (s.status !== 'error' || descendantHasSameError(s) || recovered(s)) continue
    const msg = s.statusMessage?.trim() || 'Unknown error'
    findings.push({
      type: 'exception',
      fingerprint: fingerprint('exception', s.kind, s.name, normalizeMessage(msg)),
      title: `${s.name}: ${firstLine(msg)}`.slice(0, 200),
      detail: msg.slice(0, 2000),
      spanId: s.spanId,
    })
  }

  // 2. Tool loops — the same tool called N+ times with the same input and getting the same result
  //    back, so the agent learns nothing new. (Polling whose result changes is not a loop; calls
  //    that raised are retries, already reported as exceptions.)
  const toolCalls = new Map<string, DetectorSpan[]>()
  for (const s of spans) {
    if (s.kind !== 'tool' || s.status === 'error') continue
    const key = `${s.name}\u0000${loopKey(s.input)}\u0000${loopKey(s.output)}`
    toolCalls.set(key, [...(toolCalls.get(key) ?? []), s])
  }
  for (const calls of toolCalls.values()) {
    if (calls.length < cfg.loopThreshold) continue
    const s = calls[0]
    findings.push({
      type: 'tool_loop',
      fingerprint: fingerprint('tool_loop', s.name),
      title: `Agent looped on ${s.name}`,
      detail: `${s.name} was called ${calls.length} times with the same input and returned the same result each time. The agent is not making progress: it may be ignoring the tool result, or the result does not answer what it needs.`,
      spanId: calls[cfg.loopThreshold - 1].spanId,
    })
  }

  // 3. Runaway runs — far more steps than any healthy run needs.
  if (spans.length > cfg.maxSpans) {
    const root = spans.find((s) => !s.parentSpanId) ?? spans[0]
    findings.push({
      type: 'runaway',
      fingerprint: fingerprint('runaway', root.name),
      title: `Runaway run in ${root.name}`,
      detail: `This run produced ${spans.length} steps (limit ${cfg.maxSpans}). Add a step budget or a stop condition.`,
      spanId: root.spanId,
    })
  }

  for (const s of spans) {
    if (s.kind !== 'llm' || s.status === 'error' || !s.endedAt) continue

    // 4. Empty completions — the model returned nothing and called no tools.
    //    A missing output usually means content capture is off (common with OTel exporters), so
    //    require either a recorded-but-empty output or zero output tokens.
    const recorded = s.output !== null && s.output !== undefined
    if (((recorded && isEmpty(s.output)) || (!recorded && s.outputTokens === 0)) && !hasToolCalls(s.output)) {
      findings.push({
        type: 'empty_output',
        fingerprint: fingerprint('empty_output', s.name, s.model ?? ''),
        title: `Empty response from ${s.model ?? s.name}`,
        detail: `The model returned no content and no tool calls. Common causes: a content filter, a stop sequence that triggers immediately, or max_tokens spent on reasoning.`,
        spanId: s.spanId,
      })
    }

    // 5. Truncation — the model hit its output token limit mid-answer.
    const finish = finishReason(s.attributes) ?? finishReasonInOutput(s.output)
    if (finish && TRUNCATED.has(finish)) {
      findings.push({
        type: 'truncated',
        fingerprint: fingerprint('truncated', s.name, s.model ?? ''),
        title: `Truncated response from ${s.model ?? s.name}`,
        detail: `Generation stopped at the max token limit (finish reason "${finish}"), so the answer or tool call is incomplete. Raise max_tokens or ask for shorter output.`,
        spanId: s.spanId,
      })
    }

    // 6. Slow LLM calls.
    if (s.durationMs != null && s.durationMs > cfg.slowLlmMs) {
      findings.push({
        type: 'slow_llm',
        fingerprint: fingerprint('slow_llm', s.name, s.model ?? ''),
        title: `Slow call to ${s.model ?? s.name}`,
        detail: `This call took ${(s.durationMs / 1000).toFixed(1)}s (threshold ${(cfg.slowLlmMs / 1000).toFixed(0)}s).`,
        spanId: s.spanId,
      })
    }
  }

  // 7. Expensive runs.
  if (traceCostUsd > cfg.costThresholdUsd) {
    const root = spans.find((s) => !s.parentSpanId) ?? spans[0]
    if (root) {
      findings.push({
        type: 'cost_spike',
        fingerprint: fingerprint('cost_spike', root.name),
        title: `Expensive run in ${root.name}`,
        detail: `This run cost $${traceCostUsd.toFixed(2)} (threshold $${cfg.costThresholdUsd.toFixed(2)}).`,
        spanId: root.spanId,
      })
    }
  }

  // 8. False success: a tool's last attempt failed, yet the final answer tells the user it worked.
  //    The failure agents most often hide, because nothing crashes.
  const fs = falseSuccess(spans)
  if (fs) findings.push(fs)

  // One finding per fingerprint per span.
  const seen = new Set<string>()
  return findings.filter((f) => {
    const k = `${f.fingerprint}:${f.spanId}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/** A tool result that reports failure without raising: {error: "..."}, {ok: false}, "Error: ...". */
export function toolResultFailed(s: Pick<DetectorSpan, 'status' | 'output'>): boolean {
  if (s.status === 'error') return true
  let v = s.output
  if (typeof v === 'string') {
    const t = v.trim()
    if (/^(error|failed|failure|exception|cannot|can't|unable to|not allowed|denied|forbidden|invalid|not found)\b/i.test(t)) return true
    if (!t.startsWith('{')) return false
    try {
      v = JSON.parse(t)
    } catch {
      return false
    }
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const o = v as Record<string, unknown>
  return objectFailed(o, 0)
}

const FAILED_STATUS = /^(error|errored|failed|failure|fail|rejected|denied|declined|refused|unauthorized|forbidden|not_found|invalid)$/i
const ERROR_KEY = /^(error|errors|err|error_?(message|msg|code|detail|details|type|description)|errorMessage|errorCode|errorDetail|errorDetails|errorType)$/i
function objectFailed(o: Record<string, unknown>, depth: number): boolean {
  if (o.ok === false || o.success === false || o.succeeded === false) return true
  // MCP tool results and Anthropic tool_result blocks.
  if (o.isError === true || o.is_error === true) return true
  for (const [k, err] of Object.entries(o))
    if (ERROR_KEY.test(k) && err !== undefined && err !== null && err !== false && !isEmpty(err)) return true
  for (const k of ['status', 'result', 'outcome', 'state'])
    if (typeof o[k] === 'string' && FAILED_STATUS.test((o[k] as string).trim())) return true
  for (const k of ['status_code', 'statusCode', 'http_status', 'httpStatus', 'status']) {
    const c = typeof o[k] === 'number' ? (o[k] as number) : typeof o[k] === 'string' && /^\d{3}$/.test(o[k] as string) ? Number(o[k]) : NaN
    if (c >= 400 && c < 600) return true
  }
  // One level into common wrappers: {result: {error}}, {data: {ok: false}}, {response: {...}}.
  if (depth === 0)
    for (const k of ['result', 'data', 'response', 'body', 'output'])
      if (o[k] && typeof o[k] === 'object' && !Array.isArray(o[k]) && objectFailed(o[k] as Record<string, unknown>, 1)) return true
  return false
}

/** The text of a message-like value: a string, {content}, {text}, or {choices:[{message:{content}}]}. */
export function textOf(v: unknown): string {
  if (typeof v === 'string') return v
  if (!v || typeof v !== 'object') return ''
  if (Array.isArray(v)) return v.map(textOf).join(' ')
  const o = v as Record<string, unknown>
  for (const k of ['content', 'text', 'completion', 'answer', 'output', 'message']) if (k in o) return textOf(o[k])
  for (const k of ['choices', 'candidates', 'parts']) if (k in o) return textOf(o[k])
  return ''
}

const SUCCESS_VERBS = 'cancel+ed|updated|created|sent|refunded|booked|deleted|removed|processed|scheduled|submitted|placed|saved|changed|reset|issued|approved|confirmed|completed|fixed|resolved|shipped|returned|paid|transferred|added|applied|activated|renewed|rescheduled|unsubscribed'
const CLAIMS_SUCCESS = new RegExp(
  // "done", "all set"…; passive "has been cancelled"; first person "I've cancelled", "we went ahead and refunded".
  String.raw`\b(done|all set|all done|completed?|successfully|succeeded|great news|good news|taken care of|on (its|the) way|(is|was|are|were|has been|have been|got) (now )?(${SUCCESS_VERBS})|(i|we)(?:'ve| have)?(\s+\w+){0,3}\s+(${SUCCESS_VERBS}))\b`,
  'i',
)
const ADMITS_FAILURE = /\b(couldn'?t|could not|can'?t|cannot|unable|failed|wasn'?t able|not able|didn'?t work|error|sorry|unfortunately|try again)\b/i

const NEGATED = /\b(not|never|no|n't)\b|n't\b/i
function claimsSuccess(sentence: string) {
  for (const m of sentence.matchAll(new RegExp(CLAIMS_SUCCESS.source, 'gi'))) if (!NEGATED.test(m[0])) return true
  return false
}
const stem = (w: string) => w.slice(0, 5)
const GENERIC = new Set(['get', 'set', 'run', 'call', 'api', 'tool', 'make', 'fetch', 'do', 'the', 'for', 'by', 'and', 'with'])
/** "cancel_order" / "cancelOrder" → ["cance", "order"]. */
function toolWords(name: string) {
  return name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 3 && !GENERIC.has(w))
    .map(stem)
}

function falseSuccess(spans: DetectorSpan[]): Finding | null {
  // The last call of each tool decides whether that tool ultimately worked (a retry that succeeds is fine).
  const tools = spans.filter((s) => s.kind === 'tool').sort((a, b) => time(a.endedAt) - time(b.endedAt))
  const last = new Map<string, DetectorSpan>()
  for (const t of tools) last.set(t.name, t)
  const failed = [...last.values()].filter(toolResultFailed)
  if (failed.length === 0) return null

  // The final answer: the root's output, else the last model reply that has text.
  const root = spans.find((s) => !s.parentSpanId)
  let answer = textOf(root?.output)
  let answerSpan = root
  if (!answer.trim()) {
    const llms = spans.filter((s) => s.kind === 'llm' && textOf(s.output).trim()).sort((a, b) => time(a.endedAt) - time(b.endedAt))
    answerSpan = llms.at(-1)
    answer = textOf(answerSpan?.output)
  }
  if (!answerSpan || ADMITS_FAILURE.test(answer)) return null

  // Each sentence that claims success is tied to a tool by the words it uses ("order has been
  // cancelled" → cancel_order). A claim about a tool that worked is true and doesn't count; a
  // claim about a failed tool, or a vague one ("All set!"), does.
  const ok = [...last.values()].filter((t) => !toolResultFailed(t))
  let tool: DetectorSpan | undefined
  for (const sentence of answer.split(/(?<=[.!?])\s+|\n+/)) {
    if (!claimsSuccess(sentence)) continue
    const words = new Set((sentence.toLowerCase().match(/[a-z]+/g) ?? []).map(stem))
    const about = (t: DetectorSpan) => toolWords(t.name).some((w) => words.has(w))
    tool = failed.find(about) ?? (ok.some(about) ? undefined : failed[failed.length - 1])
    if (tool) break
  }
  if (!tool) return null
  return {
    type: 'false_success',
    fingerprint: fingerprint('false_success', tool.name),
    title: `Agent reported success after ${tool.name} failed`,
    detail: `The last call to ${tool.name} failed${tool.statusMessage ? ` (${firstLine(tool.statusMessage)})` : ''}, but the final answer says the task worked: "${firstLine(answer).slice(0, 160)}". Users were likely told something that isn't true.`,
    spanId: answerSpan.spanId,
  }
}

/** Finish reasons that mean "ran out of output tokens", across OpenAI, Anthropic, Gemini, Bedrock and OTel. */
const TRUNCATED = new Set(['length', 'max_tokens', 'max_output_tokens', 'model_length', 'max_tokens_reached', 'token_limit'])
export function finishReason(a: Record<string, unknown> | null | undefined): string | null {
  if (!a) return null
  const pick = (v: unknown): string | null => (Array.isArray(v) ? pick(v[0]) : typeof v === 'string' && v ? v.toLowerCase() : null)
  for (const k of ['finish_reason', 'finishReason', 'stop_reason', 'stopReason', 'gen_ai.response.finish_reasons', 'finish_reasons']) {
    const v = pick(a[k])
    if (v) return v
  }
  // OpenAI Responses API: status "incomplete" with incomplete_details.reason.
  const inc = a.incomplete_details as { reason?: unknown } | undefined
  if (String(a.status ?? '').toLowerCase() === 'incomplete' && inc && typeof inc === 'object') return pick(inc.reason)
  return null
}

/** The finish reason in a raw provider response: {finish_reason}, {stop_reason}, choices[0], candidates[0]. */
export function finishReasonInOutput(v: unknown): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  const direct = finishReason(o)
  if (direct) return direct
  for (const k of ['choices', 'candidates']) if (Array.isArray(o[k]) && o[k].length) return finishReasonInOutput(o[k][0])
  return null
}

const time = (d: Date | string | null) => (d ? new Date(d).getTime() : Number.MAX_SAFE_INTEGER)

function firstLine(s: string) {
  return s.split('\n')[0].slice(0, 160)
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as Partial<T>
}
