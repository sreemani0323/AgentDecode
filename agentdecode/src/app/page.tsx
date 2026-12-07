import Link from 'next/link'
import { Logo, Wordmark } from '@/components/ui'
import { getUser } from '@/lib/auth'

const GITHUB = 'https://github.com/sreemani0323/AgentDecode'

/* The hero is a replay of one real-looking failed run. Rows draw in order; the loop lights up last. */
const RUN: { name: string; kind: 'agent' | 'llm' | 'tool' | 'retrieval'; depth: number; start: number; width: number; loop?: boolean; err?: boolean }[] = [
  { name: 'support-agent', kind: 'agent', depth: 0, start: 0, width: 100, err: true },
  { name: 'plan · gpt-4o-mini', kind: 'llm', depth: 1, start: 1, width: 11 },
  { name: 'search_help_center', kind: 'retrieval', depth: 1, start: 13, width: 5 },
  { name: 'lookup_order', kind: 'tool', depth: 1, start: 19, width: 6, loop: true },
  { name: 'decide_next_step', kind: 'llm', depth: 1, start: 26, width: 10 },
  { name: 'lookup_order', kind: 'tool', depth: 1, start: 37, width: 6, loop: true },
  { name: 'decide_next_step', kind: 'llm', depth: 1, start: 44, width: 11 },
  { name: 'lookup_order', kind: 'tool', depth: 1, start: 56, width: 6, loop: true },
  { name: 'decide_next_step', kind: 'llm', depth: 1, start: 63, width: 10 },
  { name: 'lookup_order', kind: 'tool', depth: 1, start: 74, width: 6, loop: true },
  { name: 'compose_answer', kind: 'llm', depth: 1, start: 81, width: 18, err: true },
]

const KIND_BG = { agent: 'bg-k-agent', llm: 'bg-k-llm', tool: 'bg-k-tool', retrieval: 'bg-k-retrieval' }

const CATCHES = [
  ['Errors', 'Exceptions and provider failures, grouped by cause so a thousand 429s are one issue, not a thousand alerts.'],
  ['Loops', 'The same tool called again and again with the same input. The most common way agents burn money without failing.'],
  ['Empty answers', 'The model returned nothing and called no tools. No exception, no error code, just a blank reply to your user.'],
  ['Truncated answers', 'Generation stopped at the token limit, leaving half a sentence or a broken tool call.'],
  ['Runaway runs', 'Far more steps than a healthy run takes, before your step budget or your bill notices.'],
  ['Slow and expensive runs', 'Calls and runs that cross the latency or cost limits you set per project.'],
  ['Low-quality answers', 'Optional LLM judge grades each finished run and flags the ones that missed the request.'],
]

const FLOW = [
  ['Record', 'Every LLM call, tool call and retrieval, with inputs, outputs, tokens and cost.'],
  ['Detect', 'Detectors run on each finished run and flag what went wrong, even when nothing threw.'],
  ['Group', 'Findings with the same cause collapse into one issue with a count, a trend and affected users.'],
  ['Explain', 'One click reads the failing run step by step and proposes a root cause and fix.'],
  ['Alert', 'Email, Slack or any webhook when a new issue appears, an old one returns, or failure rate climbs.'],
]

