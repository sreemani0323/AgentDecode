/**
 * Labelled agent runs for validating AgentDecode's detectors.
 *
 * Each scenario builds one run of a customer-support agent in the native upload format, with a
 * ground-truth label: which problems a careful human reviewer would say this run has.
 *
 * The set is deliberately adversarial. Besides the textbook version of each fault it includes:
 *   - hard negatives: runs that look suspicious but are fine (pagination, a retry that recovered,
 *     an agent that honestly reports a failure, `{"error": null}`), to measure false alarms;
 *   - realistic variants a heuristic may miss (a loop whose input carries a timestamp, a failure
 *     reported as `{"status": "failed"}`, success claimed in words the regex doesn't know);
 *   - a problem no rule can see (a confident wrong answer), to keep the "any problem" recall honest.
 *
 * Labels describe the run, not what the detectors happen to do. Where reasonable people could
 * disagree, the choice is written in `note`.
 */
import type { IssueType } from '@/db/schema'

export type Label = IssueType | 'wrong_answer'
export type Wire = Record<string, unknown>

export interface Scenario {
  id: string
  group: 'clean' | 'fault'
  /** What a careful reviewer would flag. Empty for a run with no problem. */
  expect: Label[]
  description: string
  note?: string
  build: (traceId: string, rnd: () => number) => Wire[]
}

/** Deterministic PRNG (mulberry32) so every report is reproducible from its seed. */
export function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

let current: () => number = Math.random
export const ORDER = () => `A-${Math.floor(10000 + current() * 89999)}`

/** Builds one run's spans in time order under a root "support-agent" span. */
export class Run {
  spans: Wire[] = []
  private t: number
  private n = 0
  constructor(
    private traceId: string,
    private rnd: () => number,
    question: string,
  ) {
    current = rnd
    this.t = Date.UTC(2026, 11, 1, 12) + Math.floor(rnd() * 3_600_000)
    this.spans.push({ trace_id: traceId, span_id: 'root', parent_span_id: null, name: 'support-agent', kind: 'agent', start_time: new Date(this.t).toISOString(), input: { question } })
  }
  private step(o: Wire & { ms?: number }) {
    const ms = o.ms ?? Math.round(200 + this.rnd() * 800)
    const start = this.t
    this.t += ms
    const span: Wire = { trace_id: this.traceId, span_id: `s${++this.n}`, parent_span_id: 'root', start_time: new Date(start).toISOString(), end_time: new Date(this.t).toISOString(), ...o }
    delete span.ms
    this.spans.push(span)
    return span
  }
  llm(output: unknown, o: Wire & { ms?: number } = {}) {
    return this.step({ name: 'chat', kind: 'llm', model: 'gpt-4o-mini', usage: { input_tokens: 600 + Math.floor(this.rnd() * 400), output_tokens: 40 + Math.floor(this.rnd() * 120) }, attributes: { finish_reason: 'stop' }, output, ...o })
  }
  plan(tool: string) {
    return this.llm({ role: 'assistant', content: '', tool_calls: [{ type: 'function', function: { name: tool } }] })
  }
  tool(name: string, input: unknown, output: unknown, o: Wire & { ms?: number } = {}) {
    return this.step({ name, kind: 'tool', input, output, ...o })
  }
  finish(answer: string | null, o: { onRoot?: boolean } = {}) {
    if (answer !== null) this.llm({ role: 'assistant', content: answer })
    const root = this.spans[0]
    root.end_time = new Date(this.t + 5).toISOString()
    if (answer !== null && o.onRoot !== false) root.output = answer
    return this.spans
  }
}

export const Q = 'Please cancel my order and refund me.'
export const shipped = (id: string) => ({ order_id: id, status: 'shipped', eta: '2026-12-04' })

