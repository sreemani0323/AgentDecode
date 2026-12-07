/**
 * AgentDecode SDK for TypeScript / JavaScript (Node 18+, Bun, Deno).
 *
 * Records each step of an agent run (LLM calls, tool calls, retrieval, sub-agents) as a span,
 * nests them automatically with AsyncLocalStorage, and ships them in the background in batches.
 * Never throws into your code: if AgentDecode is unreachable, spans are dropped and logged.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'

export type SpanKind = 'agent' | 'llm' | 'tool' | 'retrieval' | 'chain' | 'other'

export interface AgentDecodeOptions {
  /** Project API key (adk_…). Defaults to AGENTDECODE_API_KEY. */
  apiKey?: string
  /** Defaults to AGENTDECODE_BASE_URL, then https://agent-decode.vercel.app. */
  baseUrl?: string
  /**
   * Your app's version or deploy id, so AgentDecode can compare releases. Defaults to AGENTDECODE_RELEASE,
   * then the git commit your host provides (Vercel, Render, Railway, Heroku, GitHub Actions).
   */
  release?: string
  /** Set false to turn tracing off (e.g. in tests). Defaults to true when an API key is present. */
  enabled?: boolean
  /** Send once this many spans are queued. Default 100. */
  flushAt?: number
  /** Send at least this often, in ms. Default 1000. */
  flushIntervalMs?: number
  /** Drop spans beyond this many queued (protects memory if the server is unreachable). Default 10 000. */
  maxQueueSize?: number
  /** Record inputs and outputs. Set false to send only timings, status and token usage. */
  captureContent?: boolean
  /** Custom fetch (tests, proxies). */
  fetch?: typeof fetch
  /** Called when a batch cannot be delivered. Defaults to a console warning. */
  onError?: (err: unknown) => void
}

export interface SpanOptions {
  kind?: SpanKind
  input?: unknown
  model?: string
  provider?: string
  attributes?: Record<string, unknown>
}

export interface TraceOptions {
  /** Your own id for the run, e.g. a request id. Generated if omitted. */
  traceId?: string
  name?: string
  sessionId?: string
  userId?: string
  tags?: string[]
  metadata?: Record<string, unknown>
}

export interface Usage {
  inputTokens?: number
  outputTokens?: number
}

interface WireSpan {
  trace_id: string
  span_id: string
  parent_span_id: string | null
  name: string
  kind: SpanKind
  status: 'ok' | 'error'
  status_message?: string | null
  start_time: string
  end_time: string
  model?: string | null
  provider?: string | null
  input?: unknown
  output?: unknown
  usage?: { input_tokens?: number; output_tokens?: number } | null
  cost_usd?: number | null
  attributes?: Record<string, unknown>
}

interface WireTrace {
  trace_id: string
  name?: string
  session_id?: string
  user_id?: string
  tags?: string[]
  metadata?: Record<string, unknown>
  input?: unknown
  output?: unknown
}

const hex = (bytes: number) => randomBytes(bytes).toString('hex')

/** A span in progress. Get the current one with `ad.currentSpan()`. */
export class ActiveSpan {
  readonly traceId: string
  readonly spanId: string
  readonly parentSpanId: string | null
  name: string
  kind: SpanKind
  private start = new Date()
  private ended = false
  private data: Partial<WireSpan> = {}
  private client: AgentDecode

  constructor(
    client: AgentDecode,
    name: string,
    opts: SpanOptions,
    parent: ActiveSpan | undefined,
    traceId?: string,
  ) {
    this.client = client
    this.name = name
    this.kind = opts.kind ?? 'chain'
    this.traceId = parent?.traceId ?? traceId ?? hex(16)
    this.spanId = hex(8)
    this.parentSpanId = parent?.spanId ?? null
    if (opts.input !== undefined) this.setInput(opts.input)
    if (opts.model) this.data.model = opts.model
    if (opts.provider) this.data.provider = opts.provider
    if (opts.attributes) this.data.attributes = { ...opts.attributes }
  }

  setInput(input: unknown) {
    this.data.input = input
    return this
  }
  setOutput(output: unknown) {
    this.data.output = output
    return this
  }
  setModel(model: string, provider?: string) {
    this.data.model = model
    if (provider) this.data.provider = provider
    return this
  }
  setUsage(u: Usage) {
    this.data.usage = { input_tokens: u.inputTokens, output_tokens: u.outputTokens }
    return this
  }
  /** Override the computed cost (otherwise AgentDecode prices known models from token usage). */
  setCost(usd: number) {
    this.data.cost_usd = usd
    return this
  }
  setAttributes(attrs: Record<string, unknown>) {
    this.data.attributes = { ...(this.data.attributes ?? {}), ...attrs }
    return this
  }
  setError(err: unknown) {
    this.data.status = 'error'
    this.data.status_message = errorMessage(err)
    return this
  }

