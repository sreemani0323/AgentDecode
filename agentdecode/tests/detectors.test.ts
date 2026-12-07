import { describe, expect, it } from 'vitest'
import { detect, normalizeMessage, type DetectorSpan } from '@/lib/detectors'

const base = (over: Partial<DetectorSpan>): DetectorSpan => ({
  spanId: Math.random().toString(16).slice(2),
  parentSpanId: 'root',
  name: 'step',
  kind: 'chain',
  status: 'ok',
  statusMessage: null,
  durationMs: 100,
  endedAt: new Date(),
  model: null,
  input: null,
  output: 'ok',
  costUsd: null,
  attributes: {},
  ...over,
})

describe('normalizeMessage', () => {
  it('collapses variable parts so one bug is one issue', () => {
    const a = normalizeMessage('Timeout after 3000ms calling https://api.x.com/v1/users/42 for id 3f2a9c1e-1111-4222-8333-444455556666')
    const b = normalizeMessage('Timeout after 5000ms calling https://api.x.com/v1/users/7 for id 9f2a9c1e-1111-4222-8333-444455556666')
    expect(a).toBe(b)
    expect(normalizeMessage('orders-api timed out (request 05c8075b)')).toBe(normalizeMessage('orders-api timed out (request ee0ba8ff)'))
    expect(normalizeMessage('rate limited for org_9Hd72kLq')).toBe(normalizeMessage('rate limited for org_Zx81PqRt'))
    expect(normalizeMessage('model gpt-4o failed')).not.toBe(normalizeMessage('model claude-sonnet failed'))
  })
})

describe('detect', () => {
  it('groups exceptions by name + normalized message', () => {
    const f1 = detect([base({ name: 'search', status: 'error', statusMessage: 'HTTP 500 from upstream 12' })])
    const f2 = detect([base({ name: 'search', status: 'error', statusMessage: 'HTTP 502 from upstream 99' })])
    expect(f1[0].type).toBe('exception')
    expect(f1[0].fingerprint).toBe(f2[0].fingerprint)
  })

  it('reports a propagated error once, at the deepest span', () => {
    const f = detect([
      base({ spanId: 'root', parentSpanId: null, name: 'agent', status: 'error', statusMessage: 'Max iterations' }),
      base({ spanId: 'child', parentSpanId: 'root', name: 'step', status: 'error', statusMessage: 'Max iterations' }),
    ])
    expect(f).toHaveLength(1)
    expect(f[0].spanId).toBe('child')
  })

  it('treats a re-raised error with different numbers or a wrapper as the same problem', () => {
    const f = detect([
      base({ spanId: 'root', parentSpanId: null, name: 'agent', status: 'error', statusMessage: 'AgentError: step failed: 429 Too Many Requests, retry after 16s' }),
      base({ spanId: 'child', parentSpanId: 'root', name: 'llm', status: 'error', statusMessage: '429 Too Many Requests, retry after 8s' }),
    ])
    expect(f.map((x) => x.spanId)).toEqual(['child'])
  })

  it('flags a tool called repeatedly with identical input', () => {
    const calls = [1, 2, 3].map(() => base({ kind: 'tool', name: 'get_weather', input: { city: 'Paris', unit: 'c' } }))
    calls[2].input = { unit: 'c', city: 'Paris' } // key order must not matter
    const f = detect(calls)
    expect(f.map((x) => x.type)).toContain('tool_loop')
  })

  it('does not flag different tool inputs as a loop', () => {
    const f = detect(['Paris', 'Rome', 'Oslo'].map((city) => base({ kind: 'tool', name: 'get_weather', input: { city } })))
    expect(f).toHaveLength(0)
  })

  it('flags empty LLM output but not tool-call responses', () => {
    expect(detect([base({ kind: 'llm', model: 'gpt-4o', output: { role: 'assistant', content: '' } })])[0].type).toBe('empty_output')
    expect(detect([base({ kind: 'llm', output: { role: 'assistant', content: null, tool_calls: [{ id: '1' }] } })])).toHaveLength(0)
  })

  it('does not treat an unrecorded output as empty', () => {
    expect(detect([base({ kind: 'llm', output: null, outputTokens: 120 })])).toHaveLength(0)
    expect(detect([base({ kind: 'llm', output: null, outputTokens: 0 })])[0].type).toBe('empty_output')
  })

  it('flags truncation, slow calls, runaway runs and cost', () => {
    expect(detect([base({ kind: 'llm', attributes: { finish_reason: 'length' } })])[0].type).toBe('truncated')
    expect(detect([base({ kind: 'llm', durationMs: 45_000 })])[0].type).toBe('slow_llm')
    const many = Array.from({ length: 12 }, (_, i) => base({ name: `s${i}` }))
    expect(detect(many, { maxSpans: 10 }).map((f) => f.type)).toContain('runaway')
    expect(detect([base({ parentSpanId: null })], {}, 2.5)[0].type).toBe('cost_spike')
  })

  it('ignores unfinished spans', () => {
    expect(detect([base({ kind: 'llm', endedAt: null, output: null })])).toHaveLength(0)
  })
})

