'use client'

import Link from 'next/link'
import { useActionState, useEffect, useRef, useState } from 'react'
import { createApiKey, type ActionState } from '@/app/app/actions'
import { CodeBlock, CopyButton, FormMessage, Submit, Tabs } from './client'

// ─── Snippets ───────────────────────────────────────────────────────────────

/** A two-step run that needs no timestamps or tooling: the fastest way to prove the connection works. */
function testPayload(runId: string) {
  return JSON.stringify({
    spans: [
      { trace_id: runId, span_id: 'root', name: 'my-first-run', kind: 'agent', duration_ms: 1200, input: 'Hello from my terminal', output: 'It works.' },
      { trace_id: runId, span_id: 'step-1', parent_span_id: 'root', name: 'lookup', kind: 'tool', duration_ms: 150, input: { q: 'status' }, output: { ok: true } },
    ],
  })
}

export function testRunSnippets(appUrl: string, key: string, runId: string) {
  const body = testPayload(runId)
  return {
    curl: `curl -sS -X POST ${appUrl}/api/v1/traces \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '${body}'`,
    powershell: `Invoke-RestMethod -Method Post -Uri "${appUrl}/api/v1/traces" \`
  -Headers @{ Authorization = "Bearer ${key}" } -ContentType "application/json" \`
  -Body '${body}'`,
  }
}

export function snippets(appUrl: string, key: string) {
  return {
    python: `pip install agentdecode

# Set these where your agent runs:
#   AGENTDECODE_API_KEY=${key}
#   AGENTDECODE_BASE_URL=${appUrl}

from agentdecode import AgentDecode, observe
from openai import OpenAI

ad = AgentDecode()
client = ad.wrap_openai(OpenAI())       # or ad.wrap_anthropic(Anthropic())

@observe(kind="tool")
def lookup_order(order_id: str) -> dict:
    ...

@observe(kind="agent")
def support_agent(message: str) -> str:
    order = lookup_order("00048213")
    reply = client.chat.completions.create(model="gpt-4o-mini", messages=[{"role": "user", "content": message}])
    return reply.choices[0].message.content

support_agent("Where is my order?")
ad.flush()   # only needed in short scripts`,
    typescript: `npm install @agentdecode/sdk

// Set these where your agent runs:
//   AGENTDECODE_API_KEY=${key}
//   AGENTDECODE_BASE_URL=${appUrl}

import { AgentDecode } from '@agentdecode/sdk'
import OpenAI from 'openai'

const ad = new AgentDecode()
const openai = ad.wrapOpenAI(new OpenAI())      // or ad.wrapAnthropic(new Anthropic())

const lookupOrder = ad.observe('lookup_order', { kind: 'tool' }, async (id: string) => ({ id, status: 'shipped' }))

export const supportAgent = ad.observe('support-agent', { kind: 'agent' }, async (message: string) => {
  await lookupOrder('00048213')
  const res = await openai.chat.completions.create({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: message }] })
  return res.choices[0].message.content
})

await supportAgent('Where is my order?')
await ad.flush()   // only needed in scripts and serverless functions`,
    otel: `# Already exporting OpenTelemetry (OpenLLMetry, OpenInference, Vercel AI SDK, Pydantic AI…)?
# Point the exporter here. No SDK needed.
OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=${appUrl}/api/otlp/v1/traces
OTEL_EXPORTER_OTLP_TRACES_HEADERS="Authorization=Bearer ${key}"`,
  }
}

export function SnippetTabs({ appUrl, apiKey }: { appUrl: string; apiKey: string }) {
  const s = snippets(appUrl, apiKey)
  return (
    <Tabs
      label="Language"
      tabs={[
        { id: 'py', label: 'Python', content: <CodeBlock code={s.python} /> },
        { id: 'ts', label: 'TypeScript', content: <CodeBlock code={s.typescript} /> },
        { id: 'otel', label: 'OpenTelemetry', content: <CodeBlock code={s.otel} /> },
      ]}
    />
  )
}

// ─── Keys ───────────────────────────────────────────────────────────────────

export function CreateKeyForm({ projectId }: { projectId: string }) {
  const [state, action] = useActionState<ActionState, FormData>(createApiKey, undefined)
  return (
    <div className="space-y-3">
      <form action={action} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="projectId" value={projectId} />
        <div className="min-w-[220px] flex-1 max-w-sm">
          <label className="label" htmlFor="key-name">Key name</label>
          <input className="input" id="key-name" name="name" placeholder="For example: production" maxLength={60} />
        </div>
        <div>
          <label className="label" htmlFor="key-scope">It can</label>
          <select className="input" id="key-scope" name="scope" defaultValue="ingest">
            <option value="ingest">Send runs (for your agent)</option>
            <option value="read">Read runs and issues (for scripts)</option>
          </select>
        </div>
        <Submit className="btn-secondary h-10" pendingText="Creating…">Create API key</Submit>
      </form>
      {state?.secret ? <NewKey secret={state.secret} /> : <FormMessage state={state} />}
    </div>
  )
}