  end() {
    if (this.ended) return
    this.ended = true
    const content = this.client.captureContent
    this.client._enqueueSpan({
      trace_id: this.traceId,
      span_id: this.spanId,
      parent_span_id: this.parentSpanId,
      name: this.name,
      kind: this.kind,
      status: this.data.status ?? 'ok',
      status_message: this.data.status_message ?? null,
      start_time: this.start.toISOString(),
      end_time: new Date().toISOString(),
      model: this.data.model ?? null,
      provider: this.data.provider ?? null,
      input: content ? safeJson(this.data.input) : undefined,
      output: content ? safeJson(this.data.output) : undefined,
      usage: this.data.usage ?? null,
      cost_usd: this.data.cost_usd ?? null,
      attributes: this.data.attributes,
    })
  }
}

/** AGENTDECODE_RELEASE, else the deploy's git commit (first 12 characters) from common hosts. */
export function detectRelease(env: Record<string, string | undefined>): string | undefined {
  const explicit = env.AGENTDECODE_RELEASE?.trim()
  if (explicit) return explicit.slice(0, 128)
  for (const k of ['VERCEL_GIT_COMMIT_SHA', 'RENDER_GIT_COMMIT', 'RAILWAY_GIT_COMMIT_SHA', 'HEROKU_SLUG_COMMIT', 'SOURCE_VERSION', 'GITHUB_SHA']) {
    const v = env[k]?.trim()
    if (v) return v.slice(0, 12)
  }
  return undefined
}

export class AgentDecode {
  readonly enabled: boolean
  readonly captureContent: boolean
  private apiKey: string
  private baseUrl: string
  readonly release: string | undefined
  private flushAt: number
  private maxQueueSize: number
  private fetchImpl: typeof fetch
  private onError: (err: unknown) => void
  private als = new AsyncLocalStorage<ActiveSpan>()
  private spans: WireSpan[] = []
  private traces = new Map<string, WireTrace>()
  private timer: ReturnType<typeof setInterval> | undefined
  private inflight = new Set<Promise<void>>()
  private dropped = 0

  constructor(opts: AgentDecodeOptions = {}) {
    const env = typeof process !== 'undefined' ? process.env : {}
    this.apiKey = opts.apiKey ?? env.AGENTDECODE_API_KEY ?? ''
    this.baseUrl = (opts.baseUrl ?? env.AGENTDECODE_BASE_URL ?? 'https://agent-decode.vercel.app').replace(/\/+$/, '')
    this.release = opts.release ?? detectRelease(env)
    this.enabled = (opts.enabled ?? true) && !!this.apiKey
    this.captureContent = opts.captureContent ?? true
    this.flushAt = Math.max(1, opts.flushAt ?? 100)
    this.maxQueueSize = opts.maxQueueSize ?? 10_000
    this.fetchImpl = opts.fetch ?? globalThis.fetch.bind(globalThis)
    this.onError = opts.onError ?? ((err) => console.warn('[agentdecode] could not send traces:', errorMessage(err)))
    if (this.enabled) {
      this.timer = setInterval(() => void this.flush(), opts.flushIntervalMs ?? 1000)
      this.timer.unref?.()
      if (typeof process !== 'undefined' && typeof process.once === 'function') {
        process.once('beforeExit', () => void this.flush())
      }
    } else if (opts.enabled !== false && !this.apiKey) {
      console.warn('[agentdecode] no API key (set AGENTDECODE_API_KEY); tracing is off.')
    }
  }

  /** The span the current async context is inside, if any. */
  currentSpan(): ActiveSpan | undefined {
    return this.als.getStore()
  }

  /**
   * Run `fn` inside a new span. Nested calls become child spans. The span records the return
   * value as output (unless you call `span.setOutput`) and any thrown error, which is re-thrown.
   */
  async span<R>(name: string, opts: SpanOptions, fn: (span: ActiveSpan) => R | Promise<R>): Promise<R> {
    return this.runSpan(name, opts, undefined, fn)
  }

  /**
   * Start a run (a trace) explicitly, with session/user ids and tags. The callback runs inside
   * the root span. Use when you want your own trace id or to attach the run to a user.
   */
  async trace<R>(opts: TraceOptions & SpanOptions & { name: string }, fn: (span: ActiveSpan) => R | Promise<R>): Promise<R> {
    const traceId = opts.traceId ?? hex(16)
    this.updateTrace({ ...opts, traceId })
    return this.runSpan(opts.name, { kind: 'agent', ...opts }, traceId, fn, true)
  }

