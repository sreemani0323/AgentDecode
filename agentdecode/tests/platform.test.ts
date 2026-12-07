import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

process.env.DATABASE_URL = 'pglite://memory'

const { getDb, closeDb } = await import('@/db')
const { apiKeys, projects, projectUsage, traceRollups, workspaces } = await import('@/db/schema')
const { writeBatch } = await import('@/lib/ingest/write')
const { parseNativeBatch } = await import('@/lib/ingest/native')
const { admitBatch, sampleScore, secondsUntilUtcMidnight, policyFor } = await import('@/lib/ingest/admit')
const { drain } = await import('@/lib/jobs')
const { handlers } = await import('@/lib/processing')
const { histQuantile, bucketIndex, HIST_SIZE, reconcileRollups } = await import('@/lib/rollups')
const { toCsv, parseTraceQuery } = await import('@/lib/read-api')
const { describeAudit } = await import('@/lib/audit')
const { generateApiKey } = await import('@/lib/crypto')

type DB = Awaited<ReturnType<typeof getDb>>
let db: DB

function batch(body: unknown) {
  const p = parseNativeBatch(body)
  if (!p.ok) throw new Error(p.error)
  return p.batch
}
const run = (id: string, o: Record<string, unknown> = {}) => ({ trace_id: id, span_id: `${id}-root`, name: 'agent', kind: 'agent', start_time: new Date(Date.now() - 60_000).toISOString(), end_time: new Date(Date.now() - 58_000).toISOString(), ...o })
async function newProject(settings = {}) {
  const [ws] = await db.insert(workspaces).values({ name: 'W' }).returning()
  const [p] = await db.insert(projects).values({ workspaceId: ws.id, name: 'P', settings }).returning()
  return p.id
}
async function runAllJobs() {
  await db.execute(`update jobs set run_at = now() - interval '1 second'` as never)
  await drain(db, handlers, { budgetMs: 5000 })
  await db.execute(`update jobs set run_at = now() - interval '1 second'` as never)
  await drain(db, handlers, { budgetMs: 5000 })
}

beforeAll(async () => {
  db = await getDb()
})
afterAll(() => closeDb())

describe('admission: daily run limit and sampling', () => {
  it('accepts up to the limit, refuses the rest, and keeps accepting later steps of accepted runs', async () => {
    const projectId = await newProject()
    const policy = { dailyRunLimit: 3, sampleRate: 1 }
    const a = await admitBatch(db, projectId, batch({ spans: ['a', 'b', 'c', 'd', 'e'].map((id) => run(id)) }), policy)
    expect(a).toMatchObject({ newRuns: 5, limited: 2, sampledOut: 0 })
    expect(a.batch.spans.map((s) => s.traceId)).toEqual(['a', 'b', 'c'])
    expect(a.retryAfterSec).toBeGreaterThan(0)
    await writeBatch(db, projectId, a.batch)

    // A later step of run "a" still gets in; a new run "f" does not.
    const b = await admitBatch(db, projectId, batch({ spans: [run('a', { span_id: 'a-2', parent_span_id: 'a-root' }), run('f')] }), policy)
    expect(b.batch.spans.map((s) => s.spanId)).toEqual(['a-2'])
    expect(b.limited).toBe(1)

    const [u] = await db.select().from(projectUsage).where(eq(projectUsage.projectId, projectId))
    expect(u).toMatchObject({ runs: 3, limited: 3, spans: 4 })
  })

  it('samples by trace id, the same way every time, and never drops runs with an error', async () => {
    const projectId = await newProject()
    const ids = Array.from({ length: 400 }, (_, i) => `s${i}`)
    const policy = { dailyRunLimit: 100_000, sampleRate: 0.25 }
    const spans = ids.map((id, i) => run(id, i < 10 ? { status: 'error' } : {}))
    const a = await admitBatch(db, projectId, batch({ spans }), policy)
    const kept = new Set(a.batch.spans.map((s) => s.traceId))
    for (let i = 0; i < 10; i++) expect(kept.has(`s${i}`)).toBe(true)
    expect(kept.size).toBeGreaterThan(60)
    expect(kept.size).toBeLessThan(150)
    expect(a.sampledOut).toBe(400 - kept.size)
    for (const id of kept) if (Number(id.slice(1)) >= 10) expect(sampleScore(id)).toBeLessThan(0.25)
    expect(sampleScore('abc')).toBe(sampleScore('abc'))
  })

  it('reads policy from project settings with safe defaults', () => {
    expect(policyFor({})).toEqual({ dailyRunLimit: 10_000, sampleRate: 1 })
    expect(policyFor({ dailyRunLimit: 50, sampleRate: 0.1 })).toEqual({ dailyRunLimit: 50, sampleRate: 0.1 })
    expect(policyFor({ sampleRate: 7 }).sampleRate).toBe(1)
    expect(secondsUntilUtcMidnight(new Date('2026-12-07T23:59:00Z'))).toBe(60)
  })
})

