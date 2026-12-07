import Link from 'next/link'
import { GITHUB, GITHUB_SRC, SiteFooter, SiteHeader } from '@/components/site'

/*
 * Landing page. Order follows what a skeptical engineer asks in their first 20 seconds:
 * what is it → does it catch my problem → how long to set up → what happens to my data → what's the catch.
 * See DESIGN.md. No invented numbers, logos or testimonials.
 */

export default async function Landing({ searchParams }: { searchParams: Promise<{ deleted?: string }> }) {
  const { deleted } = await searchParams
  return (
    <>
      <SiteHeader />
      {deleted === '1' && (
        <p role="status" className="mx-auto max-w-6xl px-5 pt-6">
          <span className="block panel px-4 py-3">Your account was deleted, along with every workspace you were the only member of.</span>
        </p>
      )}
      <main>
        <Hero />
        <Catches />
        <HowItWorks />
        <Data />
        <Limits />
        <Start />
      </main>
      <SiteFooter />
    </>
  )
}

function Hero() {
  return (
    <section className="mx-auto max-w-6xl px-5 pt-14 pb-20 grid gap-12 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:items-center">
      <div>
        <h1 className="text-[40px] sm:text-[52px] leading-[1.04] font-[750] tracking-[-0.01em]">
          Your agent said it was done. Find out what it actually did.
        </h1>
        <p className="mt-5 text-[18px] leading-relaxed text-muted max-w-[34rem]">
          AgentDecode records every step of every AI agent run, finds the failures agents don&apos;t report (loops, empty answers, cut-off
          output, swallowed errors, runaway costs) and groups them so you fix the cause once.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link href="/signup" className="btn-primary btn-lg">Create a free account</Link>
          <Link href="/docs#quickstart" className="btn-secondary btn-lg">Read the 5-minute setup</Link>
        </div>
        <p className="mt-5 text-[14px] text-muted">
          Free and open source under MIT. <a href={GITHUB} className="link">Read the code</a> or run it on your own servers with one Docker command.
        </p>
      </div>
      <Replay />
    </section>
  )
}

/* One orchestrated moment (DESIGN.md: motion): the confident reply, then the recording underneath it. */
const STEPS: { name: string; kind: string; left: number; width: number; note?: string; flag?: boolean }[] = [
  { name: 'plan', kind: 'LLM', left: 0, width: 14 },
  { name: 'cancel_order', kind: 'Tool', left: 15, width: 7, note: 'error: order_id must be 8 digits', flag: true },
  { name: 'cancel_order', kind: 'Tool', left: 30, width: 7, note: 'error: order_id must be 8 digits', flag: true },
  { name: 'cancel_order', kind: 'Tool', left: 45, width: 7, note: 'error: order_id must be 8 digits', flag: true },
  { name: 'write_reply', kind: 'LLM', left: 60, width: 38 },
]

function Replay() {
  return (
    <figure className="panel overflow-hidden" aria-label="Illustration: an agent claims success while its tool call failed three times">
      <div className="p-5 border-b border-line bg-sunk/60">
        <p className="text-[13px] font-semibold text-muted">What the customer saw</p>
        <div className="mt-3 space-y-2 text-[15px]">
          <p className="rec-row ml-auto w-fit max-w-[85%] rounded-lg bg-panel border border-line px-3 py-2" style={{ animationDelay: '100ms' }}>
            Please cancel order 4417 and refund me.
          </p>
          <p className="rec-row w-fit max-w-[85%] rounded-lg bg-ink text-panel px-3 py-2" style={{ animationDelay: '500ms' }}>
            Done! Your order is cancelled and your refund is on its way.
          </p>
        </div>
      </div>
      <div className="p-5">
        <p className="text-[13px] font-semibold text-muted">What AgentDecode recorded</p>
        <ol className="mt-3 space-y-1.5">
          {STEPS.map((s, i) => {
            const delay = 900 + i * 260
            return (
              <li key={i} className="rec-row grid grid-cols-[8.5rem_1fr] items-center gap-3 text-[13px]" style={{ animationDelay: `${delay}ms` }}>
                <span className="truncate">
                  <span className="font-mono">{s.name}</span> <span className="text-muted">{s.kind}</span>
                </span>
                <span className="relative h-5">
                  <span
                    className={`absolute inset-y-1 rounded-sm bg-bar/45 ${s.flag ? 'rec-bar-flag' : 'rec-bar'}`}
                    style={{ left: `${s.left}%`, width: `${s.width}%`, animationDelay: `${delay}ms`, ['--flag-delay' as string]: '2500ms' }}
                  />
                </span>
              </li>
            )
          })}
        </ol>
        <div className="rec-reveal mt-4 rounded-md border border-signal/60 bg-signal/[0.07] p-3" style={{ ['--reveal-delay' as string]: '2700ms' }}>
          <p className="text-[14px] font-bold text-signal-ink">Loop found: cancel_order failed 3 times with the same input</p>
          <p className="text-[14px] mt-1">The order was never cancelled. The reply was written anyway.</p>
        </div>
      </div>
      <figcaption className="px-5 pb-4 text-[12px] text-muted">Illustration of a common failure pattern, not a customer&apos;s data.</figcaption>
    </figure>
  )
}