  /** Wrap a function so every call is recorded as a span; arguments become the input. */
  observe<A extends unknown[], R>(name: string, opts: SpanOptions, fn: (...args: A) => R | Promise<R>): (...args: A) => Promise<R> {
    return (...args: A) =>
      this.runSpan(name, { input: args.length === 1 ? args[0] : args, ...opts }, undefined, () => fn(...args))
  }

  /** Set run-level fields (user, session, tags, final output) on the current or given trace. */
  updateTrace(t: Omit<TraceOptions, 'traceId'> & { traceId?: string; input?: unknown; output?: unknown }) {
    const traceId = t.traceId ?? this.currentSpan()?.traceId
    if (!traceId || !this.enabled) return
    const prev = this.traces.get(traceId) ?? { trace_id: traceId }
    this.traces.set(traceId, {
      ...prev,
      ...(t.name !== undefined && { name: t.name }),
      ...(t.sessionId !== undefined && { session_id: t.sessionId }),
      ...(t.userId !== undefined && { user_id: t.userId }),
      ...(t.tags !== undefined && { tags: t.tags }),
      ...(t.metadata !== undefined && { metadata: t.metadata }),
      ...(t.input !== undefined && this.captureContent && { input: safeJson(t.input) }),
      ...(t.output !== undefined && this.captureContent && { output: safeJson(t.output) }),
    })
  }

