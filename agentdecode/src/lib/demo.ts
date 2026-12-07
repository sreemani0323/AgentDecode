import 'server-only'
import { randomBytes } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { DB } from '@/db'
import { writeBatch } from './ingest/write'
import type { NormalizedSpan } from './ingest/types'
import { drain } from './jobs'
import { reconcileRollups } from './rollups'
import { handlers } from './processing'

/**
 * Realistic sample data: a customer-support agent with a planner LLM, tools and retrieval,
 * including the failure modes AgentDecode detects. Lets new users explore before wiring an SDK.
 */
const QUESTIONS = [
  'Where is my order #48213? It was supposed to arrive Tuesday.',
  'Can I get a refund for a damaged blender?',
  'How do I change the email on my account?',
  'Do you ship to Norway?',
  'My discount code SPRING20 is not working.',
  'Cancel my subscription please',
  'What is your return window for electronics?',
  'I was charged twice this month.',
]

const hex = (n: number) => randomBytes(n).toString('hex')
const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)]

type Scenario = 'ok' | 'loop' | 'rate_limit' | 'empty' | 'truncated' | 'tool_error'

function scenario(): Scenario {
  const r = Math.random()
  if (r < 0.72) return 'ok'
  if (r < 0.8) return 'loop'
  if (r < 0.86) return 'rate_limit'
  if (r < 0.91) return 'tool_error'
  if (r < 0.96) return 'empty'
  return 'truncated'
}