const DETECTORS: { name: string; looks: string; rule: string }[] = [
  {
    name: 'Errors, including swallowed ones',
    looks: 'A tool or provider call fails (a 429, a timeout, a bad argument) and the agent carries on.',
    rule: 'Any step with error status. An error re-raised by parent steps counts once, at the step where it started. Messages are normalized so ids and numbers don’t split one bug into many.',
  },
  {
    name: 'Claimed success that didn’t happen',
    looks: 'A tool fails, and the agent tells the user “Done, your order has been cancelled” anyway.',
    rule: 'The last call to a tool failed (raised, or returned an error or ok: false), and the final answer claims the task worked without admitting the failure.',
  },
  {
    name: 'Loops',
    looks: 'The agent calls the same tool again and again because it can’t understand the result.',
    rule: 'The same tool called with identical input 3 or more times in one run (threshold is adjustable).',
  },
  {
    name: 'Empty answers',
    looks: 'The model returns nothing: a content filter, a stop sequence, or max_tokens spent on reasoning.',
    rule: 'An LLM step whose recorded output is empty and that made no tool calls, or that reports 0 output tokens.',
  },
  {
    name: 'Cut-off answers',
    looks: 'Half a sentence, or a tool call with broken JSON, because the token limit was hit.',
    rule: 'An LLM step whose finish reason is length or max_tokens.',
  },
  {
    name: 'Runaway runs',
    looks: 'A run that keeps going long after a healthy one would have finished.',
    rule: 'More than 250 steps in one run (adjustable).',
  },
  {
    name: 'Slow calls and expensive runs',
    looks: 'One step that takes 40 seconds, or one conversation that costs $3.',
    rule: 'An LLM call over 30 s, or a run over $1 (both adjustable). Cost is calculated from token counts and published model prices.',
  },
  {
    name: 'Wrong answers (optional)',
    looks: 'The run completes without errors but doesn’t do what the user asked.',
    rule: 'If you add an Anthropic or OpenAI key, a judge model scores each finished run; scores under 0.5 are flagged.',
  },
]

