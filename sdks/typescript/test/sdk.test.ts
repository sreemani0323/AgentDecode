import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AgentDecode, detectRelease } from '../src/index.ts'

function harness(extra: Record<string, unknown> = {}) {
  const bodies: any[] = []
  const fetch = (async (url: string, init: RequestInit) => {
    bodies.push({ url, ...JSON.parse(String(init.body)) })
    return new Response('{}', { status: 202 })
  }) as unknown as typeof globalThis.fetch
  const ad = new AgentDecode({ apiKey: 'adk_test', baseUrl: 'http://x', fetch, flushIntervalMs: 60_000, ...extra })
  const spans = () => bodies.flatMap((b) => b.spans ?? [])
  return { ad, bodies, spans }
}

test('nests spans and records input, output and errors', async () => {
  const { ad, spans } = harness()
  const tool = ad.observe('lookup', { kind: 'tool' }, async (id: string) => ({ id, status: 'shipped' }))
  const agent = ad.observe('agent', { kind: 'agent' }, async (q: string) => {
    await tool('42')
    await ad.span('fails', { kind: 'tool' }, () => {
      throw new Error('boom')
    }).catch(() => {})
    return `answer to ${q}`
  })
  assert.equal(await agent('hi'), 'answer to hi')
  await ad.shutdown()

  const s = spans()
  assert.equal(s.length, 3)
  const root = s.find((x: any) => x.name === 'agent')
  const child = s.find((x: any) => x.name === 'lookup')
  const failed = s.find((x: any) => x.name === 'fails')
  assert.equal(root.parent_span_id, null)
  assert.equal(child.parent_span_id, root.span_id)
  assert.equal(child.trace_id, root.trace_id)
  assert.deepEqual(child.output, { id: '42', status: 'shipped' })
  assert.equal(root.input, 'hi')
  assert.equal(failed.status, 'error')
  assert.match(failed.status_message, /boom/)
})

test('concurrent runs get separate traces', async () => {
  const { ad, spans } = harness()
  const run = ad.observe('run', { kind: 'agent' }, async (n: number) => {
    await new Promise((r) => setTimeout(r, 5 * n))
    await ad.span('step', {}, () => n)
  })
  await Promise.all([run(1), run(2), run(3)])
  await ad.shutdown()
  const roots = spans().filter((x: any) => x.name === 'run')
  assert.equal(new Set(roots.map((r: any) => r.trace_id)).size, 3)
  for (const step of spans().filter((x: any) => x.name === 'step')) {
    assert.ok(roots.some((r: any) => r.span_id === step.parent_span_id && r.trace_id === step.trace_id))
  }
})

test('trace() sends run metadata', async () => {
  const { ad, bodies } = harness()
  await ad.trace({ name: 'checkout', traceId: 'req-1', userId: 'u1', sessionId: 's1', tags: ['beta'] }, async () => {
    ad.updateTrace({ output: 'done' })
  })
  await ad.shutdown()
  const traces = bodies.flatMap((b) => b.traces ?? [])
  assert.equal(traces[0].trace_id, 'req-1')
  assert.equal(traces[0].user_id, 'u1')
  assert.equal(traces[0].output, 'done')
})

test('wrapOpenAI records model, messages, output and usage', async () => {
  const { ad, spans } = harness()
  const fake = {
    chat: {
      completions: {
        create: async (p: any) => ({
          model: 'gpt-4o-mini-2024-07-18',
          choices: [{ message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 12, completion_tokens: 3 },
          echo: p,
        }),
      },
    },
  }
  const client = ad.wrapOpenAI(fake)
  await client.chat.completions.create({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'hi' }] })
  await ad.shutdown()
  const [s] = spans()
  assert.equal(s.kind, 'llm')
  assert.equal(s.model, 'gpt-4o-mini-2024-07-18')
  assert.deepEqual(s.output, { role: 'assistant', content: 'Hello' })
  assert.deepEqual(s.usage, { input_tokens: 12, output_tokens: 3 })
  assert.equal(s.attributes.finish_reason, 'stop')
})

test('captureContent: false strips inputs and outputs', async () => {
  const { ad, spans } = harness({ captureContent: false })
  await ad.span('secret', { input: 'ssn 123' }, () => 'private')
  await ad.shutdown()
  assert.equal(spans()[0].input, undefined)
  assert.equal(spans()[0].output, undefined)
})

test('disabled client runs code unchanged and sends nothing', async () => {
  const { ad, bodies } = harness({ enabled: false })
  const out = await ad.span('x', {}, (span) => {
    span.setOutput('ignored').setUsage({ inputTokens: 1 })
    return 7
  })
  assert.equal(out, 7)
  await ad.flush()
  assert.equal(bodies.length, 0)
})

test('retries 5xx and gives up on 4xx', async () => {
  let calls = 0
  const errors: unknown[] = []
  const fetch = (async () => {
    calls++
    return new Response('nope', { status: calls === 1 ? 503 : 401 })
  }) as unknown as typeof globalThis.fetch
  const ad = new AgentDecode({ apiKey: 'adk_x', baseUrl: 'http://x', fetch, onError: (e) => errors.push(e) })
  await ad.span('a', {}, () => 1)
  await ad.shutdown()
  assert.equal(calls, 2)
  assert.equal(errors.length, 1)
})

test('sends the release with every batch, from the option or the environment', async () => {
  const { ad, bodies } = harness({ release: '1.4.0' })
  await ad.span('run', { kind: 'agent' }, () => 'ok')
  await ad.shutdown()
  assert.equal(bodies[0].release, '1.4.0')

  assert.equal(detectRelease({ AGENTDECODE_RELEASE: ' v2 ' }), 'v2')
  assert.equal(detectRelease({ VERCEL_GIT_COMMIT_SHA: '0123456789abcdef0123' }), '0123456789ab')
  assert.equal(detectRelease({}), undefined)
})
