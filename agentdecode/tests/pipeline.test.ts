import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

process.env.DATABASE_URL = 'pglite://memory'

const { getDb, closeDb } = await import('@/db')
const { issues, projects, traces, users, workspaces, spans, jobs, issueEvents } = await import('@/db/schema')
const { writeBatch } = await import('@/lib/ingest/write')
const { parseNativeBatch } = await import('@/lib/ingest/native')
const { drain, enqueue, claim, complete, nextDueIn } = await import('@/lib/jobs')
const { handlers } = await import('@/lib/processing')

type DB = Awaited<ReturnType<typeof getDb>>
let db: DB
let projectId: string

const span = (o: Record<string, unknown>) => ({ trace_id: 't1', name: 'step', start_time: '2026-01-01T00:00:00Z', end_time: '2026-01-01T00:00:01Z', ...o })
function batch(body: unknown) {
  const p = parseNativeBatch(body)
  if (!p.ok) throw new Error(p.error)
  return p.batch
}
async function runAllJobs() {
  await db.execute(`update jobs set run_at = now() - interval '1 second'` as never)
  return drain(db, handlers, { budgetMs: 5000 })
}

beforeAll(async () => {
  db = await getDb()
  const [ws] = await db.insert(workspaces).values({ name: 'W' }).returning()
  await db.insert(users).values({ email: 'a@b.co', passwordHash: 'x' })
  const [p] = await db.insert(projects).values({ workspaceId: ws.id, name: 'P' }).returning()
  projectId = p.id
})
afterAll(() => closeDb())

describe('ingest pipeline', () => {
  it('assembles a trace from out-of-order, duplicated batches', async () => {
    // Child arrives first, without its parent.
    await writeBatch(db, projectId, batch({ spans: [span({ span_id: 'c1', parent_span_id: 'root', name: 'llm', kind: 'llm', model: 'gpt-4o', usage: { input_tokens: 1000, output_tokens: 100 }, output: 'hi' })] }))
    let [t] = await db.select().from(traces).where(eq(traces.traceId, 't1'))
    expect(t.spanCount).toBe(1)
    // Parent arrives unfinished, then the same parent again finished (retry/duplicate).
    await writeBatch(db, projectId, batch({ spans: [span({ span_id: 'root', name: 'support-agent', kind: 'agent', end_time: null, input: { q: 'help' } })], traces: [{ trace_id: 't1', session_id: 'conv-9', tags: ['beta'] }] }))
    ;[t] = await db.select().from(traces).where(eq(traces.traceId, 't1'))
    expect(t.status).toBe('running')
    const final = span({ span_id: 'root', name: 'support-agent', kind: 'agent', end_time: '2026-01-01T00:00:03Z', output: 'done' })
    await writeBatch(db, projectId, batch({ spans: [final, final] }))
    ;[t] = await db.select().from(traces).where(eq(traces.traceId, 't1'))
    expect(t).toMatchObject({ name: 'support-agent', status: 'ok', spanCount: 2, llmCalls: 1, inputTokens: 1000, durationMs: 3000, sessionId: 'conv-9', input: { q: 'help' }, output: 'done', tags: ['beta'] })
    expect(t.costUsd).toBeCloseTo(0.0035)
  })

  it('detects failures, groups them into issues, and stays idempotent on re-analysis', async () => {
    const loop = [1, 2, 3, 4].map((i) => span({ trace_id: 't2', span_id: `tool${i}`, parent_span_id: 'r2', name: 'search_docs', kind: 'tool', input: { q: 'refund policy' } }))
    await writeBatch(db, projectId, batch({ spans: [span({ trace_id: 't2', span_id: 'r2', name: 'support-agent', status: 'error', status_message: 'Max iterations (10) reached' }), ...loop] }))
    await writeBatch(db, projectId, batch({ spans: [span({ trace_id: 't3', span_id: 'r3', name: 'support-agent', status: 'error', status_message: 'Max iterations (25) reached' })] }))
    await runAllJobs()
    await enqueue(db, 'analyze_trace', { tracePk: (await db.select().from(traces).where(eq(traces.traceId, 't2')))[0].id })
    await runAllJobs()

    const all = await db.select().from(issues).where(eq(issues.projectId, projectId))
    const exc = all.find((i) => i.type === 'exception')!
    expect(exc.occurrences).toBe(2) // two traces, one issue
    expect(all.find((i) => i.type === 'tool_loop')?.occurrences).toBe(1)
    const [t2] = await db.select().from(traces).where(eq(traces.traceId, 't2'))
    expect(t2.issueCount).toBe(2)
    expect((await db.select().from(issueEvents).where(eq(issueEvents.tracePk, t2.id))).length).toBe(2)
  })

  it('reopens resolved issues when they happen again', async () => {
    await db.update(issues).set({ status: 'resolved' }).where(eq(issues.type, 'exception'))
    await writeBatch(db, projectId, batch({ spans: [span({ trace_id: 't4', span_id: 'r4', name: 'support-agent', status: 'error', status_message: 'Max iterations (7) reached' })] }))
    await runAllJobs()
    const [exc] = await db.select().from(issues).where(eq(issues.type, 'exception'))
    expect(exc.status).toBe('open')
    expect(exc.occurrences).toBe(3)
  })

  it('cascades project deletion', async () => {
    const [ws] = await db.insert(workspaces).values({ name: 'X' }).returning()
    const [p] = await db.insert(projects).values({ workspaceId: ws.id, name: 'tmp' }).returning()
    await writeBatch(db, p.id, batch({ spans: [span({ trace_id: 'z', span_id: 'z' })] }))
    await db.delete(projects).where(eq(projects.id, p.id))
    expect(await db.select().from(spans).where(eq(spans.projectId, p.id))).toHaveLength(0)
  })
})