export default async function Landing() {
  const user = await getUser()
  return (
    <div className="min-h-dvh">
      <header className="mx-auto max-w-6xl px-4 sm:px-6 h-16 flex items-center justify-between">
        <Wordmark />
        <nav className="flex items-center gap-1 sm:gap-2 text-sm">
          <Link href="/docs" className="btn-ghost">Docs</Link>
          <a href={GITHUB} className="btn-ghost hidden sm:inline-flex">GitHub</a>
          {user ? (
            <Link href="/app" className="btn-primary">Open dashboard</Link>
          ) : (
            <>
              <Link href="/login" className="btn-ghost">Log in</Link>
              <Link href="/signup" className="btn-primary">Start free</Link>
            </>
          )}
        </nav>
      </header>

      <main>
        <section className="mx-auto max-w-6xl px-4 sm:px-6 pt-12 sm:pt-20 pb-16 grid gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] items-center">
          <div>
            <h1 className="text-[2.4rem] sm:text-[3.4rem] leading-[1.02] font-semibold tracking-[-0.035em]">
              Your agent didn&apos;t crash. It looped four times and answered nothing.
            </h1>
            <p className="mt-6 text-lg text-muted max-w-xl leading-relaxed">
              AgentDecode records every step your AI agent takes, catches the failures that never throw an error, groups them into issues, and tells you why they happened.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link href={user ? '/app' : '/signup'} className="btn-primary h-10 px-5 text-[15px]">
                {user ? 'Open dashboard' : 'Start free'}
              </Link>
              <Link href="/docs" className="btn-secondary h-10 px-5 text-[15px]">Read the docs</Link>
            </div>
            <p className="mt-5 text-sm text-faint">
              Python and TypeScript SDKs, or any OpenTelemetry exporter. Open source; self-host with one command.
            </p>
          </div>

          <figure className="panel shadow-[0_1px_0_rgb(var(--line)),0_20px_50px_-30px_rgb(var(--ink)/0.35)] overflow-hidden" aria-label="A recorded agent run in which a tool loop is detected">
            <div className="flex items-center justify-between px-4 h-10 border-b border-line text-xs">
              <span className="font-medium">support-agent</span>
              <span className="flex items-center gap-1.5 text-err"><span className="h-2 w-2 rounded-full bg-err" />Failed · 14.2s · $0.031</span>
            </div>
            <div className="py-1.5">
              {RUN.map((r, i) => (
                <div key={i} className="grid grid-cols-[minmax(0,0.85fr)_minmax(0,1fr)] items-center gap-3 px-4 h-[26px]">
                  <span className="flex items-center text-[12.5px] truncate" style={{ paddingLeft: r.depth * 14 }}>
                    <span className={`h-2 w-2 rounded-sm mr-2 shrink-0 ${KIND_BG[r.kind]}`} />
                    <span className={r.err ? 'text-err' : r.loop ? 'hero-loop-text' : undefined}>{r.name}</span>
                  </span>
                  <span className="relative h-3">
                    <span
                      className={`hero-bar absolute top-0 h-full rounded-sm ${r.err && i > 0 ? 'bg-err' : r.loop ? 'hero-loop-bar ' + KIND_BG[r.kind] : KIND_BG[r.kind]}`}
                      style={{ left: `${r.start}%`, width: `${r.width}%`, animationDelay: r.loop ? `${150 + i * 140}ms, 2100ms` : `${150 + i * 140}ms` }}
                    />
                  </span>
                </div>
              ))}
            </div>
            <figcaption className="hero-flag mx-3 mb-3 rounded-lg border border-signal/50 bg-signal/10 px-3.5 py-3">
              <div className="flex items-center gap-2 text-sm">
                <span className="rounded px-1.5 h-5 inline-flex items-center text-2xs font-medium border border-signal/40 text-signal-ink bg-signal/10">Loop</span>
                <span className="font-medium">Agent looped on lookup_order</span>
              </div>
              <p className="text-xs text-muted mt-1.5">Called 4 times with identical input. The tool returned &ldquo;not_found&rdquo; with a format hint the agent ignored. Seen in 23 runs this week.</p>
            </figcaption>
          </figure>
        </section>

        <section className="border-t border-line bg-panel">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 py-16 grid gap-10 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight">What it catches</h2>
              <p className="mt-3 text-muted max-w-sm">Most agent failures return HTTP 200. These are the ones your logs won&apos;t show you.</p>
            </div>
            <dl className="grid gap-x-10 gap-y-6 sm:grid-cols-2">
              {CATCHES.map(([t, d]) => (
                <div key={t} className="border-t border-line pt-3">
                  <dt className="font-medium">{t}</dt>
                  <dd className="text-sm text-muted mt-1 leading-relaxed">{d}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-4 sm:px-6 py-16">
          <h2 className="text-2xl font-semibold tracking-tight">From a bad run to a fix</h2>
          <ol className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-5">
            {FLOW.map(([t, d], i) => (
              <li key={t}>
                <div className="flex items-center gap-2">
                  <span className="num text-xs text-faint">{i + 1}</span>
                  <span className="h-px flex-1 bg-line" aria-hidden />
                </div>
                <h3 className="font-medium mt-3">{t}</h3>
                <p className="text-sm text-muted mt-1 leading-relaxed">{d}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="border-t border-line bg-panel">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 py-16 grid gap-10 lg:grid-cols-2 items-start">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight">Works with the stack you have</h2>
              <p className="mt-3 text-muted leading-relaxed max-w-md">
                Add the SDK to a Python or TypeScript agent, or keep your OpenTelemetry instrumentation and change one environment variable.
                AgentDecode reads GenAI semantic conventions, OpenLLMetry, OpenInference and Vercel AI SDK spans.
              </p>
              <ul className="mt-6 flex flex-wrap gap-2 text-sm">
                {['OpenAI', 'Anthropic', 'LangChain', 'LlamaIndex', 'CrewAI', 'Vercel AI SDK', 'OpenTelemetry'].map((s) => (
                  <li key={s} className="rounded border border-line px-2.5 py-1 text-muted">{s}</li>
                ))}
              </ul>
            </div>
            <pre className="rounded-lg border border-line bg-sunk p-4 text-[12.5px] leading-relaxed font-mono overflow-x-auto">
{`from agentdecode import AgentDecode, observe

ad = AgentDecode(api_key="adk_…")
client = ad.wrap_openai(OpenAI())

@observe(kind="agent")
def support_agent(message: str) -> str:
    reply = client.chat.completions.create(
        model="gpt-4o-mini",
        messages=[{"role": "user", "content": message}],
    )
    return reply.choices[0].message.content`}
            </pre>
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-4 sm:px-6 py-16 grid gap-8 lg:grid-cols-2 items-center">
          <div>
            <h2 className="text-2xl font-semibold tracking-tight">Your traces, your servers</h2>
            <p className="mt-3 text-muted leading-relaxed max-w-md">
              Prompts and outputs often hold customer data. AgentDecode is MIT-licensed and runs on any Postgres, including the one you already have.
            </p>
          </div>
          <pre className="rounded-lg border border-line bg-sunk p-4 text-[12.5px] leading-relaxed font-mono overflow-x-auto">
{`git clone ${GITHUB}
cd AgentDecode
docker compose up -d
# open http://localhost:3000`}
          </pre>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 py-8 flex flex-wrap items-center justify-between gap-4 text-sm text-muted">
          <span className="flex items-center gap-2"><Logo className="h-4 w-4" /> AgentDecode</span>
          <nav className="flex gap-4">
            <Link href="/docs" className="hover:text-ink">Docs</Link>
            <a href={GITHUB} className="hover:text-ink">GitHub</a>
            <Link href="/api/health" className="hover:text-ink">Status</Link>
          </nav>
        </div>
      </footer>
    </div>
  )
}