function Catches() {
  return (
    <section className="border-t border-line bg-panel">
      <div className="mx-auto max-w-6xl px-5 py-20">
        <h2 className="text-[32px] leading-tight font-bold max-w-2xl">Agents rarely crash. They fail quietly.</h2>
        <p className="mt-3 text-[17px] text-muted max-w-measure">
          These are the failures AgentDecode looks for in every run. Each rule is listed exactly as it runs, so you know what will and won&apos;t be
          flagged. Repeats of the same problem become one issue, with a count, the users it affected and a link to every run.
        </p>
        <div className="mt-10 overflow-x-auto">
          <table className="w-full text-[15px] min-w-[720px]">
            <thead>
              <tr className="text-left text-[13px] text-muted">
                <th className="py-2 pr-6 font-semibold w-[22%]">Failure</th>
                <th className="py-2 pr-6 font-semibold w-[36%]">What it looks like</th>
                <th className="py-2 font-semibold">When it&apos;s flagged</th>
              </tr>
            </thead>
            <tbody>
              {DETECTORS.map((d) => (
                <tr key={d.name} className="border-t border-line align-top">
                  <td className="py-4 pr-6 font-semibold">{d.name}</td>
                  <td className="py-4 pr-6">{d.looks}</td>
                  <td className="py-4 text-muted">{d.rule}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-6 text-[14px] text-muted">
          The rules are in <a className="link" href={`${GITHUB_SRC}/src/lib/detectors.ts`}>detectors.ts</a>, with tests.
        </p>
      </div>
    </section>
  )
}

const PY = `pip install agentdecode

from agentdecode import AgentDecode, observe
from openai import OpenAI

ad = AgentDecode()                    # reads AGENTDECODE_API_KEY
client = ad.wrap_openai(OpenAI())     # every model call is recorded

@observe(kind="tool")
def cancel_order(order_id: str): ...

@observe(kind="agent")
def support_agent(message: str) -> str: ...`

function HowItWorks() {
  return (
    <section id="how-it-works" className="mx-auto max-w-6xl px-5 py-20 scroll-mt-16">
      <h2 className="text-[32px] leading-tight font-bold">Set up in about five minutes</h2>
      <div className="mt-10 grid gap-12 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <ol className="space-y-8">
          <Step n={1} title="Create an account and an API key">
            The key ties your agent&apos;s data to one project. It&apos;s shown once and stored only as a hash.
          </Step>
          <Step n={2} title="Add two lines, or none">
            Wrap your OpenAI or Anthropic client and decorate your agent&apos;s functions with the Python or TypeScript SDK. Already using
            OpenTelemetry (OpenLLMetry, OpenInference, the Vercel AI SDK)? Point its exporter at AgentDecode and skip the SDK.
          </Step>
          <Step n={3} title="Send one test run and watch it arrive">
            The setup screen waits for your first run and confirms the moment it&apos;s received, so you know the connection works before you
            rely on it.
          </Step>
          <Step n={4} title="Get told when something breaks">
            New problems become issues. Choose email, Slack, Discord or any webhook, for new issues, failure rate, slow runs or spend.
          </Step>
        </ol>
        <div className="min-w-0">
          <pre className="rounded-lg border border-line bg-panel p-5 text-[13px] leading-relaxed font-mono overflow-x-auto">
            <code>{PY}</code>
          </pre>
          <p className="mt-3 text-[14px] text-muted">
            Tracing runs in the background and never raises into your code. If AgentDecode is unreachable, your agent keeps working and the data is
            dropped.
          </p>
        </div>
      </div>
    </section>
  )
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="grid grid-cols-[2rem_1fr] gap-3">
      <span className="h-8 w-8 rounded-full border border-line-strong grid place-items-center text-[14px] font-bold num" aria-hidden="true">
        {n}
      </span>
      <div>
        <h3 className="text-[17px] font-bold">{title}</h3>
        <p className="mt-1 text-[15px] text-muted">{children}</p>
      </div>
    </li>
  )
}

function Data() {
  const facts: [string, React.ReactNode][] = [
    ['Where it’s stored', 'In one Postgres database. Self-host and nothing leaves your infrastructure.'],
    ['What’s recorded', 'Step names, timings, token counts, and inputs and outputs. Turn off content capture and only timings, status and token counts are sent.'],
    ['How long it’s kept', '30 days by default, adjustable per project from 1 to 365. Older runs are deleted automatically every hour.'],
    ['Passwords and keys', 'Passwords are hashed with scrypt. API keys and session tokens are stored only as SHA-256 hashes, so a database leak doesn’t expose them.'],
    ['Who can see it', 'Only members of the workspace that owns the project. Every query checks membership on the server.'],
    ['Tracking', 'None. No analytics, no ad pixels, no third-party scripts. One essential cookie keeps you signed in.'],
  ]
  return (
    <section className="border-t border-line bg-panel">
      <div className="mx-auto max-w-6xl px-5 py-20">
        <h2 className="text-[32px] leading-tight font-bold">What happens to your data</h2>
        <p className="mt-3 text-[17px] text-muted max-w-measure">
          Agent traces can contain customer messages. Here is exactly how they&apos;re handled. Every point can be checked in the code.
        </p>
        <dl className="mt-10 grid gap-x-12 gap-y-7 md:grid-cols-2">
          {facts.map(([k, v]) => (
            <div key={k} className="border-t border-line pt-4">
              <dt className="font-bold">{k}</dt>
              <dd className="mt-1 text-[15px] text-muted">{v}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-8">
          <Link href="/security" className="link font-semibold">Read the full security and data page</Link>
        </p>
      </div>
    </section>
  )
}

function Limits() {
  const items = [
    ['No paid plan or uptime guarantee yet.', 'If you need guarantees, run it yourself: it’s one app and one Postgres database.'],
    ['Detectors are rules, not magic.', 'They catch the patterns listed above. A fluent but wrong answer needs the optional judge, or your own scores.'],
    ['AI diagnosis uses your model key.', 'Root-cause suggestions and the judge only run if you add an Anthropic or OpenAI-compatible key.'],
    ['No single sign-on yet.', 'Accounts use email and password, or GitHub if the server has it configured.'],
    ['Steps appear when they finish.', 'A step that is still running isn’t shown until it ends.'],
  ]
  return (
    <section className="mx-auto max-w-6xl px-5 py-20">
      <h2 className="text-[32px] leading-tight font-bold">What it doesn&apos;t do yet</h2>
      <p className="mt-3 text-[17px] text-muted max-w-measure">Better you hear it here than find out after setting it up.</p>
      <ul className="mt-8 max-w-3xl divide-y divide-line border-y border-line">
        {items.map(([a, b]) => (
          <li key={a} className="py-4 grid gap-1 sm:grid-cols-[18rem_1fr] sm:gap-6">
            <span className="font-bold">{a}</span>
            <span className="text-muted">{b}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function Start() {
  return (
    <section className="mx-auto max-w-6xl px-5">
      <div className="rounded-lg bg-ink text-panel px-8 py-12 grid gap-6 md:grid-cols-[1fr_auto] md:items-center">
        <div>
          <h2 className="text-[28px] leading-tight font-bold">See your agent&apos;s next failure before your users do.</h2>
          <p className="mt-2 text-panel/75 text-[16px]">Free. No credit card. Delete your account and data at any time.</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Link href="/signup" className="btn btn-lg bg-panel text-ink hover:bg-panel/90">Create a free account</Link>
          <a href={GITHUB} className="btn btn-lg border border-panel/30 text-panel hover:bg-panel/10">Self-host it</a>
        </div>
      </div>
    </section>
  )
}
