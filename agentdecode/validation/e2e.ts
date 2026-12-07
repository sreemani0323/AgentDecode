/**
 * End to end through a running server: every labelled scenario (all three sets) is uploaded over
 * HTTP with an upload key, processed by the real job queue and detectors, and read back with a read
 * key. Checks that what the server reports matches the in-process detectors, and measures how long
 * a problem takes to show up in the API after the upload returns.
 *
 *   AD_BASE_URL=http://localhost:3000 AD_UPLOAD_KEY=adk_… AD_READ_KEY=adk_… \
 *     npx tsx validation/e2e.ts [seedsPerScenario=3] [--json out.json]
 *
 * Use a project made for this: it adds a few hundred runs.
 */
import { runDetectors } from './detect-core'
import { HOLDOUT } from './holdout'
import { HOLDOUT2 } from './holdout2'
import { rng, SCENARIOS, type Wire } from './scenarios'

const BASE = process.env.AD_BASE_URL ?? 'http://localhost:3000'
const UP = process.env.AD_UPLOAD_KEY
const READ = process.env.AD_READ_KEY
if (!UP || !READ) throw new Error('Set AD_UPLOAD_KEY and AD_READ_KEY (see .data/validation-keys.env)')
const SEEDS = Number(process.argv[2]) || 3
const jsonOut = process.argv.includes('--json') ? process.argv[process.argv.indexOf('--json') + 1] : null
const RUN_ID = Date.now().toString(36)

/** Move a run's timestamps so it ends just now (scenarios are built on 2026-12-01). */
function shiftToNow(spans: Wire[], endAt: number): Wire[] {
  const ends = spans.map((s) => Date.parse(String(s.end_time ?? s.start_time)))
  const delta = endAt - Math.max(...ends)
  const shift = (v: unknown) => (typeof v === 'string' ? new Date(Date.parse(v) + delta).toISOString() : v)
  return spans.map((s) => ({ ...s, start_time: shift(s.start_time), end_time: shift(s.end_time) }))
}

interface Sent { traceId: string; scenario: string; set: string; expected: string[]; local: string[]; sentAt: number; server?: string[]; issueAt?: number }

const sets = [
  ['dev', SCENARIOS],
  ['holdout', HOLDOUT],
  ['holdout2', HOLDOUT2],
] as const
const runs: (Sent & { spans: Wire[] })[] = []
let i = 0
for (const [set, list] of sets)
  for (const sc of list)
    for (let seed = 1; seed <= SEEDS; seed++) {
      const traceId = `e2e-${RUN_ID}-${sc.id}-${seed}`
      const spans = shiftToNow(sc.build(traceId, rng(seed * 104729 + i++)), Date.now() - 60_000 + i * 50)
      runs.push({ traceId, scenario: sc.id, set, expected: sc.expect.filter((l) => l !== 'wrong_answer'), local: [...runDetectors(spans)].sort(), sentAt: 0, spans })
    }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let throttled = 0
