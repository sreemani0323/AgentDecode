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

  // 1. Exceptions — grouped by span name + normalized message.
  for (const s of spans) {
    if (s.status !== 'error' || descendantHasSameError(s)) continue
    const msg = s.statusMessage?.trim() || 'Unknown error'
    findings.push({
      type: 'exception',
      fingerprint: fingerprint('exception', s.kind, s.name, normalizeMessage(msg)),
      title: `${s.name}: ${firstLine(msg)}`.slice(0, 200),
      detail: msg.slice(0, 2000),
      spanId: s.spanId,
    })
  }

  // 2. Tool loops — the same tool called with identical input N+ times in one trace.
  const toolCalls = new Map<string, DetectorSpan[]>()
  for (const s of spans) {
    if (s.kind !== 'tool') continue
    const key = `${s.name}\u0000${stableJson(s.input)}`
    toolCalls.set(key, [...(toolCalls.get(key) ?? []), s])
  }
  for (const calls of toolCalls.values()) {
    if (calls.length < cfg.loopThreshold) continue
    const s = calls[0]
    findings.push({
      type: 'tool_loop',
      fingerprint: fingerprint('tool_loop', s.name),
      title: `Agent looped on ${s.name}`,
      detail: `${s.name} was called ${calls.length} times with identical input in one run. The agent is likely not making progress: it may be ignoring the tool result, or the result does not answer what it needs.`,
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
    const finish = String(s.attributes?.finish_reason ?? s.attributes?.stop_reason ?? '').toLowerCase()
    if (finish === 'length' || finish === 'max_tokens') {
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
    if (/^(error|failed|failure|exception)\b/i.test(t)) return true
    if (!t.startsWith('{')) return false
    try {
      v = JSON.parse(t)
    } catch {
      return false
    }
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const o = v as Record<string, unknown>
  if (o.ok === false || o.success === false) return true
  const err = o.error ?? o.errors
  return err !== undefined && err !== null && err !== false && !isEmpty(err)
}

/** The text of a message-like value: a string, {content}, {text}, or {choices:[{message:{content}}]}. */
export function textOf(v: unknown): string {
  if (typeof v === 'string') return v
  if (!v || typeof v !== 'object') return ''
  if (Array.isArray(v)) return v.map(textOf).join(' ')
  const o = v as Record<string, unknown>
  for (const k of ['content', 'text', 'completion', 'answer', 'output', 'message']) if (k in o) return textOf(o[k])
  if ('choices' in o) return textOf(o.choices)
  return ''
}

const CLAIMS_SUCCESS =
  /\b(done|all set|completed?|successfully|succeeded|(has|have) been (cancel+ed|updated|created|sent|refunded|booked|deleted|removed|processed|scheduled|submitted|placed|saved|changed|reset)|i(?:'ve| have)? (cancel+ed|updated|created|sent|refunded|booked|deleted|removed|processed|scheduled|submitted|placed|saved|changed|reset))\b/i
const ADMITS_FAILURE = /\b(couldn'?t|could not|can'?t|cannot|unable|failed|wasn'?t able|not able|didn'?t work|error|sorry|unfortunately|try again)\b/i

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
  if (!answerSpan || !CLAIMS_SUCCESS.test(answer) || ADMITS_FAILURE.test(answer)) return null

  const tool = failed[failed.length - 1]
  return {
    type: 'false_success',
    fingerprint: fingerprint('false_success', tool.name),
    title: `Agent reported success after ${tool.name} failed`,
    detail: `The last call to ${tool.name} failed${tool.statusMessage ? ` (${firstLine(tool.statusMessage)})` : ''}, but the final answer says the task worked: "${firstLine(answer).slice(0, 160)}". Users were likely told something that isn't true.`,
    spanId: answerSpan.spanId,
  }
}

const time = (d: Date | string | null) => (d ? new Date(d).getTime() : Number.MAX_SAFE_INTEGER)

function firstLine(s: string) {
  return s.split('\n')[0].slice(0, 160)
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as Partial<T>
}