describe('job queue', () => {
  it('debounces by dedupe key and re-runs jobs enqueued while running', async () => {
    await db.delete(jobs)
    await enqueue(db, 'purge_retention', {}, { dedupeKey: 'k' })
    await enqueue(db, 'purge_retention', {}, { dedupeKey: 'k' })
    expect(await db.select().from(jobs)).toHaveLength(1)
    const [job] = await claim(db, 10)
    await enqueue(db, 'purge_retention', {}, { dedupeKey: 'k' }) // arrives mid-run
    await complete(db, job.id)
    const left = await db.select().from(jobs)
    expect(left).toHaveLength(1)
    expect(left[0].lockedUntil).toBeNull()
    const [again] = await claim(db, 10)
    await complete(db, again.id)
    expect(await db.select().from(jobs)).toHaveLength(0)
  })

  it('retries failures with backoff and stops at max attempts', async () => {
    await enqueue(db, 'eval_trace', { tracePk: '00000000-0000-0000-0000-000000000000' }, { maxAttempts: 1 })
    const ran = await drain(db, { eval_trace: async () => { throw new Error('nope') } }, { budgetMs: 1000 })
    expect(ran).toBe(1)
    const [j] = await db.select().from(jobs)
    expect(j.lastError).toBe('nope')
    expect(await claim(db, 10)).toHaveLength(0)
  })

  it('reports when the next job is due, so serverless uploads can wait for their alert check', async () => {
    await db.delete(jobs)
    expect(await nextDueIn(db, 30_000)).toBeNull()
    await enqueue(db, 'check_alerts', { projectId }, { dedupeKey: 'due-test', delayMs: 15_000 })
    const wait = await nextDueIn(db, 30_000)
    expect(wait).toBeGreaterThan(10_000)
    expect(wait).toBeLessThanOrEqual(15_000)
    expect(await nextDueIn(db, 5_000)).toBeNull()
    await db.delete(jobs)
  })
})