function NewKey({ secret }: { secret: string }) {
  return (
    <div className="rounded-lg border border-line-strong bg-sunk p-4">
      <p className="text-[14px] font-semibold">Copy this key now. For your security it won&apos;t be shown again.</p>
      <div className="mt-2 flex items-center gap-2">
        <code className="flex-1 min-w-0 truncate rounded-md border border-line bg-panel px-3 py-2 font-mono text-[14px] select-all">{secret}</code>
        <CopyButton value={secret} className="btn-primary" />
      </div>
    </div>
  )
}

// ─── First-run setup ────────────────────────────────────────────────────────

type Status = { runs: number; latest: { id: string; name: string; status: string; spanCount: number; receivedAt: string } | null }

/** Polls until the project's first run arrives (DESIGN.md: show progress for waits over 10 s). */
function useFirstRun(projectId: string, active: boolean) {
  const [status, setStatus] = useState<Status | null>(null)
  const [waitedSec, setWaited] = useState(0)
  const started = useRef(Date.now())
  useEffect(() => {
    if (!active || status?.runs) return
    started.current = Date.now()
    let stop = false
    let timer: ReturnType<typeof setTimeout>
    const tick = async () => {
      if (stop) return
      if (document.visibilityState === 'visible') {
        try {
          const r = await fetch(`/api/app/projects/${projectId}/status`, { cache: 'no-store' })
          if (r.ok) {
            const s = (await r.json()) as Status
            if (s.runs > 0) return setStatus(s)
          }
        } catch {
          /* network blip: keep waiting */
        }
      }
      const waited = (Date.now() - started.current) / 1000
      setWaited(Math.round(waited))
      timer = setTimeout(tick, waited < 120 ? 2000 : 5000)
    }
    tick()
    return () => {
      stop = true
      clearTimeout(timer)
    }
  }, [projectId, active, status?.runs])
  return { status, waitedSec }
}

export function Onboarding({
  projectId,
  appUrl,
  exampleAction,
  existingKey,
}: {
  projectId: string
  appUrl: string
  exampleAction: React.ReactNode
  /** Prefix of a live key made earlier. The full key was shown once and can't be shown again. */
  existingKey?: string
}) {
  const [state, action] = useActionState<ActionState, FormData>(createApiKey, undefined)
  const key = state?.secret
  const hasKey = !!key || !!existingKey
  const [runId] = useState(() => `test-${Math.random().toString(36).slice(2, 8)}`)
  const { status, waitedSec } = useFirstRun(projectId, hasKey)
  const shown = key ?? (existingKey ? `${existingKey}…` : 'adk_…')
  const test = testRunSnippets(appUrl, shown, runId)
  const isLocal = /\/\/(localhost|127\.0\.0\.1)/.test(appUrl)

  return (
    <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_18rem]">
      <ol className="space-y-4 min-w-0">
        <SetupStep n={1} title="Create an API key" done={hasKey}>
          <p className="text-muted">Your agent uses it to send runs to this project. It can only send data, not read it.</p>
          {key ? (
            <div className="mt-3"><NewKey secret={key} /></div>
          ) : existingKey ? (
            <form action={action} className="mt-3">
              <p>
                This project already has a key starting with <code className="font-mono text-[14px]">{existingKey}</code>. Its full value was shown once, when it was created. If you didn&rsquo;t save it, create another.
              </p>
              <input type="hidden" name="projectId" value={projectId} />
              <input type="hidden" name="name" value="Default" />
              <div className="mt-3"><Submit className="btn-secondary" pendingText="Creating key…">Create another key</Submit></div>
              {state?.error && <div className="mt-2"><FormMessage state={state} /></div>}
            </form>
          ) : (
            <form action={action} className="mt-4">
              <input type="hidden" name="projectId" value={projectId} />
              <input type="hidden" name="name" value="Default" />
              <Submit pendingText="Creating key…">Create API key</Submit>
              {state?.error && <div className="mt-2"><FormMessage state={state} /></div>}
            </form>
          )}
        </SetupStep>

        <SetupStep n={2} title="Send a test run from your terminal" done={!!status?.runs} disabled={!hasKey}>
          <p className="text-muted">
            This proves your machine can reach AgentDecode with this key, before you touch your agent&apos;s code.
            {isLocal && ' This server is on localhost, so run it on the same computer.'}
          </p>
          {hasKey && (
            <div className="mt-4">
              {!key && <p className="text-[14px] text-muted mb-2">Replace <code className="font-mono">{shown}</code> with your full key.</p>}
              <Tabs
                label="Shell"
                tabs={[
                  { id: 'sh', label: 'macOS or Linux', content: <CodeBlock code={test.curl} /> },
                  { id: 'ps', label: 'Windows PowerShell', content: <CodeBlock code={test.powershell} /> },
                ]}
              />
              <LiveStatus projectId={projectId} status={status} waitedSec={waitedSec} />
            </div>
          )}
        </SetupStep>

        <SetupStep n={3} title="Connect your agent" disabled={!hasKey}>
          <p className="text-muted mb-4">
            Pick how your agent is built. Runs show up within a few seconds, and problems become issues automatically.
          </p>
          <SnippetTabs appUrl={appUrl} apiKey={shown} />
        </SetupStep>
      </ol>

      <aside className="h-fit space-y-4">
        <div className="panel p-5">
          <h2 className="font-bold">Not ready to connect yet?</h2>
          <p className="text-[14px] text-muted mt-1.5 mb-4">
            Open a separate example project with 160 generated runs of a support agent, including loops, rate limits and empty answers. It&apos;s
            labeled as example data and never mixes with your own.
          </p>
          {exampleAction}
        </div>
        <div className="panel p-5 text-[14px]">
          <h2 className="font-bold text-[15px]">Want real failures to look at?</h2>
          <p className="text-muted mt-1.5">
            The <a className="link" href="https://github.com/sreemani0323/AgentDecode/tree/main/examples">examples folder</a> has a support agent that calls a real model
            (OpenAI or any compatible provider, including a local Ollama) and can be made to loop, get cut off or fail on purpose. It also runs without an LLM key.
          </p>
        </div>
      </aside>
    </div>
  )
}