  /**
   * Attach a score (thumbs up/down, test result, custom metric) to a run. Flushes first so the
   * run exists on the server.
   */
  async score(s: { traceId: string; name: string; value: number; comment?: string; spanId?: string }): Promise<void> {
    if (!this.enabled) return
    await this.flush()
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/api/v1/scores`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ trace_id: s.traceId, span_id: s.spanId, name: s.name, value: s.value, comment: s.comment }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text().catch(() => '')}`)
    } catch (err) {
      this.onError(err)
    }
  }

  /**
   * Instrument an OpenAI client (or any OpenAI-compatible SDK) in place: every
   * `chat.completions.create` and `responses.create` call becomes an LLM span with model,
   * messages, output and token usage. Streaming calls are passed through and timed.
   */
  wrapOpenAI<T extends object>(client: T): T {
    const c = client as Record<string, any>
    const wrap = (owner: any, method: string, name: string) => {
      if (!owner || typeof owner[method] !== 'function' || owner[method].__agentdecode) return
      const original = owner[method].bind(owner)
      const wrapped = (params: any, ...rest: any[]) =>
        this.runSpan(name, { kind: 'llm', provider: 'openai', model: params?.model, input: params?.messages ?? params?.input }, undefined, async (span) => {
          span.setAttributes(pick(params, ['temperature', 'max_tokens', 'max_completion_tokens', 'top_p', 'tools', 'tool_choice', 'response_format']))
          const res = await original(params, ...rest)
          if (params?.stream) {
            span.setOutput(undefined).setAttributes({ stream: true })
            return res
          }
          if (res?.model) span.setModel(res.model, 'openai')
          const choice = res?.choices?.[0]
          if (choice) {
            span.setOutput(choice.message)
            if (choice.finish_reason) span.setAttributes({ finish_reason: choice.finish_reason })
          } else if (res?.output !== undefined) {
            span.setOutput(res.output_text ?? res.output)
            if (res.incomplete_details?.reason === 'max_output_tokens') span.setAttributes({ finish_reason: 'length' })
          }
          const u = res?.usage
          if (u) span.setUsage({ inputTokens: u.prompt_tokens ?? u.input_tokens, outputTokens: u.completion_tokens ?? u.output_tokens })
          return res
        })
      ;(wrapped as any).__agentdecode = true
      owner[method] = wrapped
    }
    wrap(c.chat?.completions, 'create', 'openai.chat')
    wrap(c.responses, 'create', 'openai.responses')
    return client
  }

  /** Instrument an Anthropic client in place: `messages.create` calls become LLM spans. */
  wrapAnthropic<T extends object>(client: T): T {
    const messages = (client as any).messages
    if (!messages || typeof messages.create !== 'function' || messages.create.__agentdecode) return client
    const original = messages.create.bind(messages)
    const wrapped = (params: any, ...rest: any[]) =>
      this.runSpan('anthropic.messages', { kind: 'llm', provider: 'anthropic', model: params?.model, input: params?.system ? [{ role: 'system', content: params.system }, ...(params.messages ?? [])] : params?.messages }, undefined, async (span) => {
        span.setAttributes(pick(params, ['max_tokens', 'temperature', 'tools', 'tool_choice']))
        const res = await original(params, ...rest)
        if (params?.stream) {
          span.setOutput(undefined).setAttributes({ stream: true })
          return res
        }
        if (res?.model) span.setModel(res.model, 'anthropic')
        span.setOutput({ role: 'assistant', content: res?.content })
        if (res?.stop_reason) span.setAttributes({ finish_reason: res.stop_reason })
        if (res?.usage) span.setUsage({ inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens })
        return res
      })
    ;(wrapped as any).__agentdecode = true
    messages.create = wrapped
    return client
  }

  /** Send everything queued now. Await this before a serverless function or script exits. */
  async flush(): Promise<void> {
    if (!this.enabled) return
    while (this.spans.length || this.traces.size) {
      const spans = this.spans.splice(0, 500)
      // Trace metadata rides along with the batch that carries its spans (or alone).
      const traces = [...this.traces.values()]
      this.traces.clear()
      const p = this.send({ spans, traces })
      this.inflight.add(p)
      p.finally(() => this.inflight.delete(p))
    }
    await Promise.all([...this.inflight])
  }

  /** Flush and stop the background timer. */
  async shutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    await this.flush()
  }

  /** @internal */
  _enqueueSpan(s: WireSpan) {
    if (this.spans.length >= this.maxQueueSize) {
      if (this.dropped++ % 1000 === 0) this.onError(new Error(`queue full (${this.maxQueueSize} spans); dropping spans`))
      return
    }
    this.spans.push(s)
    if (this.spans.length >= this.flushAt) void this.flush()
  }

  private async runSpan<R>(name: string, opts: SpanOptions, traceId: string | undefined, fn: (span: ActiveSpan) => R | Promise<R>, newTrace = false): Promise<R> {
    if (!this.enabled) return fn(NOOP_SPAN)
    const parent = newTrace ? undefined : this.als.getStore()
    const span = new ActiveSpan(this, name, opts, parent, traceId)
    return this.als.run(span, async () => {
      let outputSet = false
      const setOutput = span.setOutput.bind(span)
      span.setOutput = (o: unknown) => ((outputSet = true), setOutput(o))
      try {
        const result = await fn(span)
        if (!outputSet && result !== undefined) setOutput(result)
        return result
      } catch (err) {
        span.setError(err)
        throw err
      } finally {
        span.end()
      }
    })
  }

  private headers() {
    return { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json', 'User-Agent': 'agentdecode-js/0.2.0' }
  }

  private async send(batch: { spans: WireSpan[]; traces: WireTrace[] }) {
    const body = JSON.stringify(this.release ? { ...batch, release: this.release } : batch)
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await this.fetchImpl(`${this.baseUrl}/api/v1/traces`, { method: 'POST', headers: this.headers(), body })
        if (res.ok) return
        // 4xx other than 408/429 will not succeed on retry.
        if (res.status < 500 && res.status !== 408 && res.status !== 429) {
          throw new Error(`HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`)
        }
        const retryAfter = Number(res.headers.get('retry-after'))
        // A long wait means the project's daily run limit is used up: drop the batch instead of
        // holding the app's memory (and shutdown) until midnight UTC.
        if (Number.isFinite(retryAfter) && retryAfter > MAX_RETRY_WAIT_SEC) {
          return this.onError(new Error(`HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`))
        }
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 250 * 2 ** attempt)
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('HTTP 4')) return this.onError(err)
        if (attempt === 3) return this.onError(err)
        await sleep(250 * 2 ** attempt)
      }
    }
    this.onError(new Error('gave up after 4 attempts'))
  }
}

/** Longest Retry-After the SDK waits for; longer means the daily limit is reached. */
const MAX_RETRY_WAIT_SEC = 30

/** Used when tracing is off, so instrumented code runs unchanged. */
const NOOP_SPAN: ActiveSpan = new Proxy({} as ActiveSpan, {
  get: (_t, prop) => (prop === 'traceId' || prop === 'spanId' ? '' : prop === 'parentSpanId' ? null : () => NOOP_SPAN),
})

function errorMessage(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`
  return typeof err === 'string' ? err : JSON.stringify(err) ?? String(err)
}

function safeJson(v: unknown): unknown {
  if (v === undefined) return undefined
  try {
    const seen = new WeakSet()
    return JSON.parse(
      JSON.stringify(v, (_k, val) => {
        if (typeof val === 'bigint') return val.toString()
        if (typeof val === 'function') return undefined
        if (val && typeof val === 'object') {
          if (seen.has(val)) return '[Circular]'
          seen.add(val)
        }
        return val
      }),
    )
  } catch {
    return String(v)
  }
}

function pick(o: any, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (o && typeof o === 'object') for (const k of keys) if (o[k] !== undefined) out[k] = o[k]
  return out
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export default AgentDecode
