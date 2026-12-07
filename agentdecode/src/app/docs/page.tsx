import Link from 'next/link'
import { CodeBlock } from '@/components/client'
import { SiteFooter, GITHUB } from '@/components/site'
import { Wordmark } from '@/components/ui'
import { env } from '@/lib/env'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Docs', description: 'Send traces from your AI agent to AgentDecode with the Python or TypeScript SDK, OpenTelemetry, or the REST API.' }

const TOC = [
  ['quickstart', 'Quickstart'],
  ['test-run', 'Send a test run'],
  ['python', 'Python SDK'],
  ['typescript', 'TypeScript SDK'],
  ['opentelemetry', 'OpenTelemetry'],
  ['rest-api', 'REST API'],
  ['read-api', 'Read API'],
  ['limits', 'Limits and sampling'],
  ['concepts', 'Traces, spans and issues'],
  ['releases', 'Releases'],
  ['health', 'The health line'],
  ['detectors', 'What gets flagged'],
  ['data', 'Your data'],
  ['architecture', 'How it is built'],
  ['notifications', 'Notifications'],
  ['alerts', 'Alerts'],
  ['self-hosting', 'Self-hosting'],
  ['accounts', 'Accounts and sign-in'],
] as const

export default function Docs() {
  const url = env.appUrl
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-20 border-b border-line bg-bg/90 backdrop-blur">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 h-14 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Wordmark />
            <span className="text-faint" aria-hidden="true">/</span>
            <span className="text-[14px] text-muted">Docs</span>
          </div>
          <Link href="/app" className="btn-secondary">Open dashboard</Link>
        </div>
      </header>
      <div className="mx-auto max-w-6xl px-4 sm:px-6 grid gap-10 lg:grid-cols-[200px_minmax(0,1fr)]">
        <nav aria-label="On this page" className="hidden lg:block">
          <ul className="sticky top-20 py-10 space-y-0.5 text-[14px]">
            {TOC.map(([id, label]) => (
              <li key={id}><a href={`#${id}`} className="block py-1 text-muted hover:text-ink">{label}</a></li>
            ))}
          </ul>
        </nav>
        <article className="prose-doc max-w-[72ch] py-10 pb-24">
          <h1 className="text-[32px] leading-tight font-bold">AgentDecode docs</h1>
          <p>
            AgentDecode records what your AI agent does on every run (each LLM call, tool call and retrieval), flags the runs that went wrong,
            and groups the problems into issues you can fix. This page covers everything you need to send data and run it yourself.
          </p>

          <h2 id="quickstart">Quickstart</h2>
          <ol className="list-decimal pl-5 space-y-1 my-3">
            <li><Link href="/signup">Create an account</Link>. You get a workspace and an empty project.</li>
            <li>On the project&rsquo;s overview, create an API key. Keys start with <code>adk_</code> and are shown once.</li>
            <li>Send one test run with the command below to check the key and the connection. The overview page shows &ldquo;Connected&rdquo; when it arrives.</li>
            <li>Add the SDK to your agent (Python, TypeScript or OpenTelemetry, below) and run it. Runs appear within a few seconds.</li>
          </ol>
          <p>Every option sends to the same server: <code>{url}</code>. Want to see it work before touching your own code? The <a href={`${GITHUB}/tree/main/examples`}>examples folder</a> has small real agents that loop, cut off and fail on purpose.</p>

          <h2 id="test-run">Send a test run</h2>
          <p>One request, no SDK. It records a run with a single step, so you can confirm the key works before changing any code.</p>
          <CodeBlock
            lang="shell"
            code={`curl -X POST ${url}/api/v1/traces \\
  -H "Authorization: Bearer adk_…" \\
  -H "Content-Type: application/json" \\
  -d '{"spans":[{"trace_id":"hello-1","span_id":"s1","name":"hello from curl","kind":"agent","duration_ms":120,"input":"ping","output":"pong"}]}'`}
          />
          <p>A <code>202</code> response means it was accepted. A <code>401</code> means the key is wrong or revoked.</p>

          <h2 id="python">Python SDK</h2>
          <CodeBlock lang="shell" code="pip install agentdecode" />
          <p>Decorate the functions that make up your agent. Nesting is tracked automatically, including across <code>async</code> calls and threads started with <code>contextvars</code>.</p>
          <CodeBlock
            lang="python"
            code={`from agentdecode import AgentDecode, observe
from openai import OpenAI

ad = AgentDecode(api_key="adk_…", base_url="${url}")   # or set AGENTDECODE_API_KEY / AGENTDECODE_BASE_URL
client = ad.wrap_openai(OpenAI())   # every chat.completions call becomes an LLM span

@observe(kind="tool")
def lookup_order(order_id: str) -> dict:
    return orders_api.get(order_id)

@observe(kind="agent", name="support-agent")
def support_agent(message: str) -> str:
    order = lookup_order("00048213")
    reply = client.chat.completions.create(
        model="gpt-4o-mini",
        messages=[{"role": "user", "content": f"{message}\\n\\nOrder: {order}"}],
    )
    return reply.choices[0].message.content

# Optional: start the run yourself to attach a conversation id, user id and tags.
with ad.trace("support-request", session_id="conv_42", user_id="user_7", tags=["prod"]):
    support_agent("Where is my order?")`}
          />
          <p>Spans are batched and sent in a background thread, retried with backoff, and flushed when the process exits. In short-lived scripts or serverless handlers call <code>ad.flush()</code> before returning.</p>
          <h3>Manual spans</h3>
          <CodeBlock
            lang="python"
            code={`with ad.span("rerank", kind="retrieval", input={"query": q}) as span:
    docs = reranker.rank(q, candidates)
    span.set_output([d.id for d in docs])

with ad.span("call claude", kind="llm", model="claude-sonnet-5-5") as span:
    msg = anthropic.messages.create(...)
    span.set_usage(input_tokens=msg.usage.input_tokens, output_tokens=msg.usage.output_tokens)
    span.set_output(msg.content[0].text)`}
          />

          <h2 id="typescript">TypeScript SDK</h2>
          <CodeBlock lang="shell" code="npm install @agentdecode/sdk" />
          <CodeBlock
            lang="typescript"
            code={`import { AgentDecode } from '@agentdecode/sdk'
import OpenAI from 'openai'

const ad = new AgentDecode({ apiKey: process.env.AGENTDECODE_API_KEY, baseUrl: '${url}' })
const openai = ad.wrapOpenAI(new OpenAI())

const lookupOrder = ad.observe('lookup_order', { kind: 'tool' }, async (id: string) => ordersApi.get(id))

export const supportAgent = ad.observe('support-agent', { kind: 'agent' }, async (message: string) => {
  const order = await lookupOrder('00048213')
  const res = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: [{ role: 'user', content: \`\${message}\\n\\nOrder: \${JSON.stringify(order)}\` }],
  })
  return res.choices[0].message.content
})

// Optional: start the run yourself to attach a conversation id, user id and tags.
await ad.trace({ name: 'support-request', sessionId: 'conv_42', userId: 'user_7', tags: ['prod'] }, () => supportAgent('Where is my order?'))
await ad.flush()   // in serverless handlers, before returning`}
          />
          <p>Context propagates with <code>AsyncLocalStorage</code>, so nested <code>observe</code> and <code>span</code> calls attach to the right parent without passing anything around. Works in Node 18+, Bun and Deno.</p>

          <h2 id="opentelemetry">OpenTelemetry</h2>
          <p>
            If your agent already emits OpenTelemetry spans (OpenLLMetry/Traceloop, OpenInference/Phoenix, the Vercel AI SDK&apos;s <code>experimental_telemetry</code>, or your own GenAI semantic-convention spans),
            point the OTLP exporter at AgentDecode. Both <code>http/protobuf</code> and <code>http/json</code> work, gzip included.
          </p>
          <CodeBlock
            lang="shell"
            code={`export OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=${url}/api/otlp/v1/traces
export OTEL_EXPORTER_OTLP_TRACES_HEADERS="Authorization=Bearer adk_…"`}
          />
          <p>Span kinds, models, token counts, prompts, completions, tool arguments and results, exceptions, and <code>session.id</code> / <code>user.id</code> are mapped automatically.</p>

          <h2 id="rest-api">REST API</h2>
          <p>All endpoints take <code>Authorization: Bearer adk_…</code>, accept bodies up to 5 MB (gzip allowed), and are idempotent: resending a span with the same <code>trace_id</code> and <code>span_id</code> updates it instead of duplicating it. Send a span once when it starts and again when it ends if you want running runs to show up live.</p>
          <h3>POST /api/v1/traces</h3>
          <CodeBlock
            lang="json"
            code={`{
  "spans": [{
    "trace_id": "run-8f2c",            // groups spans into one run (any string ≤ 128 chars)
    "span_id": "s1",
    "parent_span_id": null,            // null for the root step
    "name": "support-agent",
    "kind": "agent",                   // agent | llm | tool | retrieval | chain | other
    "status": "ok",                    // ok | error
    "status_message": null,            // the error message when status is "error"
    "start_time": "2026-12-07T10:00:00.000Z",   // ISO 8601, or epoch s / ms / µs / ns. Optional: defaults to now
    "end_time": "2026-12-07T10:00:02.310Z",     // or "duration_ms": 2310 instead
    "model": "gpt-4o-mini",            // LLM spans
    "input": [{"role": "user", "content": "Where is my order?"}],
    "output": {"role": "assistant", "content": "It ships Thursday."},
    "usage": {"input_tokens": 1180, "output_tokens": 64},
    "cost_usd": null,                  // computed from the model's list price when omitted
    "attributes": {"finish_reason": "stop"}
  }],
  "traces": [{
    "trace_id": "run-8f2c",
    "session_id": "conv_42",           // optional: groups runs into a conversation
    "user_id": "user_7",               // optional: your end user's id
    "release": "1.4.2",                // optional: your app version, to compare releases
    "tags": ["prod"],
    "metadata": {"plan": "pro"}
  }],
  "release": "1.4.2"                   // optional: applies to every trace in this request
}`}
          />
          <p>Responds <code>202</code> with <code>{'{"accepted": {"traces": 1, "spans": 1}}'}</code>, plus <code>dropped</code> counts when the daily limit or sampling left runs out (see <a href="#limits">Limits and sampling</a>). On <code>429</code> or <code>503</code>, retry after the <code>Retry-After</code> header. A <code>Retry-After</code> of hours means the daily limit is used up: the SDKs drop the batch rather than wait.</p>
          <h3>POST /api/v1/scores</h3>
          <p>Attach user feedback, test results or your own evals to a run. Sending the same name again replaces the value.</p>
          <CodeBlock lang="json" code={`{ "trace_id": "run-8f2c", "name": "thumbs_up", "value": 1, "comment": "solved my problem" }`} />

          <h2 id="read-api">Read API</h2>
          <p>
            Read your runs, issues and releases from scripts, notebooks or CI. Create a <strong>read key</strong> under Setup and settings (choose &ldquo;Read runs and issues&rdquo;).
            Read keys can&rsquo;t send runs and upload keys can&rsquo;t read, so the key inside your agent can never leak your data. Every response is JSON; times are ISO 8601 in UTC.
          </p>
          <h3>GET /api/v1/traces</h3>
          <p>Runs, newest first. Filters: <code>status</code> (<code>ok</code>, <code>error</code>, <code>running</code>, <code>flagged</code>), <code>release</code>, <code>session_id</code>, <code>user_id</code>, <code>tool</code> (with <code>tool_failed=true</code>), <code>model</code>, <code>q</code>, <code>since</code>, <code>until</code>. Up to <code>limit=200</code> per page; pass <code>next_cursor</code> back as <code>cursor</code> for the next page.</p>
          <CodeBlock lang="shell" code={`curl "${url}/api/v1/traces?status=flagged&since=2026-12-01T00:00:00Z&limit=100" \
  -H "Authorization: Bearer $AGENTDECODE_READ_KEY"`} />
          <h3>GET /api/v1/traces/&#123;trace_id&#125;</h3>
          <p>One run by the trace id your agent sent, with every step, the problems found and its scores.</p>
          <h3>GET /api/v1/issues</h3>
          <p>Grouped problems, most recently seen first, with daily counts for the last 14 days. <code>status</code>: <code>open</code> (default), <code>resolved</code>, <code>ignored</code> or <code>all</code>.</p>
          <h3>GET /api/v1/releases</h3>
          <p>Releases from the last 90 days, each compared with the one before it. Use it as a deploy check:</p>
          <CodeBlock lang="shell" code={`# Fail the pipeline when the newest release made the agent worse.
verdict=$(curl -s "${url}/api/v1/releases" -H "Authorization: Bearer $AGENTDECODE_READ_KEY" | jq -r '.data[0].verdict')
[ "$verdict" != "worse" ]`} />
          <h3>Download from the dashboard</h3>
          <p>The Runs and Issues pages have <strong>Download CSV</strong> and <strong>JSON</strong> links. A download holds what the page shows, filters included, up to 10,000 rows; use the read API for more. Spreadsheet formulas in your data are neutralized in CSV files.</p>

          <h2 id="limits">Limits and sampling</h2>
          <ul>
            <li><strong>Daily run limit.</strong> Each project accepts up to 10,000 new runs per UTC day by default (set <code>DAILY_RUN_LIMIT</code> on the server to change the default; admins can change it per project). Over the limit, uploads get <code>429</code> with <code>Retry-After</code> set to midnight UTC. Runs already accepted keep receiving their later steps, so a run is never cut in half.</li>
            <li><strong>Sampling.</strong> &ldquo;Keep this % of runs&rdquo; stores a share of new runs, decided by a hash of the trace id so every request for one run gets the same answer. Runs that include an error are always kept. When a run&rsquo;s first steps were sampled out and a later step fails, only the steps from the failing request onward are stored.</li>
            <li><strong>Request rate.</strong> Up to 40 requests a second per project, with bursts of 100.</li>
            <li>Setup and settings shows each day&rsquo;s accepted, refused and sampled-out runs for the last two weeks.</li>
          </ul>

          <h2 id="concepts">Traces, spans and issues</h2>
          <ul>
            <li><strong>Trace</strong>: one run of your agent, from request to answer. Its name, input, output, status and timing come from its root span unless you set them on the trace.</li>
            <li><strong>Span</strong>: one step inside a run: an LLM call, a tool call, a retrieval, or a step of your own. Spans nest through <code>parent_span_id</code>.</li>
            <li><strong>Session</strong>: runs that share a <code>session_id</code>, such as the turns of one conversation.</li>
            <li><strong>Issue</strong>: a problem found in one or more runs. Findings with the same cause share an issue, so you see one row with a count, not a flood. Resolve an issue and it reopens automatically if it happens again.</li>
          </ul>

          <h2 id="releases">Releases</h2>
          <p>Tag runs with the version of your app that produced them, and the <strong>Releases</strong> page compares each release with the one before it: runs with problems, failed runs, the slowest 5% of runs, cost per run, which issues are new or gone, how each tool&apos;s fail rate moved, and one run from each release side by side.</p>
          <ul>
            <li><strong>SDKs</strong>: set <code>AGENTDECODE_RELEASE=1.4.2</code>, or pass <code>release=</code> to the client. Without it, the SDKs use the git commit that Vercel, Render, Railway, Heroku or GitHub Actions provide.</li>
            <li><strong>OpenTelemetry</strong>: set the <code>service.version</code> resource attribute.</li>
            <li><strong>REST API</strong>: send <code>release</code> on the request or on each trace.</li>
          </ul>
          <p>A change only counts when it is both big enough and unlikely to be chance. Each release needs 20 runs first. Problem and failure rates must move by at least 2 percentage points and pass a two-proportion z-test at 95% confidence. Speed and cost are judged once each release has 50 runs: they must move by at least 25% and clear a significance test (the slowest-5% values&apos; confidence intervals don&apos;t overlap; cost passes a Welch test). With nothing changed, this says &ldquo;worse&rdquo; for about 5% of releases or fewer (see <code>VALIDATION.md</code> in the repository). When the newest release is clearly worse or better, the overview says so under the health line.</p>

          <h2 id="health">The health line</h2>
          <p>The top of each project&apos;s overview says whether your agent is OK right now. It looks at the last hour, or the last 24 hours if the last hour had fewer than 5 runs:</p>
          <ul>
            <li><strong>Failing</strong>: 10% or more of runs failed outright, or 25% or more had any problem.</li>
            <li><strong>Degraded</strong>: 5% or more had a problem, a new issue appeared, or the problem rate at least doubled compared with the 7 days before.</li>
            <li><strong>Healthy</strong>: none of the above.</li>
            <li><strong>Quiet</strong>: no runs in the last 24 hours. If your agent should be busy, it may have stopped sending.</li>
          </ul>
          <p>A few unlucky runs don&apos;t count: 1 problem in 12 runs is &ldquo;8%&rdquo;, but routine for most agents. A rate only crosses a line when AgentDecode is 95% sure it&apos;s above it, or when it&apos;s far above your agent&apos;s normal rate (double, 2+ points higher, and less than a 1% chance at the normal rate). A steady, healthy agent shows Degraded in about 1% of hours or fewer.</p>
          <p>When something is wrong it names the biggest cause: the tool failing most often, or the issue that hit the most runs. The <strong>Tools</strong> table below it lists every tool with its calls, failures and speed; click a number to see those runs.</p>

          <h2 id="detectors">What gets flagged</h2>
          <ul>
            <li><strong>Error</strong>: any span with status error. Grouped by step name and message, with ids, numbers, URLs and quoted values ignored.</li>
            <li><strong>False success</strong>: the last call to a tool failed (it raised, or returned <code>{'{"error": ...}'}</code>, <code>{'{"ok": false}'}</code>, <code>{'{"isError": true}'}</code>, a failed status or a 4xx/5xx code), yet the final answer says the task worked (&ldquo;Done&rdquo;, &ldquo;has been cancelled&rdquo;, &ldquo;I went ahead and refunded it&rdquo;) without admitting the failure. A claim about a different tool that did work doesn&apos;t count. Matching is by English wording, so it misses some phrasings and other languages; turn on the LLM judge to catch those.</li>
            <li><strong>Loop</strong>: a tool called 3 or more times in one run with the same input and the same result each time. Key order, extra spaces, timestamps and request ids don&apos;t make calls different; letter case does. Polling whose result changes is not a loop.</li>
            <li><strong>Empty answer</strong>: an LLM call that finished with no content and no tool calls.</li>
            <li><strong>Truncated</strong>: an LLM call that ran out of output tokens (finish or stop reason <code>length</code>, <code>max_tokens</code> or <code>max_output_tokens</code>, as OpenAI, Anthropic, Gemini, Bedrock and OpenTelemetry report it).</li>
            <li><strong>Slow call</strong>: an LLM call over 30 seconds.</li>
            <li><strong>Expensive run</strong>: a run costing more than $1.</li>
            <li><strong>Runaway run</strong>: more than 250 steps in one run.</li>
            <li><strong>Low quality</strong>: with the LLM judge on, a run scored below 0.5.</li>
          </ul>
          <p>These are the defaults. Each project can change them under Setup and settings. AI diagnosis and the LLM judge need an AI provider key on the server (see below); without one, everything else still works.</p>

          <h2 id="data">Your data</h2>
          <ul>
            <li>Runs contain whatever your agent sends: prompts, answers, tool inputs and outputs. Don&rsquo;t send secrets; redact them in your code before they reach the SDK.</li>
            <li>Runs are deleted after the project&rsquo;s retention period (30 days by default, up to 365).</li>
            <li>Nothing leaves the server unless you turn it on: AI diagnosis and the judge send a run to the AI provider you configure; alerts send a summary to the email or webhook you set.</li>
            <li>There are no analytics scripts, trackers or third-party cookies. The only cookie is your sign-in session.</li>
            <li>Deleting a project deletes its runs, issues, alerts and keys. Deleting your account deletes every workspace you are the only member of.</li>
          </ul>
          <p>More detail, with links to the code that does each thing, is on the <Link href="/security">security page</Link>.</p>

          <h2 id="architecture">How it is built</h2>
          <p>The parts that keep AgentDecode correct and fast as traffic grows, for anyone running or reviewing it:</p>
          <ul>
            <li><strong>Idempotent ingest.</strong> Runs are keyed by (project, trace id) and steps by (run, span id), and run totals are recomputed from steps rather than added up. Retries, duplicates and out-of-order delivery all end in the same state.</li>
            <li><strong>Transactional outbox.</strong> The jobs that analyze a run, check alerts and update totals are written in the same database transaction as the run, so a job exists exactly when its data does. Workers claim jobs with <code>FOR UPDATE SKIP LOCKED</code>; bursts for one run are debounced into one job.</li>
            <li><strong>Admission control.</strong> The daily limit is reserved with a single locked update per project and day, so concurrent servers can&rsquo;t overspend it; sampling is a pure function of the trace id, so it needs no shared state.</li>
            <li><strong>Hourly rollups.</strong> The overview reads one row per project-hour instead of scanning runs. Rows are rebuilt, never incremented, so repeating a rebuild is harmless; an hourly reconcile repairs any hour that is missing or out of date. Percentiles on the overview are estimated from a duration histogram; the health line and release comparison use exact values.</li>
            <li><strong>Keyset pagination.</strong> Lists and the read API page by (start time, id), so page 500 is as fast as page 1.</li>
            <li><strong>Least-privilege keys.</strong> Keys are per project and either upload or read, stored as SHA-256 hashes, and revoked within 30 seconds.</li>
            <li><strong>Audit log.</strong> Changes to keys, people, project settings, alerts and issue status are recorded with who made them, and shown to owners and admins on the Team page.</li>
          </ul>

          <h2 id="notifications">Notifications</h2>
          <p>Everyone in a workspace gets notifications in their <strong>Inbox</strong> without setting anything up, and without email:</p>
          <ul>
            <li><strong>New issue</strong> and <strong>Issue came back</strong>: a new kind of problem, or a resolved one happening again.</li>
            <li><strong>Alert</strong>: one of the project&rsquo;s alert rules fired (in addition to its email or webhook).</li>
            <li><strong>Worse release</strong>: the newest release is measurably worse than the one before (see <a href="#releases">Releases</a>).</li>
            <li><strong>Daily limit reached</strong>: the project started refusing runs for the day.</li>
            <li><strong>Daily summary</strong>: yesterday&rsquo;s runs, problem rate and new issues, per project, after midnight UTC.</li>
          </ul>
          <p>Each person picks which kinds they get under Account. <strong>Browser notifications</strong> can be turned on per browser there too; they appear while AgentDecode is open in a tab, including background tabs. Notifications are kept for 90 days. Example projects never notify.</p>

          <h2 id="alerts">Alerts</h2>
          <p>Alerts watch failure rate, p95 run time, spend over a window, or new and returning issues. They go to email (via Resend) or to any HTTPS webhook. Slack and Discord incoming webhooks display the message as-is. Each rule waits an hour after firing before it fires again, and rate alerts need at least 5 runs in the window.</p>

          <h2 id="self-hosting">Self-hosting</h2>
          <p>AgentDecode is a single Next.js app backed by Postgres. The quickest way to run it:</p>
          <CodeBlock lang="shell" code={`git clone https://github.com/sreemani0323/AgentDecode
cd AgentDecode
docker compose up -d        # app on :3000, Postgres 17 alongside`} />
          <p>Migrations run on startup. Without <code>DATABASE_URL</code>, the app uses an embedded Postgres (PGlite) in <code>.data/</code>, which is fine for local development and trying things out.</p>
          <h3>Configuration</h3>
          <ul>
            <li><code>DATABASE_URL</code>: Postgres connection string (Supabase, Neon, RDS, your own). Set <code>DATABASE_SSL=true</code> for managed providers that need TLS.</li>
            <li><code>APP_URL</code>: the public URL, used in emails, alerts and snippets.</li>
            <li><code>ANTHROPIC_API_KEY</code> or <code>OPENAI_API_KEY</code> (+ optional <code>OPENAI_BASE_URL</code> for Groq, OpenRouter, Ollama…) and <code>AI_MODEL</code>: turn on AI diagnosis and the LLM judge.</li>
            <li><code>RESEND_API_KEY</code>, <code>EMAIL_FROM</code>: email for alerts, invites and password resets.</li>
            <li><code>GOOGLE_CLIENT_ID</code>, <code>GOOGLE_CLIENT_SECRET</code>: turn on &ldquo;Log in with Google&rdquo;. Create an OAuth client (type: web application) in Google Cloud with the redirect URI <code>{url}/api/auth/google/callback</code>. Free.</li>
            <li><code>GITHUB_CLIENT_ID</code>, <code>GITHUB_CLIENT_SECRET</code>: turn on &ldquo;Log in with GitHub&rdquo;. Create an OAuth app on GitHub with the callback URL <code>{url}/api/auth/github/callback</code>. Free.</li>
            <li><code>PASSWORD_LOGIN</code>: email-and-password sign-in. By default it&rsquo;s on only when email is set up or no Google/GitHub sign-in is configured, since passwords can&rsquo;t be reset without email. Set <code>true</code> or <code>false</code> to choose.</li>
            <li><code>DISABLE_SIGNUPS=true</code>: only invited users can join. Invited people can still create an account with Google or GitHub, as long as the provider&rsquo;s verified email matches the invite.</li>
            <li><code>DAILY_RUN_LIMIT</code>: default new runs per project per UTC day (10,000). Projects can set their own.</li>
            <li><code>CRON_SECRET</code>: protects <code>/api/cron/worker</code>, which serverless hosts call to process background jobs.</li>
          </ul>
          <h3>Serverless (Vercel)</h3>
          <p>
            On Vercel there is no long-running process, so background work runs right after each ingest request and on a schedule.
            Migrations run during the build. Set <code>CRON_SECRET</code> and keep the daily cron entry in <code>vercel.json</code> (the free plan allows daily jobs). For alerts that react within minutes, call
            <code>{` ${url}/api/cron/worker`}</code> every minute from any scheduler with <code>Authorization: Bearer $CRON_SECRET</code>.
          </p>

          <h2 id="accounts">Accounts and sign-in</h2>
          <ul>
            <li>Sign in with email and password (at least 10 characters; common passwords are refused), or with Google or GitHub when they&rsquo;re configured. A Google or GitHub sign-in with the same verified email joins the existing account. If that account&rsquo;s email was never confirmed, its password is removed and its sessions are signed out first, so nobody can claim an address by signing up with it before its owner does.</li>
            <li>New accounts get a link to confirm their email (when email is configured). Opening a password reset link also confirms it. You can connect or disconnect Google and GitHub on the account page.</li>
            <li>Sessions last 30 days and are stored server-side, so signing out ends them everywhere they&rsquo;re used. Account settings lists your signed-in devices and can sign them out.</li>
            <li>Sign-in attempts are limited to 10 per 15 minutes for each email and network address. After that, one more attempt is allowed every 90 seconds.</li>
            <li>Without email configured, an admin can create a password reset link from the server: <code>npm run reset-link -- someone@example.com</code></li>
          </ul>
        </article>
      </div>
      <SiteFooter />
    </div>
  )
}