describe('read API and key scopes', () => {
  it('lets a read key list and fetch runs, and keeps upload and read keys apart', async () => {
    const projectId = await newProject()
    await writeBatch(db, projectId, batch({ release: '2.0', spans: [run('r1'), run('r2', { status: 'error', status_message: 'boom' })] }))
    const read = generateApiKey()
    const upload = generateApiKey()
    await db.insert(apiKeys).values([
      { projectId, name: 'read', prefix: read.prefix, keyHash: read.hash, scope: 'read' },
      { projectId, name: 'up', prefix: upload.prefix, keyHash: upload.hash },
    ])
    const traces = await import('@/app/api/v1/traces/route')
    const one = await import('@/app/api/v1/traces/[traceId]/route')
    const releases = await import('@/app/api/v1/releases/route')
    const req = (url: string, key: string, init: RequestInit = {}) => new Request(`http://x${url}`, { ...init, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' } })

    const list = await traces.GET(req('/api/v1/traces?status=error', read.key))
    expect(list.status).toBe(200)
    const body = await list.json()
    expect(body.data).toHaveLength(1)
    expect(body.data[0]).toMatchObject({ trace_id: 'r2', status: 'error', has_problems: true, release: '2.0' })

    const detail = await one.GET(req('/api/v1/traces/r2', read.key), { params: Promise.resolve({ traceId: 'r2' }) })
    expect((await detail.json()).data.steps[0]).toMatchObject({ span_id: 'r2-root', status: 'error', status_message: 'boom' })

    expect((await releases.GET(req('/api/v1/releases', read.key))).status).toBe(200)
    expect((await traces.GET(req('/api/v1/traces', upload.key))).status).toBe(403)
    expect((await traces.POST(req('/api/v1/traces', read.key, { method: 'POST', body: JSON.stringify({ spans: [run('x')] }) }))).status).toBe(403)
    expect((await traces.GET(req('/api/v1/traces?limit=5000', read.key))).status).toBe(400)
  })

  it('parses filters and rejects bad ones', () => {
    expect(parseTraceQuery(new URLSearchParams('status=flagged&release=1.2&since=2026-01-01T00:00:00Z&limit=10'))).toMatchObject({ status: 'flagged', release: '1.2', limit: 10 })
    expect(parseTraceQuery(new URLSearchParams('status=nope'))).toMatch(/status/)
    expect(parseTraceQuery(new URLSearchParams('since=yesterday'))).toMatch(/since/)
  })
})

describe('export', () => {
  it('quotes CSV cells and defuses spreadsheet formulas', () => {
    const csv = toCsv([{ a: 'plain', b: 'has, comma', c: 'say "hi"', d: '=HYPERLINK("x")', e: -3.5, f: ['x', 'y'] }])
    expect(csv).toBe('a,b,c,d,e,f\r\nplain,"has, comma","say ""hi""","\'=HYPERLINK(""x"")",-3.5,x y\r\n')
  })
})

describe('audit log', () => {
  it('describes events in plain language', () => {
    expect(describeAudit('key.revoked', 'production', {})).toBe('revoked the API key “production”')
    expect(describeAudit('key.created', 'ci', { scope: 'read' })).toBe('created a read API key “ci”')
    expect(describeAudit('project.updated', 'Bot', { changed: ['dailyRunLimit', 'sampleRate'], before: { dailyRunLimit: 10000, sampleRate: 1 }, after: { dailyRunLimit: 2, sampleRate: 0.25 } })).toBe('changed “Bot”: daily run limit 10,000 → 2, kept runs 100% → 25%')
  })
})

describe('hourly rollups', () => {
  it('estimates percentiles from the histogram', () => {
    const h = new Array(HIST_SIZE).fill(0)
    h[bucketIndex(100)] = 90 // 0–250ms
    h[bucketIndex(4000)] = 10 // 3–5s
    expect(histQuantile(h, 0.5)).toBeLessThan(250)
    const p95 = histQuantile(h, 0.95)!
    expect(p95).toBeGreaterThanOrEqual(3000)
    expect(p95).toBeLessThanOrEqual(5000)
    expect(histQuantile(new Array(HIST_SIZE).fill(0), 0.95)).toBeNull()
  })

  it('follows runs after analysis and matches the raw totals on the overview', async () => {
    const projectId = await newProject()
    await writeBatch(db, projectId, batch({ spans: [run('h1'), run('h2'), run('h3', { status: 'error' })] }))
    await runAllJobs()
    const rows = await db.select().from(traceRollups).where(eq(traceRollups.projectId, projectId))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ runs: 3, errors: 1 })

    const { overview } = await import('@/lib/queries')
    const o = await overview(projectId, '24h')
    expect(o.cur).toMatchObject({ runs: 3, errors: 1, withIssues: 1 })
    expect(o.series.reduce((a, s) => a + s.ok + s.errors + s.flagged, 0)).toBe(3)

    // Reconcile rebuilds a lost row and leaves fresh ones alone.
    await db.delete(traceRollups).where(eq(traceRollups.projectId, projectId))
    expect(await reconcileRollups(db, { projectId })).toBe(1)
    expect(await reconcileRollups(db, { projectId })).toBe(0)
  })
})