/** Like a well-behaved client: on 429, waits as long as Retry-After says (up to 10 s) and retries. */
async function http(method: string, path: string, key: string, body?: unknown): Promise<{ status: number; json: any }> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${BASE}${path}`, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    const text = await res.text()
    if (res.status === 429 && attempt < 10) {
      throttled++
      await sleep(Math.min(10, Number(res.headers.get('retry-after')) || 1) * 1000)
      continue
    }
    return { status: res.status, json: text ? JSON.parse(text) : null }
  }
}

// ─── Upload ────────────────────────────────────────────────────────────────
console.log(`Uploading ${runs.length} runs (${SEEDS} per scenario) to ${BASE} …`)
const postMs: number[] = []
const BATCH = 20
for (let b = 0; b < runs.length; b += BATCH) {
  const chunk = runs.slice(b, b + BATCH)
  const t0 = performance.now()
  const res = await http('POST', '/api/v1/traces', UP, { spans: chunk.flatMap((r) => r.spans) })
  postMs.push(performance.now() - t0)
  if (res.status !== 200 && res.status !== 202) throw new Error(`Upload failed: ${res.status} ${JSON.stringify(res.json)}`)
  const now = Date.now()
  for (const r of chunk) r.sentAt = now
}

// ─── Read back ─────────────────────────────────────────────────────────────
// Faulty runs: poll until their problems show up (time to issue). Then give the queue a few
// seconds and read every run once more for the final comparison.
const pending = new Set(runs.filter((r) => r.local.length > 0))
const deadline = Date.now() + 120_000
while (pending.size && Date.now() < deadline) {
  await Promise.all(
    [...pending].slice(0, 25).map(async (r) => {
      const res = await http('GET', `/api/v1/traces/${encodeURIComponent(r.traceId)}`, READ)
      if (res.status === 200 && res.json.data.problems.length > 0) {
        r.issueAt = Date.now()
        pending.delete(r)
      }
    }),
  )
  await sleep(200)
}
await sleep(5000)
for (let b = 0; b < runs.length; b += 25)
  await Promise.all(
    runs.slice(b, b + 25).map(async (r) => {
      const res = await http('GET', `/api/v1/traces/${encodeURIComponent(r.traceId)}`, READ)
      r.server = res.status === 200 ? [...new Set<string>(res.json.data.problems.map((p: { type: string }) => p.type))].sort() : ['<missing>']
    }),
  )

// ─── Report ────────────────────────────────────────────────────────────────
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, k) => x === b[k])
const agree = runs.filter((r) => same(r.local, r.server!))
const disagree = runs.filter((r) => !same(r.local, r.server!))
const latencies = runs.filter((r) => r.issueAt).map((r) => r.issueAt! - r.sentAt).sort((a, b) => a - b)
const q = (xs: number[], p: number) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(p * xs.length))] : NaN)
const missing = runs.filter((r) => r.server?.includes('<missing>')).length
const neverShown = runs.filter((r) => r.local.length > 0 && !r.issueAt).length

console.log(`\nRuns uploaded: ${runs.length} in ${postMs.length} requests; upload p50 ${Math.round(q(postMs.slice().sort((a, b) => a - b), 0.5))} ms, max ${Math.round(Math.max(...postMs))} ms`)
console.log(`Runs readable through the read API: ${runs.length - missing}/${runs.length} (requests throttled with 429 and retried: ${throttled})`)
console.log(`Server findings identical to in-process detectors: ${agree.length}/${runs.length}`)
for (const r of disagree.slice(0, 20)) console.log(`  differs: ${r.scenario}  local=[${r.local}] server=[${r.server}]`)
console.log(`Faulty runs whose problems showed up in the API: ${latencies.length}/${latencies.length + neverShown}`)
console.log(`Time from upload response to problem visible in API: p50 ${q(latencies, 0.5)} ms, p95 ${q(latencies, 0.95)} ms, max ${latencies.at(-1)} ms`)

// ─── Latency at rest: one faulty run at a time, nothing else queued ─────────
const probe: number[] = []
const sc = SCENARIOS.find((s) => s.id === 'exception.tool')!
for (let k = 0; k < 8; k++) {
  const traceId = `e2e-${RUN_ID}-probe-${k}`
  await http('POST', '/api/v1/traces', UP, { spans: shiftToNow(sc.build(traceId, rng(k + 1)), Date.now()) })
  const t0 = Date.now()
  while (Date.now() - t0 < 60_000) {
    const res = await http('GET', `/api/v1/traces/${encodeURIComponent(traceId)}`, READ)
    if (res.status === 200 && res.json.data.problems.length > 0) break
    await sleep(100)
  }
  probe.push(Date.now() - t0)
}
probe.sort((a, b) => a - b)
console.log(`One run at a time (no backlog), upload → problem visible: p50 ${q(probe, 0.5)} ms, max ${probe.at(-1)} ms  [${probe.join(', ')}]`)

if (jsonOut) {
  const { writeFileSync } = await import('node:fs')
  writeFileSync(
    jsonOut,
    JSON.stringify({ base: BASE, runs: runs.length, seeds: SEEDS, postMs, missing, throttled, agree: agree.length, disagree: disagree.map(({ spans: _s, ...r }) => r), latencies, probe }, null, 2),
  )
}