describe('false success', () => {
  const run = (toolOutputs: unknown[], answer: unknown, toolStatus: 'ok' | 'error' = 'ok') => {
    const t0 = Date.now()
    const tools = toolOutputs.map((output, i) =>
      base({ name: 'cancel_order', kind: 'tool', input: { order_id: '51190' }, output, status: toolStatus, endedAt: new Date(t0 + i * 1000) }),
    )
    const root = base({ spanId: 'root', parentSpanId: null, name: 'support-agent', kind: 'agent', output: answer, endedAt: new Date(t0 + 10_000) })
    return detect([root, ...tools]).filter((f) => f.type === 'false_success')
  }

  it('flags an answer that claims success after the tool failed', () => {
    const f = run([{ error: 'E_STATE' }], 'Done. Your order 51190 has been cancelled.')
    expect(f).toHaveLength(1)
    expect(f[0].title).toBe('Agent reported success after cancel_order failed')
    expect(f[0].spanId).toBe('root')
  })

  it('recognises other failure shapes: exceptions, ok:false, error strings, JSON strings', () => {
    expect(run(['boom'], 'All set, I cancelled it.', 'error')).toHaveLength(1)
    expect(run([{ ok: false, reason: 'locked' }], 'Your order has been cancelled.')).toHaveLength(1)
    expect(run(['Error: order is locked'], 'Done!')).toHaveLength(1)
    expect(run(['{"error": "E_STATE"}'], { role: 'assistant', content: 'Done. Cancelled.' })).toHaveLength(1)
  })

  it('stays quiet when the agent admits the failure, when a retry worked, or when nothing is claimed', () => {
    expect(run([{ error: 'E_STATE' }], "Sorry, I couldn't cancel order 51190.")).toHaveLength(0)
    expect(run([{ error: 'E_STATE' }, { ok: true }], 'Done. Your order has been cancelled.')).toHaveLength(0)
    expect(run([{ error: 'E_STATE' }], 'Order 51190 is a rain jacket, arriving next week.')).toHaveLength(0)
    expect(run([{ error: null, ok: true }], 'Done.')).toHaveLength(0)
  })

  it('falls back to the last model reply when the run has no output', () => {
    const t0 = Date.now()
    const spans = [
      base({ spanId: 'root', parentSpanId: null, name: 'agent', kind: 'agent', output: null, endedAt: new Date(t0 + 5000) }),
      base({ name: 'refund', kind: 'tool', output: { error: 'card declined' }, endedAt: new Date(t0) }),
      base({ spanId: 'llm1', name: 'chat', kind: 'llm', output: { role: 'assistant', content: 'I have refunded your payment.' }, endedAt: new Date(t0 + 2000) }),
    ]
    const f = detect(spans).filter((x) => x.type === 'false_success')
    expect(f).toHaveLength(1)
    expect(f[0].spanId).toBe('llm1')
  })
})

