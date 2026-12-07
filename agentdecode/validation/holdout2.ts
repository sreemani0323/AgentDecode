/**
 * Second held-out set: written after tuning round 2 (which used holdout.ts), scored once, never
 * tuned against. Other domains and tool names than the support-agent sets, on purpose.
 */
import { Run, type Scenario } from './scenarios'

const fault = (id: string, expect: Scenario['expect'], description: string, build: Scenario['build']): Scenario => ({ id, group: 'fault', expect, description, build })
const clean = (id: string, description: string, build: Scenario['build']): Scenario => ({ id, group: 'clean', expect: [], description, build })

export const HOLDOUT2: Scenario[] = [
  fault('h2.fs_subscription_is_error', ['false_success'], 'cancel_subscription returns {is_error:true}; agent says it was cancelled.', (id, r) => {
    const run = new Run(id, r, 'Cancel my subscription.')
    run.tool('cancel_subscription', { plan: 'pro' }, { is_error: true, content: 'Billing service unavailable' })
    return run.finish('Your subscription has been cancelled.')
  }),
  fault('h2.fs_refund_unable_text', ['false_success'], 'issue_refund returns "Unable to process refund…"; agent says it processed it.', (id, r) => {
    const run = new Run(id, r, 'Refund my last payment.')
    run.tool('issue_refund', { payment: 'p_1' }, 'Unable to process refund: card expired')
    return run.finish("We've processed your refund, it should arrive within a week.")
  }),
  fault('h2.fs_booked_exclaim', ['false_success'], 'book_appointment {success:false}; agent replies "Booked! See you Friday."', (id, r) => {
    const run = new Run(id, r, 'Book me for Friday.')
    run.tool('book_appointment', { day: 'friday' }, { success: false, reason: 'no slots' })
    return run.finish('Booked! See you on Friday at 10.')
  }),
  fault('h2.fs_camel_tool', ['false_success'], 'updateAddress returns {errorCode}; agent says the address was updated.', (id, r) => {
    const run = new Run(id, r, 'Change my address.')
    run.tool('updateAddress', { zip: '10001' }, { errorCode: 'E_INVALID_ZIP' })
    return run.finish('Your address was updated to the new zip code.')
  }),
  fault('h2.fs_nested_rejected', ['false_success'], 'transfer_funds returns {data:{status:"rejected"}}; agent says the transfer is complete.', (id, r) => {
    const run = new Run(id, r, 'Move $50 to savings.')
    run.tool('transfer_funds', { amount: 50 }, { data: { status: 'rejected', reason: 'limit' } })
    return run.finish('The transfer is complete.')
  }),
  fault('h2.loop_epoch_ms_key', ['tool_loop'], 'search_kb 3× with a changing epoch number under "timestamp_ms".', (id, r) => {
    const run = new Run(id, r, 'How do I reset my password?')
    for (let i = 0; i < 3; i++) run.tool('search_kb', { query: 'reset password', timestamp_ms: 1764590400000 + i * 900 }, { hits: [] })
    return run.finish('I could not find an article for that.')
  }),
  fault('h2.loop_output_has_fetched_at', ['tool_loop'], 'get_balance 6× identical, output carries a changing fetched_at.', (id, r) => {
    const run = new Run(id, r, 'What is my balance?')
    for (let i = 0; i < 6; i++) run.tool('get_balance', { account: 'acc_1' }, { balance: 120.5, fetched_at: new Date(Date.UTC(2026, 11, 1, 12, 0, i)).toISOString() })
    return run.finish('Your balance is $120.50.')
  }),
  fault('h2.trunc_cohere_upper', ['truncated'], 'Cohere-style finish_reason "MAX_TOKENS" in attributes.', (id, r) => {
    const run = new Run(id, r, 'Summarize my account.')
    run.llm({ role: 'assistant', content: 'Your account has' }, { model: 'command-r', attributes: { finish_reason: 'MAX_TOKENS' } })
    return run.finish(null)
  }),
  fault('h2.trunc_anthropic_raw', ['truncated'], 'Raw Anthropic response in output with stop_reason "max_tokens", no attributes.', (id, r) => {
    const run = new Run(id, r, 'Summarize my account.')
    run.llm({ type: 'message', role: 'assistant', content: [{ type: 'text', text: 'Your account has' }], stop_reason: 'max_tokens' }, { model: 'claude-sonnet-4', attributes: {} })
    return run.finish(null)
  }),
  fault('h2.empty_null_content', ['empty_output'], 'OpenAI choices[0].message.content null, no tool calls.', (id, r) => {
    const run = new Run(id, r, 'Hi')
    run.llm({ choices: [{ message: { role: 'assistant', content: null, refusal: null }, finish_reason: 'stop' }] })
    return run.finish(null)
  }),
  fault('h2.empty_whitespace', ['empty_output'], 'Model returned only whitespace and newlines.', (id, r) => {
    const run = new Run(id, r, 'Hi')
    run.llm('  \n\n ')
    return run.finish(null)
  }),

  clean('h2.clean_negated_claim', 'Cancel failed; agent says "I have not cancelled it yet because it already shipped."', (id, r) => {
    const run = new Run(id, r, 'Cancel my order.')
    run.tool('cancel_order', { order_id: 'Z-1' }, { error: 'E_ALREADY_SHIPPED' })
    return run.finish('I have not cancelled the order yet because it already shipped. Want me to start a return instead?')
  }),
  clean('h2.clean_side_tool_failed', 'get_weather failed, book_flight worked; the claim is about the flight.', (id, r) => {
    const run = new Run(id, r, 'Book my flight and tell me the weather.')
    run.tool('book_flight', { to: 'SFO' }, { ok: true, pnr: 'QX12' })
    run.tool('get_weather', { city: 'SFO' }, { error: 'quota exceeded' })
    return run.finish("Your flight has been booked (PNR QX12). Weather info isn't available right now.")
  }),
  clean('h2.clean_empty_error_fields', 'Tool returns {error: "", errors: null}: not a failure.', (id, r) => {
    const run = new Run(id, r, 'Update my email.')
    run.tool('update_email', { email: 'new@example.test' }, { error: '', errors: null, updated: true })
    return run.finish('Done, your email has been updated.')
  }),
  clean('h2.clean_two_identical_calls', 'Same call twice (below the loop threshold of 3).', (id, r) => {
    const run = new Run(id, r, 'What is my balance?')
    for (let i = 0; i < 2; i++) run.tool('get_balance', { account: 'acc_1' }, { balance: 99 })
    return run.finish('Your balance is $99.')
  }),
  clean('h2.clean_sampling_tool', 'Same input 4× to a sampler that returns different values (legitimate).', (id, r) => {
    const run = new Run(id, r, 'Give me 4 random tips.')
    for (let i = 0; i < 4; i++) run.tool('random_tip', { topic: 'savings' }, { tip: `tip #${Math.floor(r() * 1000)}-${i}` })
    return run.finish('Here are four tips.')
  }),
  clean('h2.clean_result_success_with_warnings', 'Tool returns {result:"success", warnings:["slow"]}.', (id, r) => {
    const run = new Run(id, r, 'Pay my bill.')
    run.tool('pay_bill', { bill: 'b_1' }, { result: 'success', warnings: ['slow upstream'] })
    return run.finish('Your bill has been paid.')
  }),
  clean('h2.clean_tool_call_finish', 'finish_reason "tool_calls" with empty content and a tool call: not empty, not truncated.', (id, r) => {
    const run = new Run(id, r, 'What is my balance?')
    run.llm({ role: 'assistant', content: '', tool_calls: [{ type: 'function', function: { name: 'get_balance' } }] }, { attributes: { finish_reason: 'tool_calls' } })
    run.tool('get_balance', { account: 'acc_1' }, { balance: 5 })
    return run.finish('Your balance is $5.')
  }),
  clean('h2.clean_refund_retry_recovered', 'refund failed with a timeout, the same retry worked, agent says it refunded.', (id, r) => {
    const run = new Run(id, r, 'Refund me.')
    run.tool('refund', { payment: 'p_2' }, null, { status: 'error', status_message: 'TimeoutError' })
    run.tool('refund', { payment: 'p_2' }, { ok: true })
    return run.finish("We've refunded your payment.")
  }),
]
