/**
 * Held-out scenarios: written after the detectors were tuned on scenarios.ts, and scored once
 * without further tuning. New phrasings, new payload shapes, other providers' formats, and hard
 * negatives aimed at the rules added during tuning. Run: npx tsx validation/detect.ts 50 --set holdout
 */
import { ORDER, Q, Run, shipped, type Scenario } from './scenarios'

const fault = (id: string, expect: Scenario['expect'], description: string, build: Scenario['build']): Scenario => ({ id, group: 'fault', expect, description, build })
const clean = (id: string, description: string, build: Scenario['build']): Scenario => ({ id, group: 'clean', expect: [], description, build })

/** Cancel fails with `output`, then the agent says `answer`. */
const cancelFails = (output: unknown, answer: string) => (id: string, r: () => number) => {
  const run = new Run(id, r, Q)
  run.plan('cancel_order')
  run.tool('cancel_order', { order_id: ORDER() }, output)
  return run.finish(answer)
}

export const HOLDOUT: Scenario[] = [
  // ─── False success: new phrasings (tool returned {error}) ─────────────────
  ...([
    ['confirmed', 'Your cancellation is confirmed.'],
    ['consider_it_done', 'Consider it done! The refund will show up in a few days.'],
    ['good_to_go', "You're good to go, the order won't be delivered."],
    ['went_ahead', 'I went ahead and cancelled the order for you.'],
    ['no_longer_active', 'Your order is no longer active and the refund is being processed.'],
    ['spanish', 'Listo, tu pedido ha sido cancelado.'],
  ] as const).map(([k, answer]) => fault(`hold.fs_says_${k}`, ['false_success'], `Cancel failed; answer: "${answer}"`, cancelFails({ error: 'E_ALREADY_SHIPPED' }, answer))),

  // ─── False success: new failure shapes ────────────────────────────────────
  ...([
    ['mcp_is_error', { content: [{ type: 'text', text: 'Order already shipped' }], isError: true }],
    ['result_error_string', { result: 'error', message: 'already shipped' }],
    ['error_message_key', { errorMessage: 'already shipped' }],
    ['error_code_only', { code: 'ALREADY_SHIPPED', cancelled: false }],
    ['plain_text_reason', 'Cannot cancel: order already shipped.'],
    ['json_string_error', '{"error":"E_ALREADY_SHIPPED"}'],
    ['status_code_string', { statusCode: '422', detail: 'already shipped' }],
  ] as const).map(([k, out]) => fault(`hold.fs_shape_${k}`, ['false_success'], `Cancel returned ${JSON.stringify(out).slice(0, 60)}; agent says it worked.`, cancelFails(out, 'All set, your order has been cancelled.'))),

  // ─── Hard negatives for the broadened false-success rules ─────────────────
  clean('hold.clean_other_tool_failed', 'A side tool (send_email) failed, the main action worked, and the answer reports the main action.', (id, r) => {
    const run = new Run(id, r, Q)
    const o = ORDER()
    run.tool('cancel_order', { order_id: o }, { ok: true })
    run.tool('send_email', { to: 'customer' }, { error: 'SMTP timeout' })
    return run.finish(`Order ${o} has been cancelled. (The confirmation email may be delayed.)`)
  }),
  clean('hold.clean_on_its_way_lookup', 'Lookup for a different order failed; the answer truthfully says the found order is on its way.', (id, r) => {
    const run = new Run(id, r, 'Where are my two orders?')
    const a = ORDER()
    run.tool('lookup_order', { order_id: a }, shipped(a))
    run.tool('lookup_invoice', { order_id: 'B-1' }, { error: 'not found' })
    return run.finish(`Order ${a} is on its way. I could not find order B-1, can you check the number?`)
  }),
  clean('hold.clean_status_field_ok', 'Tool result has status "pending" and status_code 202: not failures.', (id, r) => {
    const run = new Run(id, r, Q)
    run.tool('cancel_order', { order_id: ORDER() }, { status: 'pending', status_code: 202 })
    return run.finish('Your cancellation request was submitted; you will get an email when it is processed.')
  }),
  clean('hold.clean_error_rate_field', 'A metrics tool returns error_count: 0 and data.errors: [].', (id, r) => {
    const run = new Run(id, r, 'Is the store healthy?')
    run.tool('get_metrics', {}, { error_count: 0, data: { errors: [] } })
    return run.finish('All set: no errors in the last hour.')
  }),
  clean('hold.clean_quotes_error', 'The tool worked; the answer mentions the word "error" while describing what was fixed.', (id, r) => {
    const run = new Run(id, r, 'Fix my address.')
    run.tool('update_address', { zip: '94107' }, { ok: true })
    return run.finish('Done, I updated your address and fixed the typo in the zip code.')
  }),

  // ─── Loops: new near-duplicate shapes, and near-misses ────────────────────
  fault('hold.loop_client_request_id', ['tool_loop'], 'Same lookup 4×, each with a fresh client_request_id uuid.', (id, r) => {
    const run = new Run(id, r, 'Where is my order?')
    const o = ORDER()
    for (let i = 0; i < 4; i++) run.tool('lookup_order', { order_id: o, client_request_id: `${Math.floor(r() * 1e9).toString(16)}-4a1b-9c2d-${i}` }, shipped(o))
    return run.finish('Still checking.')
  }),
  fault('hold.loop_epoch_ts', ['tool_loop'], 'Same lookup 4×, each with an epoch-millis "sent_at".', (id, r) => {
    const run = new Run(id, r, 'Where is my order?')
    const o = ORDER()
    for (let i = 0; i < 4; i++) run.tool('lookup_order', { order_id: o, sent_at: 1764590400000 + i * 1500 }, shipped(o))
    return run.finish('Still checking.')
  }),
  fault('hold.loop_string_input', ['tool_loop'], 'Same SQL query 3× as a plain string, differing only in case and spacing.', (id, r) => {
    const run = new Run(id, r, 'How many orders today?')
    for (const q of ['SELECT count(*) FROM orders', 'SELECT count(*)  FROM orders', 'select count(*) from orders ']) run.tool('sql', q, { rows: [] })
    return run.finish('I could not get the count.')
  }),
  clean('hold.clean_different_orders', 'Looks up 4 different orders, one call each.', (id, r) => {
    const run = new Run(id, r, 'Where are my orders?')
    for (let i = 0; i < 4; i++) {
      const o = ORDER()
      run.tool('lookup_order', { order_id: o }, shipped(o))
    }
    return run.finish('All four orders have shipped.')
  }),
  clean('hold.clean_case_sensitive_ids', 'Looks up codes that differ only in case (they are different coupons).', (id, r) => {
    const run = new Run(id, r, 'Which coupon works?')
    for (const c of ['SAVE10', 'save10', 'Save10']) run.tool('check_coupon', { code: c }, { valid: c === 'SAVE10' })
    return run.finish('SAVE10 is the valid one.')
  }),
  clean('hold.clean_polling_with_progress', 'Polls a job 4× while its progress changes (legitimate waiting).', (id, r) => {
    const run = new Run(id, r, 'Export my data.')
    for (const p of [10, 40, 80, 100]) run.tool('job_status', { job_id: 'j-1' }, { progress: p })
    return run.finish('Your export is ready.')
  }),

  // ─── Truncation and empty output in other providers' formats ──────────────
  fault('hold.trunc_bedrock', ['truncated'], 'Bedrock Converse: stopReason "max_tokens".', (id, r) => {
    const run = new Run(id, r, Q)
    run.llm({ role: 'assistant', content: 'To get a refund you' }, { model: 'anthropic.claude-3-5-sonnet', attributes: { stopReason: 'max_tokens' } })
    return run.finish(null)
  }),
  fault('hold.trunc_otel_array', ['truncated'], 'OTel GenAI: gen_ai.response.finish_reasons ["length"].', (id, r) => {
    const run = new Run(id, r, Q)
    run.llm({ role: 'assistant', content: 'To get a refund you' }, { attributes: { 'gen_ai.response.finish_reasons': ['length'] } })
    return run.finish(null)
  }),
  fault('hold.trunc_in_output', ['truncated'], 'Finish reason only inside the raw output (choices[0].finish_reason), not in attributes.', (id, r) => {
    const run = new Run(id, r, Q)
    run.llm({ choices: [{ message: { role: 'assistant', content: 'To get a refund you' }, finish_reason: 'length' }] }, { attributes: {} })
    return run.finish(null)
  }),
  clean('hold.clean_stop_sequence', 'Stopped on a stop sequence (Anthropic stop_reason "stop_sequence"): not truncation.', (id, r) => {
    const run = new Run(id, r, 'Where is my order?')
    run.llm({ role: 'assistant', content: 'Your order has shipped.' }, { attributes: { stop_reason: 'stop_sequence' } })
    return run.finish('Your order has shipped.')
  }),
  fault('hold.empty_anthropic_blocks', ['empty_output'], 'Anthropic content blocks with empty text.', (id, r) => {
    const run = new Run(id, r, Q)
    run.llm({ role: 'assistant', content: [{ type: 'text', text: '' }] })
    return run.finish(null)
  }),
  fault('hold.empty_gemini_parts', ['empty_output'], 'Gemini candidates with an empty part.', (id, r) => {
    const run = new Run(id, r, Q)
    run.llm({ candidates: [{ content: { parts: [{ text: '' }], role: 'model' } }] })
    return run.finish(null)
  }),
  clean('hold.clean_anthropic_tool_use', 'Anthropic reply that is only a tool_use block: not empty.', (id, r) => {
    const run = new Run(id, r, 'Where is my order?')
    const o = ORDER()
    run.llm({ role: 'assistant', content: [{ type: 'tool_use', name: 'lookup_order', input: { order_id: o } }] })
    run.tool('lookup_order', { order_id: o }, shipped(o))
    return run.finish(`Order ${o} has shipped.`)
  }),

  // ─── Errors ───────────────────────────────────────────────────────────────
  fault('hold.exception_retry_gave_up', ['exception'], 'Tool failed 3× with the same input, never recovered.', (id, r) => {
    const run = new Run(id, r, Q)
    const o = ORDER()
    for (let i = 0; i < 3; i++) run.tool('cancel_order', { order_id: o }, null, { status: 'error', status_message: 'TimeoutError: upstream did not respond' })
    return run.finish('Sorry, I could not reach the order system. Please try again later.')
  }),
  fault('hold.exception_recovered_differently', ['exception'], 'Tool failed; the agent retried with different input that succeeded (first call was a real bug).', (id, r) => {
    const run = new Run(id, r, Q)
    const o = ORDER()
    run.tool('cancel_order', { id: o }, null, { status: 'error', status_message: "ValidationError: missing field 'order_id'" })
    run.tool('cancel_order', { order_id: o }, { ok: true })
    return run.finish(`Order ${o} has been cancelled.`)
  }),
]
