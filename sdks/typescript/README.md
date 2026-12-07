# @agentdecode/sdk

Trace AI agents and catch the failures they don't report: tool loops, empty and truncated answers, errors, slow calls and cost spikes. Zero dependencies, Node 18+ (also Bun and Deno).

```bash
npm install @agentdecode/sdk
export AGENTDECODE_API_KEY=adk_...
export AGENTDECODE_BASE_URL=https://your-agentdecode-host   # if self-hosting
```

```ts
import { AgentDecode } from '@agentdecode/sdk'
import OpenAI from 'openai'

const ad = new AgentDecode()
const openai = ad.wrapOpenAI(new OpenAI())       // or ad.wrapAnthropic(new Anthropic())

export const supportAgent = ad.observe('support-agent', { kind: 'agent' }, async (message: string) => {
  const order = await ad.span('lookup_order', { kind: 'tool', input: { id: '00048213' } }, () => lookup('00048213'))
  const res = await openai.chat.completions.create({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: message }] })
  return res.choices[0].message.content
})
```

- `ad.observe(name, opts, fn)` wraps a function. Arguments become the input and the resolved value the output.
- `ad.span(name, { kind, input, model, attributes }, (span) => …)` records a block. Use `span.setOutput()`, `setUsage({ inputTokens, outputTokens })`, `setModel()` and `setAttributes()`.
- `ad.trace({ name, traceId, userId, sessionId, tags }, fn)` starts a run with your own ids.
- `ad.updateTrace({ output })` sets fields on the current run, and `ad.score({ traceId, name, value })` attaches feedback.
- `new AgentDecode({ captureContent: false })` sends timings, status and token usage only, without inputs or outputs.

Spans nest automatically across `await` (AsyncLocalStorage), are batched, and are retried on 5xx and 429. In serverless functions, `await ad.flush()` before returning. Tracing never throws into your code. Without an API key, or with `enabled: false`, everything runs unchanged.