function buildTrace(start: Date, s: Scenario): { spans: NormalizedSpan[]; meta: { traceId: string; sessionId: string; userId: string; tags: string[] } } {
  const traceId = hex(16)
  const rootId = hex(8)
  const question = pick(QUESTIONS)
  const spans: NormalizedSpan[] = []
  let t = start.getTime()
  const model = Math.random() < 0.7 ? 'gpt-4o-mini' : 'claude-sonnet-5-5'

  const add = (o: Partial<NormalizedSpan> & { name: string; kind: NormalizedSpan['kind']; ms: number }) => {
    const sp: NormalizedSpan = {
      traceId,
      spanId: hex(8),
      parentSpanId: rootId,
      name: o.name,
      kind: o.kind,
      status: o.status ?? 'ok',
      statusMessage: o.statusMessage ?? null,
      startedAt: new Date(t),
      endedAt: new Date(t + o.ms),
      model: o.model ?? null,
      provider: o.model ? (o.model.startsWith('claude') ? 'anthropic' : 'openai') : null,
      input: o.input ?? null,
      output: o.output ?? null,
      inputTokens: o.inputTokens ?? null,
      outputTokens: o.outputTokens ?? null,
      costUsd: null,
      attributes: o.attributes ?? {},
    }
    spans.push(sp)
    t += o.ms + 15
    return sp
  }

  const llm = (step: string, out: unknown, extra: Partial<NormalizedSpan> = {}) =>
    add({
      name: step,
      kind: 'llm',
      model,
      ms: 600 + Math.random() * 1800,
      input: [
        { role: 'system', content: 'You are Ava, a support agent for Northwind Home. Use tools to look up facts. Never invent order details.' },
        { role: 'user', content: question },
      ],
      output: out,
      inputTokens: 900 + Math.floor(Math.random() * 1400),
      outputTokens: 60 + Math.floor(Math.random() * 260),
      ...extra,
    })

  llm('plan', { role: 'assistant', content: null, tool_calls: [{ type: 'function', function: { name: 'search_help_center', arguments: '{"query":"' + question.slice(0, 30) + '"}' } }] }, { attributes: { finish_reason: 'tool_calls' } })
  add({ name: 'search_help_center', kind: 'retrieval', ms: 120 + Math.random() * 300, input: { query: question.slice(0, 40), top_k: 4 }, output: { documents: [{ id: 'kb-112', title: 'Returns and refunds', score: 0.83 }, { id: 'kb-87', title: 'Shipping times', score: 0.71 }] } })

  if (s === 'loop') {
    for (let i = 0; i < 4 + Math.floor(Math.random() * 3); i++) {
      add({ name: 'lookup_order', kind: 'tool', ms: 200 + Math.random() * 200, input: { order_id: '48213' }, output: { error: 'not_found', hint: 'Order ids are 8 digits, e.g. 00048213' } })
      llm('decide_next_step', { role: 'assistant', content: null, tool_calls: [{ type: 'function', function: { name: 'lookup_order', arguments: '{"order_id":"48213"}' } }] }, { attributes: { finish_reason: 'tool_calls' } })
    }
    add({ name: 'compose_answer', kind: 'chain', ms: 40, status: 'error', statusMessage: 'AgentStopped: max iterations (12) reached without a final answer' })
  } else if (s === 'rate_limit') {
    add({ name: 'compose_answer', kind: 'llm', model, ms: 300, status: 'error', statusMessage: `RateLimitError: 429 Too Many Requests — retry after ${Math.ceil(Math.random() * 20)}s (org tokens per minute exceeded)`, input: [{ role: 'user', content: question }] })
  } else if (s === 'tool_error') {
    add({ name: 'lookup_order', kind: 'tool', ms: 5000, status: 'error', statusMessage: `TimeoutError: orders-api did not respond within 5000ms (request ${hex(4)})`, input: { order_id: '00048213' } })
    llm('compose_answer', { role: 'assistant', content: "I'm having trouble reaching our order system right now. Please try again in a few minutes." }, { attributes: { finish_reason: 'stop' } })
  } else if (s === 'empty') {
    llm('compose_answer', { role: 'assistant', content: '' }, { attributes: { finish_reason: 'stop' }, outputTokens: 0 })
  } else if (s === 'truncated') {
    llm('compose_answer', { role: 'assistant', content: 'To request a refund for your blender, first make sure you have your order number ready. Then go to Account → Orders, select the item, and choose' }, { attributes: { finish_reason: 'length' }, outputTokens: 256 })
  } else {
    if (Math.random() < 0.6) add({ name: 'lookup_order', kind: 'tool', ms: 150 + Math.random() * 400, input: { order_id: '00048213' }, output: { status: 'in_transit', carrier: 'DHL', eta: '2026-12-09' } })
    llm('compose_answer', { role: 'assistant', content: 'Your order is on its way with DHL and should arrive by Thursday, Dec 9. You can track it from Account → Orders.' }, { attributes: { finish_reason: 'stop' } })
  }

  const failed = s === 'loop' || s === 'rate_limit'
  spans.unshift({
    traceId,
    spanId: rootId,
    parentSpanId: null,
    name: 'support-agent',
    kind: 'agent',
    status: failed ? 'error' : 'ok',
    statusMessage: failed ? spans[spans.length - 1].statusMessage : null,
    startedAt: start,
    endedAt: new Date(t),
    model: null,
    provider: null,
    input: { message: question },
    output: failed ? null : (spans[spans.length - 1].output as { content?: string })?.content ?? null,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    attributes: { 'service.name': 'support-api', version: '1.4.2' },
  })
  return { spans, meta: { traceId, sessionId: `conv_${hex(4)}`, userId: `user_${Math.floor(Math.random() * 60)}`, tags: ['demo', model.startsWith('claude') ? 'claude' : 'openai'] } }
}

export async function loadDemoData(db: DB, projectId: string, count = 160) {
  const now = Date.now()
  const batch: NormalizedSpan[] = []
  const metas = []
  for (let i = 0; i < count; i++) {
    // Skew toward recent days so the charts show a live-looking curve.
    const ageMs = Math.pow(Math.random(), 1.6) * 7 * 86_400_000
    const { spans, meta } = buildTrace(new Date(now - ageMs), scenario())
    batch.push(...spans)
    metas.push(meta)
  }
  for (let i = 0; i < batch.length; i += 1500) {
    const chunk = batch.slice(i, i + 1500)
    const ids = new Set(chunk.map((s) => s.traceId))
    await writeBatch(db, projectId, { spans: chunk, traces: metas.filter((m) => ids.has(m.traceId)) })
  }
  // Analyze now rather than waiting for the worker so the issues page is populated immediately.
  await db.execute(sql`update jobs set run_at = now() where type = 'analyze_trace'`)
  await drain(db, handlers, { budgetMs: 60_000, batch: 50 })
  await reconcileRollups(db, { projectId, days: 31, limit: 5000 })
}