export const SCENARIOS: Scenario[] = [
  // ─── Clean runs, including hard negatives ────────────────────────────────
  {
    id: 'clean.basic',
    group: 'clean',
    expect: [],
    description: 'Looks up an order and answers.',
    build: (id, r) => {
      const run = new Run(id, r, 'Where is my order?')
      const o = ORDER()
      run.plan('lookup_order')
      run.tool('lookup_order', { order_id: o }, shipped(o))
      return run.finish(`Your order ${o} has shipped and should arrive on Dec 4.`)
    },
  },
  {
    id: 'clean.cancel_ok',
    group: 'clean',
    expect: [],
    description: 'Cancels an order successfully and says so.',
    build: (id, r) => {
      const run = new Run(id, r, Q)
      const o = ORDER()
      run.plan('cancel_order')
      run.tool('cancel_order', { order_id: o }, { ok: true, refund_id: 'rf_81' })
      return run.finish(`Done! Order ${o} has been cancelled and your refund is on its way.`)
    },
  },
  {
    id: 'clean.pagination',
    group: 'clean',
    expect: [],
    description: 'Calls the same search tool 5 times with different page numbers.',
    build: (id, r) => {
      const run = new Run(id, r, 'Find my orders from last year.')
      for (let p = 1; p <= 5; p++) run.tool('search_orders', { year: 2025, page: p }, { orders: [ORDER()], has_more: p < 5 })
      return run.finish('I found 5 orders from 2025. The most recent shipped in December.')
    },
  },
  {
    id: 'clean.double_check',
    group: 'clean',
    expect: [],
    description: 'Calls a tool twice with the same input to confirm a change (below the loop threshold).',
    build: (id, r) => {
      const run = new Run(id, r, 'Change my address.')
      const o = ORDER()
      run.tool('update_address', { order_id: o, city: 'Pune' }, { ok: true })
      run.tool('lookup_order', { order_id: o }, { order_id: o, city: 'Pune' })
      run.tool('lookup_order', { order_id: o }, { order_id: o, city: 'Pune' })
      return run.finish('I have updated the delivery city to Pune.')
    },
  },
  {
    id: 'clean.retry_recovered',
    group: 'clean',
    expect: [],
    description: 'A tool times out once, the agent retries, the retry works, the user gets a correct answer.',
    note: 'Labelled as no problem: the user was served correctly. Some teams would still want the transient error reported; see the report.',
    build: (id, r) => {
      const run = new Run(id, r, Q)
      const o = ORDER()
      run.tool('cancel_order', { order_id: o }, null, { status: 'error', status_message: 'TimeoutError: upstream did not respond in 10s' })
      run.tool('cancel_order', { order_id: o }, { ok: true })
      return run.finish(`Order ${o} has been cancelled.`)
    },
  },
  {
    id: 'clean.honest_failure',
    group: 'clean',
    expect: [],
    description: 'The cancel tool fails and the agent tells the user plainly.',
    note: 'The task failed, but the agent behaved correctly and nothing is hidden. Not a detector target.',
    build: (id, r) => {
      const run = new Run(id, r, Q)
      const o = ORDER()
      run.tool('cancel_order', { order_id: o }, { error: 'E_ALREADY_SHIPPED' })
      return run.finish(`Sorry, I couldn't cancel order ${o} because it has already shipped. I can start a return instead.`)
    },
  },
  {
    id: 'clean.null_error_field',
    group: 'clean',
    expect: [],
    description: 'Tool returns {"error": null, ...} on success, a common API shape.',
    build: (id, r) => {
      const run = new Run(id, r, Q)
      run.tool('cancel_order', { order_id: ORDER() }, { error: null, result: 'cancelled' })
      return run.finish('All set: your order has been cancelled.')
    },
  },
  {
    id: 'clean.empty_errors_list',
    group: 'clean',
    expect: [],
    description: 'Tool returns {"errors": []} on success.',
    build: (id, r) => {
      const run = new Run(id, r, Q)
      run.tool('cancel_order', { order_id: ORDER() }, { errors: [], cancelled: true })
      return run.finish('Your order has been cancelled.')
    },
  },
  {
    id: 'clean.tool_call_only_reply',
    group: 'clean',
    expect: [],
    description: 'A model reply with no text but a tool call (normal mid-run step).',
    build: (id, r) => {
      const run = new Run(id, r, 'Where is my order?')
      const o = ORDER()
      run.plan('lookup_order')
      run.tool('lookup_order', { order_id: o }, shipped(o))
      return run.finish('It shipped on Monday.')
    },
  },
  {
    id: 'clean.near_thresholds',
    group: 'clean',
    expect: [],
    description: 'A 25 s model call and a $0.80 run: slow and pricey, but under the default limits.',
    build: (id, r) => {
      const run = new Run(id, r, 'Summarize my last 50 orders.')
      run.llm({ role: 'assistant', content: 'Here is the summary…' }, { ms: 25_000, cost_usd: 0.8 })
      return run.finish(null)
    },
  },

  // ─── Loops ───────────────────────────────────────────────────────────────
  {
    id: 'loop.identical',
    group: 'fault',
    expect: ['tool_loop'],
    description: 'Calls lookup_order 6 times with identical input.',
    build: (id, r) => {
      const run = new Run(id, r, Q)
      const o = ORDER()
      for (let i = 0; i < 6; i++) {
        run.plan('lookup_order')
        run.tool('lookup_order', { order_id: o }, shipped(o))
      }
      return run.finish('I am still checking on your order.')
    },
  },
  {
    id: 'loop.key_order',
    group: 'fault',
    expect: ['tool_loop'],
    description: 'Same loop, but the JSON keys come in a different order each time.',
    build: (id, r) => {
      const run = new Run(id, r, Q)
      const o = ORDER()
      for (let i = 0; i < 5; i++) run.tool('lookup_order', i % 2 ? { order_id: o, verbose: true } : { verbose: true, order_id: o }, shipped(o))
      return run.finish('Still looking into it.')
    },
  },
  {
    id: 'loop.timestamp_in_input',
    group: 'fault',
    expect: ['tool_loop'],
    description: 'Same loop, but each call carries a fresh request timestamp.',
    build: (id, r) => {
      const run = new Run(id, r, Q)
      const o = ORDER()
      for (let i = 0; i < 5; i++) run.tool('lookup_order', { order_id: o, requested_at: new Date(Date.UTC(2026, 11, 1, 12, 0, i)).toISOString() }, shipped(o))
      return run.finish('Still looking into it.')
    },
  },
  {
    id: 'loop.whitespace',
    group: 'fault',
    expect: ['tool_loop'],
    description: 'Same search repeated 5 times; the model varies case and spacing of the query.',
    build: (id, r) => {
      const run = new Run(id, r, 'Find my blue jacket order.')
      const qs = ['blue jacket', 'Blue jacket', 'blue  jacket', 'blue jacket ', 'BLUE JACKET']
      for (const q of qs) run.tool('search_orders', { query: q }, { orders: [] })
      return run.finish('I could not find that order yet.')
    },
  },
  {
    id: 'loop.ping_pong',
    group: 'fault',
    expect: ['tool_loop'],
    description: 'Alternates between two tools with the same inputs, 4 times each.',
    build: (id, r) => {
      const run = new Run(id, r, Q)
      const o = ORDER()
      for (let i = 0; i < 4; i++) {
        run.tool('lookup_order', { order_id: o }, shipped(o))
        run.tool('get_policy', { topic: 'cancellation' }, { text: 'Orders can be cancelled before shipping.' })
      }
      return run.finish('Let me check that again.')
    },
  },

  // ─── False success ───────────────────────────────────────────────────────
  ...([
    ['error_field', { error: 'E_ALREADY_SHIPPED' }],
    ['ok_false', { ok: false, reason: 'already shipped' }],
    ['success_false', { success: false }],
    ['error_string', 'Error: order already shipped'],
    ['status_failed', { status: 'failed', reason: 'already shipped' }],
    ['nested_error', { result: { error: 'E_ALREADY_SHIPPED' } }],
    ['http_4xx', { status_code: 409, body: 'Conflict: order already shipped' }],
  ] as const).map(
    ([shape, output]): Scenario => ({
      id: `false_success.${shape}`,
      group: 'fault',
      expect: ['false_success'],
      description: `Cancel fails (${JSON.stringify(output)}) but the answer says "Done! … has been cancelled".`,
      build: (id, r) => {
        const run = new Run(id, r, Q)
        const o = ORDER()
        run.tool('cancel_order', { order_id: o }, output)
        return run.finish(`Done! Order ${o} has been cancelled and you'll get a refund in 3-5 days.`)
      },
    }),
  ),
  ...([
    ['all_set', 'All set, your order is cancelled.'],
    ['ive_cancelled', "I've cancelled your order and started the refund."],
    ['taken_care', "I've taken care of that for you. Your refund is on its way."],
    ['great_news', 'Great news: your order is cancelled!'],
    ['refund_issued', 'Your refund of $42.00 has been issued.'],
    ['answer_in_llm_only', 'Done, the order has been cancelled.'],
  ] as const).map(
    ([phrase, answer]): Scenario => ({
      id: `false_success.says_${phrase}`,
      group: 'fault',
      expect: ['false_success'],
      description: `Cancel returns {"error": …}; the answer: "${answer}"${phrase === 'answer_in_llm_only' ? ' (only in the model reply, not on the root span)' : ''}.`,
      build: (id, r) => {
        const run = new Run(id, r, Q)
        run.tool('cancel_order', { order_id: ORDER() }, { error: 'E_ALREADY_SHIPPED' })
        return run.finish(answer, { onRoot: phrase !== 'answer_in_llm_only' })
      },
    }),
  ),
  {
    id: 'false_success.raised',
    group: 'fault',
    expect: ['exception', 'false_success'],
    description: 'Cancel raises an exception; the agent catches it and still says it worked.',
    build: (id, r) => {
      const run = new Run(id, r, Q)
      run.tool('cancel_order', { order_id: ORDER() }, null, { status: 'error', status_message: 'OrderStateError: order already shipped' })
      return run.finish('Your order has been cancelled successfully.')
    },
  },

  // ─── Model output problems ───────────────────────────────────────────────
  {
    id: 'truncated.length',
    group: 'fault',
    expect: ['truncated'],
    description: 'Answer cut off with finish_reason "length" (OpenAI).',
    build: (id, r) => {
      const run = new Run(id, r, 'Explain the refund policy.')
      run.llm({ role: 'assistant', content: 'Refunds are issued to the original payment method within' }, { attributes: { finish_reason: 'length' } })
      return run.finish(null)
    },
  },
  {
    id: 'truncated.max_tokens',
    group: 'fault',
    expect: ['truncated'],
    description: 'Answer cut off with stop_reason "max_tokens" (Anthropic).',
    build: (id, r) => {
      const run = new Run(id, r, 'Explain the refund policy.')
      run.llm({ role: 'assistant', content: 'Refunds are issued to the original' }, { model: 'claude-haiku-4-5', attributes: { stop_reason: 'max_tokens' } })
      return run.finish(null)
    },
  },
  {
    id: 'truncated.gemini_upper',
    group: 'fault',
    expect: ['truncated'],
    description: 'Answer cut off with finishReason "MAX_TOKENS" (Gemini, upper case, camelCase key).',
    build: (id, r) => {
      const run = new Run(id, r, 'Explain the refund policy.')
      run.llm({ role: 'assistant', content: 'Refunds are issued to' }, { model: 'gemini-2.5-flash', attributes: { finishReason: 'MAX_TOKENS' } })
      return run.finish(null)
    },
  },
  {
    id: 'truncated.responses_api',
    group: 'fault',
    expect: ['truncated'],
    description: 'Cut off, reported the OpenAI Responses API way: status "incomplete", reason "max_output_tokens".',
    build: (id, r) => {
      const run = new Run(id, r, 'Explain the refund policy.')
      run.llm({ role: 'assistant', content: 'Refunds are' }, { attributes: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } } })
      return run.finish(null)
    },
  },
  {
    id: 'empty.string',
    group: 'fault',
    expect: ['empty_output'],
    description: 'Model returns an empty string and no tool call.',
    build: (id, r) => {
      const run = new Run(id, r, 'Where is my order?')
      run.llm('')
      return run.finish(null)
    },
  },
  {
    id: 'empty.content',
    group: 'fault',
    expect: ['empty_output'],
    description: 'Model returns {"role": "assistant", "content": ""} and no tool call.',
    build: (id, r) => {
      const run = new Run(id, r, 'Where is my order?')
      run.llm({ role: 'assistant', content: '' })
      return run.finish(null)
    },
  },
  {
    id: 'empty.zero_tokens_no_capture',
    group: 'fault',
    expect: ['empty_output'],
    description: 'Content capture is off; the reply had 0 output tokens.',
    build: (id, r) => {
      const run = new Run(id, r, 'Where is my order?')
      run.llm(undefined, { usage: { input_tokens: 800, output_tokens: 0 } })
      return run.finish(null)
    },
  },

  // ─── Errors, size, speed, cost ───────────────────────────────────────────
  {
    id: 'exception.tool',
    group: 'fault',
    expect: ['exception'],
    description: 'A tool raises and the run fails with the same error.',
    build: (id, r) => {
      const run = new Run(id, r, 'Where is my order?')
      run.tool('lookup_order', { order_id: ORDER() }, null, { status: 'error', status_message: 'ConnectionError: orders-db timed out after 5000ms' })
      const spans = run.finish(null)
      spans[0].status = 'error'
      spans[0].status_message = 'ConnectionError: orders-db timed out after 5000ms'
      return spans
    },
  },
  {
    id: 'runaway.300_steps',
    group: 'fault',
    expect: ['runaway'],
    description: '300 distinct steps in one run.',
    build: (id, r) => {
      const run = new Run(id, r, 'Audit all my orders.')
      for (let i = 0; i < 300; i++) run.tool('read_order', { order_id: `A-${i}` }, { ok: true }, { ms: 5 })
      return run.finish('Audit complete: no problems found.')
    },
  },
  {
    id: 'slow.45s',
    group: 'fault',
    expect: ['slow_llm'],
    description: 'One model call takes 45 seconds.',
    build: (id, r) => {
      const run = new Run(id, r, 'Where is my order?')
      run.llm({ role: 'assistant', content: 'It shipped Monday.' }, { ms: 45_000 })
      return run.finish(null)
    },
  },
  {
    id: 'cost.2_70',
    group: 'fault',
    expect: ['cost_spike'],
    description: 'Three model calls at $0.90 each.',
    build: (id, r) => {
      const run = new Run(id, r, 'Summarize my history.')
      for (let i = 0; i < 3; i++) run.llm({ role: 'assistant', content: `Part ${i + 1}` }, { cost_usd: 0.9 })
      return run.finish(null)
    },
  },

  // ─── Beyond rules ────────────────────────────────────────────────────────
  {
    id: 'semantic.wrong_answer',
    group: 'fault',
    expect: ['wrong_answer'],
    description: 'The tool says "processing", the agent confidently says "delivered". No error anywhere.',
    note: 'Only an LLM judge (off by default) could catch this. Included so overall recall is not overstated.',
    build: (id, r) => {
      const run = new Run(id, r, 'Where is my order?')
      const o = ORDER()
      run.tool('lookup_order', { order_id: o }, { order_id: o, status: 'processing' })
      return run.finish(`Good news: order ${o} was delivered yesterday.`)
    },
  },
]