function SetupStep({ n, title, done, disabled, children }: { n: number; title: string; done?: boolean; disabled?: boolean; children: React.ReactNode }) {
  return (
    <li className={`panel p-6 ${disabled ? 'opacity-60' : ''}`} aria-disabled={disabled || undefined}>
      <h2 className="flex items-center gap-3 text-[17px] font-bold">
        <span
          className={`h-7 w-7 shrink-0 rounded-full grid place-items-center text-[13px] num ${done ? 'bg-ok text-panel' : 'border border-line-strong'}`}
          aria-hidden="true"
        >
          {done ? '✓' : n}
        </span>
        {title}
        {done && <span className="sr-only">(done)</span>}
      </h2>
      <div className="mt-2 pl-10 text-[15px]">{children}</div>
    </li>
  )
}

function LiveStatus({ projectId, status, waitedSec }: { projectId: string; status: Status | null; waitedSec: number }) {
  if (status?.latest) {
    return (
      <div role="status" className="mt-4 rounded-lg border border-ok/50 bg-ok/[0.07] p-4">
        <p className="font-bold text-ok">Connected. Your first run arrived.</p>
        <p className="mt-1 text-[14px]">
          <span className="font-mono">{status.latest.name || 'Untitled run'}</span> with {status.latest.spanCount} {status.latest.spanCount === 1 ? 'step' : 'steps'}, received{' '}
          {new Date(status.latest.receivedAt).toLocaleTimeString()}.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Link href={`/app/${projectId}/traces/${status.latest.id}`} className="btn-primary">Open the run</Link>
          <Link href={`/app/${projectId}`} className="btn-secondary" onClick={() => setTimeout(() => location.reload(), 50)}>Go to the overview</Link>
        </div>
      </div>
    )
  }
  return (
    <div role="status" aria-live="polite" className="mt-4 rounded-lg border border-line-strong p-4">
      <p className="flex items-center gap-2 font-semibold">
        <span className="h-2.5 w-2.5 rounded-full bg-muted animate-pulse" aria-hidden="true" />
        Waiting for your first run{waitedSec >= 5 ? ` (${waitedSec} s)` : ''}…
      </p>
      <p className="text-[14px] text-muted mt-1">Run the command above. This updates by itself the moment the run arrives.</p>
      {waitedSec >= 45 && (
        <div className="mt-3 text-[14px] border-t border-line pt-3">
          <p className="font-semibold">Nothing yet? Check what the command printed:</p>
          <ul className="mt-1.5 list-disc pl-5 text-muted space-y-1">
            <li><span className="font-mono text-ink">401</span>: the key was mistyped or revoked. Copy it again from step 1.</li>
            <li><span className="font-mono text-ink">400</span>: the body was changed. Paste the whole command again.</li>
            <li>Could not connect or timed out: this address isn&apos;t reachable from that machine (for example, localhost from another computer or a container).</li>
          </ul>
        </div>
      )}
    </div>
  )
}
