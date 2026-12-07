# AgentDecode

**Catch the failures your AI agent doesn't report.**

Agents rarely crash. They loop on the same tool call, return an empty answer, get cut off at the token limit, quietly hit a rate limit three layers down, or burn $4 on one run. AgentDecode traces every run, finds those failures automatically, and groups them into issues, so you fix root causes instead of reading logs.

It works like an error tracker for agents:

- **Traces.** See every step of a run (LLM calls, tool calls, retrieval, sub-agents) as a tree and a waterfall, with inputs, outputs, tokens, cost and timing.
- **Detectors.** Built-in checks flag errors (including propagated ones, reported once), tool loops, empty and truncated LLM output, slow calls, runaway runs and expensive runs. Thresholds are per project.
- **Issues.** Findings with the same root cause group into one issue, with a 14-day trend, affected users and a playbook. Resolved issues reopen if they come back.
- **AI diagnosis and judge (optional).** An LLM reads the latest failing run and proposes a cause and fix. It can also score every run for quality.
- **Alerts.** Email or Slack/Discord/any webhook on new issues, failure rate, p95 latency or spend.
- **Teams.** Workspaces, projects, roles, invites, API keys and data retention.

How accurate is it? [VALIDATION.md](VALIDATION.md) measures the detectors, release comparison and health line on labelled runs, including runs never used for tuning, with every number reproducible.

## Send traces

Python:

```python
pip install agentdecode

from agentdecode import AgentDecode, observe

ad = AgentDecode()                         # AGENTDECODE_API_KEY, AGENTDECODE_BASE_URL
openai = ad.wrap_openai(OpenAI())          # every LLM call becomes a span

@observe(kind="tool")
def lookup_order(order_id: str): ...

@observe(kind="agent")
def support_agent(message: str) -> str: ...
```

TypeScript:

```ts
import { AgentDecode } from '@agentdecode/sdk'

const ad = new AgentDecode()               // AGENTDECODE_API_KEY, AGENTDECODE_BASE_URL
const openai = ad.wrapOpenAI(new OpenAI())

export const supportAgent = ad.observe('support-agent', { kind: 'agent' }, async (message: string) => {
  const order = await ad.span('lookup_order', { kind: 'tool' }, () => lookup(message))
  // ...
})
```

**Already on OpenTelemetry** (OpenLLMetry, OpenInference, the Vercel AI SDK and others)? You don't need the SDK. Point the exporter at AgentDecode:

```bash
OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=https://<your-host>/api/otlp/v1/traces
OTEL_EXPORTER_OTLP_TRACES_HEADERS="Authorization=Bearer adk_..."
```

OTLP/HTTP accepts both JSON and protobuf, gzip or not. GenAI semantic conventions are mapped to models, tokens, messages and span kinds.

You can also call the HTTP API directly: `POST /api/v1/traces` and `POST /api/v1/scores`. The in-app docs at `/docs` have the full reference.

## See it work

[`examples/`](examples/) has a support agent that sends real runs to your server. `python support_agent.py --offline --break loop` needs no LLM key and produces a run that AgentDecode flags as a loop. See [`examples/README.md`](examples/README.md).

The UI's design decisions (color, type, timing, notifications) and the reasons for each are in [`agentdecode/DESIGN.md`](agentdecode/DESIGN.md).

## Run it

### Locally (no database setup)

```bash
cd agentdecode
npm install
npm run dev          # http://localhost:3000, embedded Postgres (PGlite) in .data/
npm run seed         # optional: demo account with 160 sample runs
```

### Docker (app + Postgres 17)

```bash
docker compose up -d
```

### Vercel + managed Postgres (Neon, Supabase, RDS)

Set the Vercel project root to `agentdecode`, and set `DATABASE_URL` (plus `DATABASE_SSL=true` if your provider needs it), `APP_URL` and `CRON_SECRET`. Migrations run during the Vercel build (`vercel-build`). Background jobs run right after each ingest request, and `vercel.json` schedules `/api/cron/worker` once a day, which the free Hobby plan allows. For alerts on a tighter schedule, call that URL every few minutes from any free scheduler (for example cron-job.org) with `Authorization: Bearer $CRON_SECRET`.

`agentdecode/.env.example` lists every setting. All integrations (AI, email) are optional; without them the related features say so in the UI and everything else works.

## Architecture

```
agents ──SDK / OTLP──▶  POST /api/v1/traces, /api/otlp/v1/traces
                          │  auth (hashed API keys) · rate limit · validate · normalize
                          ▼
                    Postgres: traces, spans (idempotent upserts)
                          │  + jobs table, written in the same transaction (outbox)
                          ▼
                    worker (in-process, standalone `npm run worker`, or cron)
                          │  claim with SKIP LOCKED · debounce per trace · retry with backoff
                          ▼
         detectors ─▶ issues (fingerprint grouping, reopen) ─▶ alerts (email / webhook)
         LLM judge  ─▶ scores                                  retention purge
                          ▼
                    Next.js dashboard (server components, server actions)
```

- **One deployable.** A Next.js 16 app (App Router) with Postgres as the only dependency. The job queue is a table, so there's no Redis or broker to run.
- **Ingest is fast and idempotent.** Spans can arrive out of order, in any batch, more than once. Trace aggregates are recomputed in SQL from the spans, and analysis is debounced per trace so a long run is analyzed once it settles.
- **Workers scale horizontally.** Jobs are claimed with `FOR UPDATE SKIP LOCKED`, with lock expiry and exponential backoff.
- **Security.** Passwords use scrypt. Session tokens and API keys are stored only as SHA-256 hashes. Webhook targets are checked against private networks (SSRF). Every query is scoped to the caller's workspace, and security headers are set.

## Repository

| Path | What |
| --- | --- |
| `agentdecode/` | The web app: ingest API, worker, dashboard, docs, landing page |
| `agentdecode/src/lib/detectors.ts` | Failure detectors (pure, unit-tested) |
| `agentdecode/src/lib/ingest/` | Native and OTLP (JSON + protobuf) ingest |
| `agentdecode/src/lib/processing.ts` | Analysis, issue grouping, judge, diagnosis, alerts, retention |
| `agentdecode/drizzle/` | SQL migrations |
| `sdks/python/` | Python SDK (`agentdecode`): zero dependencies, sync, async and generators |
| `sdks/typescript/` | TypeScript SDK (`@agentdecode/sdk`): zero dependencies, Node 18+ |
| `agentdecode/validation/` | Labelled runs and the scripts behind [VALIDATION.md](VALIDATION.md) |
| `examples/` | A real tool-calling agent you can break on purpose (loop, cut-off, error), with or without an LLM key |

## Development

```bash
cd agentdecode
npm run typecheck && npm test && npm run build
cd ../sdks/typescript && npm install && npm test
cd ../python && pip install -e ".[dev]" && pytest
```

After changing `src/db/schema.ts`, run `npm run db:generate` to write a new migration.

## License

MIT