describe('dashboard queries', () => {
  it('counts tool failures, including errors returned without raising, and filters runs by tool', async () => {
    const { toolStats, healthInput, listTraces } = await import('@/lib/queries')
    const [ws] = await db.insert(workspaces).values({ name: 'Q' }).returning()
    const [p] = await db.insert(projects).values({ workspaceId: ws.id, name: 'Q' }).returning()
    const now = Date.now()
    const at = (s: number) => new Date(now - 60_000 + s * 1000).toISOString()
    for (let i = 0; i < 6; i++) {
      const fail = i < 3
      await writeBatch(db, p.id, batch({ spans: [
        { trace_id: `q${i}`, span_id: 'root', name: 'agent', kind: 'agent', start_time: at(0), end_time: at(5), output: fail ? 'Done. Your order has been cancelled.' : 'Your order is on its way.' },
        { trace_id: `q${i}`, span_id: 'c', parent_span_id: 'root', name: 'cancel_order', kind: 'tool', start_time: at(1), end_time: at(2), output: fail ? { error: 'E_STATE' } : { ok: true } },
        { trace_id: `q${i}`, span_id: 'l', parent_span_id: 'root', name: 'lookup_order', kind: 'tool', start_time: at(2), end_time: at(3), output: { id: '1' } },
      ] }))
    }
    await runAllJobs()

    const stats = await toolStats(p.id, new Date(now - 3_600_000), new Date(now - 7_200_000))
    expect(stats[0]).toMatchObject({ name: 'cancel_order', calls: 6, failed: 3, failedRuns: 3, failRate: 50 })
    expect(stats[1]).toMatchObject({ name: 'lookup_order', calls: 6, failed: 0 })

    const failedRuns = await listTraces(p.id, { tool: 'cancel_order', toolFailed: true })
    expect(failedRuns.rows).toHaveLength(3)
    expect((await listTraces(p.id, { tool: 'lookup_order' })).rows).toHaveLength(6)

    const h = await healthInput(p.id)
    expect(h).toMatchObject({ window: '1h', runs: 6, withProblems: 3, worstTool: { name: 'cancel_order', calls: 6, failed: 3 } })
    const found = await db.select().from(issues).where(eq(issues.projectId, p.id))
    expect(found.map((x) => x.type)).toContain('false_success')
  })
})

describe('releases', () => {
  it('records the release from the batch, the trace or OTLP-style attributes, and compares releases', async () => {
    const { releaseStats, releaseIssues, sampleRuns, listTraces, issueFirstRelease } = await import('@/lib/queries')
    const [ws] = await db.insert(workspaces).values({ name: 'R' }).returning()
    const [p] = await db.insert(projects).values({ workspaceId: ws.id, name: 'R' }).returning()
    const now = Date.now()
    const at = (s: number) => new Date(now - 600_000 + s * 1000).toISOString()
    // Release 1.5 runs start later, as they would after a deploy.
    const run = (id: string, fail: boolean, o: Record<string, unknown> = {}) => ({
      spans: [
        { trace_id: id, span_id: 'root', name: 'agent', kind: 'agent', start_time: at(id.startsWith('b') ? 60 : 0), end_time: at(id.startsWith('b') ? 65 : 5), output: fail ? 'Done, cancelled.' : 'Here you go.' },
        { trace_id: id, span_id: 'c', parent_span_id: 'root', name: 'cancel_order', kind: 'tool', start_time: at(id.startsWith('b') ? 61 : 1), end_time: at(id.startsWith('b') ? 62 : 2), output: fail ? { error: 'E_STATE' } : { ok: true } },
      ],
      ...o,
    })
    for (let i = 0; i < 3; i++) await writeBatch(db, p.id, batch(run(`a${i}`, false, { release: '1.4' })))
    await writeBatch(db, p.id, batch(run('b0', true, { release: '1.5' })))
    await writeBatch(db, p.id, batch({ ...run('b1', true), traces: [{ trace_id: 'b1', release: '1.5' }] }))
    await writeBatch(db, p.id, batch({ ...run('b2', false), traces: [{ trace_id: 'b2', metadata: { release: '1.5' } }] }))
    await runAllJobs()

    const stats = await releaseStats(p.id)
    expect(stats.map((s) => [s.release, s.runs, s.problems])).toEqual([['1.5', 3, 2], ['1.4', 3, 0]])
    expect((await listTraces(p.id, { release: '1.5' })).rows).toHaveLength(3)

    const issuesByRelease = await releaseIssues(p.id, '1.4', '1.5')
    const fs = issuesByRelease.find((i) => i.type === 'false_success')!
    expect([fs.baseRuns, fs.headRuns]).toEqual([0, 2])
    expect(await issueFirstRelease(p.id, fs.id)).toBe('1.5')

    const s = await sampleRuns(p.id, '1.4', '1.5')
    expect(s.head?.issueCount).toBeGreaterThan(0)
    expect(s.base?.issueCount).toBe(0)
    expect(s.head?.steps.map((x) => [x.name, x.failed])).toEqual([['agent', false], ['cancel_order', true]])
  })
})
