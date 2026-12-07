'use client'

import { useActionState } from 'react'
import { createApiKey, type ActionState } from '@/app/app/actions'
import { CodeBlock, CopyButton, FormMessage, Submit, Tabs } from './client'

export function snippets(appUrl: string, key: string) {
  return {
    python: `pip install agentdecode

from agentdecode import AgentDecode, observe

ad = AgentDecode(api_key="${key}", base_url="${appUrl}")

@observe(kind="tool")
def search_orders(order_id: str): ...

@observe(kind="agent")
def support_agent(message: str) -> str:
    order = search_orders("00048213")
    reply = client.chat.completions.create(...)   # wrap with ad.wrap_openai(client)
    return reply.choices[0].message.content

support_agent("Where is my order?")
ad.flush()`,
    typescript: `npm install @agentdecode/sdk

import { AgentDecode } from '@agentdecode/sdk'
import OpenAI from 'openai'

const ad = new AgentDecode({ apiKey: '${key}', baseUrl: '${appUrl}' })
const openai = ad.wrapOpenAI(new OpenAI())   // every LLM call becomes a span

export const supportAgent = ad.observe('support-agent', { kind: 'agent' }, async (message: string) => {
  const order = await ad.span('search_orders', { kind: 'tool', input: { orderId: '00048213' } }, () => lookup('00048213'))
  const res = await openai.chat.completions.create({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: message }] })
  return res.choices[0].message.content
})

await supportAgent('Where is my order?')
await ad.flush()`,
    otel: `# Already using OpenTelemetry, OpenLLMetry, OpenInference or the Vercel AI SDK?
# Point the OTLP exporter at AgentDecode. No SDK needed.
OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=${appUrl}/api/otlp/v1/traces
OTEL_EXPORTER_OTLP_TRACES_HEADERS="Authorization=Bearer ${key}"`,
    curl: `curl -X POST ${appUrl}/api/v1/traces \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '{"spans":[{"trace_id":"run-1","span_id":"root","name":"support-agent","kind":"agent",
       "start_time":"2026-12-07T10:00:00Z","end_time":"2026-12-07T10:00:01.2Z",
       "input":"Where is my order?","output":"It ships Thursday."}]}'`,
  }
}

export function SnippetTabs({ appUrl, apiKey }: { appUrl: string; apiKey: string }) {
  const s = snippets(appUrl, apiKey)
  return (
    <Tabs
      tabs={[
        { id: 'py', label: 'Python', content: <CodeBlock code={s.python} /> },
        { id: 'ts', label: 'TypeScript', content: <CodeBlock code={s.typescript} /> },
        { id: 'otel', label: 'OpenTelemetry', content: <CodeBlock code={s.otel} /> },
        { id: 'curl', label: 'cURL', content: <CodeBlock code={s.curl} /> },
      ]}
    />
  )
}

export function CreateKeyForm({ projectId, compact }: { projectId: string; compact?: boolean }) {
  const [state, action] = useActionState<ActionState, FormData>(createApiKey, undefined)
  return (
    <div className="space-y-3">
      <form action={action} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="projectId" value={projectId} />
        {!compact && (
          <div className="min-w-[200px] flex-1">
            <label className="label" htmlFor="key-name">Key name</label>
            <input className="input" id="key-name" name="name" placeholder="production" maxLength={60} />
          </div>
        )}
        <Submit className="btn-primary" pendingText="Creating…">
          Create API key
        </Submit>
      </form>
      {state?.secret ? <NewKey secret={state.secret} /> : <FormMessage state={state} />}
    </div>
  )
}

function NewKey({ secret }: { secret: string }) {
  return (
    <div className="rounded-lg border border-signal/50 bg-signal/10 p-3">
      <p className="text-sm font-medium">Copy this key now. It won&apos;t be shown again.</p>
      <div className="mt-2 flex items-center gap-2">
        <code className="flex-1 min-w-0 truncate rounded border border-line bg-panel px-2 py-1.5 font-mono text-xs select-all">{secret}</code>
        <CopyButton value={secret} />
      </div>
    </div>
  )
}

/** First-run panel: create a key, see the snippet with that key filled in. */
export function Onboarding({ projectId, appUrl, sampleAction }: { projectId: string; appUrl: string; sampleAction: React.ReactNode }) {
  const [state, action] = useActionState<ActionState, FormData>(createApiKey, undefined)
  const key = state?.secret ?? 'adk_your_api_key'
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
      <ol className="panel divide-y divide-line">
        <li className="p-5">
          <h2 className="font-medium"><span className="text-faint num mr-2">1</span>Create an API key</h2>
          <p className="text-sm text-muted mt-1">Your agent uses it to send traces to this project.</p>
          <form action={action} className="mt-3">
            <input type="hidden" name="projectId" value={projectId} />
            <input type="hidden" name="name" value="Default" />
            {!state?.secret && <Submit pendingText="Creating…">Create API key</Submit>}
          </form>
          {state?.secret && <div className="mt-3"><NewKey secret={state.secret} /></div>}
          {state?.error && <div className="mt-2"><FormMessage state={state} /></div>}
        </li>
        <li className="p-5">
          <h2 className="font-medium"><span className="text-faint num mr-2">2</span>Instrument your agent</h2>
          <p className="text-sm text-muted mt-1 mb-3">Pick your stack. Traces appear here within seconds of your first run.</p>
          <SnippetTabs appUrl={appUrl} apiKey={key} />
        </li>
      </ol>
      <aside className="panel p-5 h-fit">
        <h2 className="font-medium">Look around first</h2>
        <p className="text-sm text-muted mt-1 mb-4">Load 160 runs of a sample support agent, including loops, rate limits, truncated and empty answers.</p>
        {sampleAction}
      </aside>
    </div>
  )
}