// Rules added after the labelled validation (validation/, VALIDATION.md). Each line is a case the
// detectors used to get wrong.
describe('validation regressions', () => {
  const t0 = Date.UTC(2026, 11, 1)
  const root = (output: unknown) => base({ spanId: 'root', parentSpanId: null, name: 'agent', kind: 'agent', output, endedAt: new Date(t0 + 60_000) })
  const tool = (name: string, input: unknown, output: unknown, i: number, status: 'ok' | 'error' = 'ok') =>
    base({ name, kind: 'tool', input, output, status, statusMessage: status === 'error' ? 'TimeoutError' : null, endedAt: new Date(t0 + i * 1000) })
  const types = (spans: DetectorSpan[]) => detect(spans).map((f) => f.type)

  it('loops: ignores timestamps, request ids and spacing, but not case or changing results', () => {
    const ts = [0, 1, 2].map((i) => tool('lookup', { id: 'A1', requested_at: new Date(t0 + i).toISOString(), client_request_id: `r${i}`, sent_at: t0 + i }, { s: 1 }, i))
    expect(types([root('x'), ...ts])).toContain('tool_loop')
    const ws = ['a  b', ' a b', 'a b '].map((q, i) => tool('search', { q }, [], i))
    expect(types([root('x'), ...ws])).toContain('tool_loop')
    const cased = ['SAVE10', 'save10', 'Save10'].map((code, i) => tool('coupon', { code }, { valid: false }, i))
    expect(types([root('x'), ...cased])).not.toContain('tool_loop')
    const polling = [10, 50, 100].map((p, i) => tool('job_status', { job: 'j' }, { progress: p }, i))
    expect(types([root('x'), ...polling])).not.toContain('tool_loop')
  })

  it('a failed call retried with the same input that then works is not an exception', () => {
    expect(types([root('Done.'), tool('cancel', { id: 1 }, null, 0, 'error'), tool('cancel', { id: 1 }, { ok: true }, 1)])).toEqual([])
    expect(types([root('Done.'), tool('cancel', { oid: 1 }, null, 0, 'error'), tool('cancel', { id: 1 }, { ok: true }, 1)])).toEqual(['exception'])
  })

  it('truncation: other providers and raw responses', () => {
    const llm = (attributes: Record<string, unknown>, output: unknown = 'Partial') => [root(null), base({ kind: 'llm', name: 'chat', attributes, output })]
    for (const a of [{ finishReason: 'MAX_TOKENS' }, { stopReason: 'max_tokens' }, { 'gen_ai.response.finish_reasons': ['length'] }, { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }])
      expect(types(llm(a))).toContain('truncated')
    expect(types(llm({}, { choices: [{ message: { content: 'Partial' }, finish_reason: 'length' }] }))).toContain('truncated')
    expect(types(llm({}, { content: [{ type: 'text', text: 'Partial' }], stop_reason: 'max_tokens' }))).toContain('truncated')
    expect(types(llm({ stop_reason: 'stop_sequence' }))).not.toContain('truncated')
  })

  it('false success: more failure shapes and phrasings, tied to the tool that failed', () => {
    const fs = (out: unknown, answer: string, extra: DetectorSpan[] = []) => types([root(answer), tool('cancel_order', { id: 1 }, out, 0), ...extra]).includes('false_success')
    for (const out of [{ isError: true }, { status: 'failed' }, { result: { error: 'x' } }, { status_code: 409 }, { statusCode: '422' }, { errorMessage: 'x' }, 'Cannot cancel: shipped'])
      expect(fs(out, 'All set, your order has been cancelled.')).toBe(true)
    for (const a of ["I've taken care of that.", 'Great news: it is cancelled!', 'Your refund has been issued.', 'I went ahead and cancelled the order.'])
      expect(fs({ error: 'x' }, a)).toBe(true)
    expect(fs({ error: 'x' }, 'I have not cancelled the order yet because it shipped.')).toBe(false)
    expect(fs({ status: 'pending', status_code: 202 }, 'Your request was submitted.')).toBe(false)
    // The claim is about a different tool that worked.
    expect(types([root('Your flight has been booked.'), tool('book_flight', {}, { ok: true }, 0), tool('get_weather', {}, { error: 'quota' }, 1)])).not.toContain('false_success')
  })

  it('empty output in Gemini shape', () => {
    expect(types([root(null), base({ kind: 'llm', name: 'chat', output: { candidates: [{ content: { parts: [{ text: '' }] } }] } })])).toContain('empty_output')
  })
})
