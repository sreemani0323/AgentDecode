import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

process.env.DATABASE_URL = 'pglite://memory'

const { getDb, closeDb } = await import('@/db')
const { memberships, notifications, projects, users, workspaces } = await import('@/db/schema')
const { writeBatch } = await import('@/lib/ingest/write')
const { parseNativeBatch } = await import('@/lib/ingest/native')
const { drain } = await import('@/lib/jobs')
const { handlers } = await import('@/lib/processing')
const { reconcileRollups } = await import('@/lib/rollups')
const n = await import('@/lib/notifications')

type DB = Awaited<ReturnType<typeof getDb>>
let db: DB
let alice: string
let bob: string
let ws: string

function batch(body: unknown) {
  const p = parseNativeBatch(body)
  if (!p.ok) throw new Error(p.error)
  return p.batch
}
async function runAllJobs() {
  for (let i = 0; i < 3; i++) {
    await db.execute(`update jobs set run_at = now() - interval '1 second'` as never)
    await drain(db, handlers, { budgetMs: 5000 })
  }
}
const mine = (userId: string, projectId: string) => db.select().from(notifications).where(eq(notifications.userId, userId)).then((r) => r.filter((x) => x.projectId === projectId))

beforeAll(async () => {
  db = await getDb()
  const [w] = await db.insert(workspaces).values({ name: 'W' }).returning()
  ws = w.id
  const [a] = await db.insert(users).values({ email: 'alice@x.co' }).returning()
  const [b] = await db.insert(users).values({ email: 'bob@x.co', notificationPrefs: { muted: ['digest'] } }).returning()
  alice = a.id
  bob = b.id
  await db.insert(memberships).values([{ workspaceId: ws, userId: alice, role: 'owner' }, { workspaceId: ws, userId: bob }])
})
afterAll(() => closeDb())

const project = async (o: { isExample?: boolean } = {}) => (await db.insert(projects).values({ workspaceId: ws, name: 'Bot', ...o }).returning())[0].id

describe('notifications', () => {
  it('fans out to members, respects mutes, and creates each one once', async () => {
    const p = await project()
    const msg = { kind: 'digest' as const, title: 'Summary', link: `/app/${p}`, dedupeKey: 'digest:2026-12-01' }
    expect(await n.notifyProject(db, p, msg)).toBe(1) // bob muted digests
    expect(await n.notifyProject(db, p, msg)).toBe(0) // same key: nothing new
    expect(await n.notifyProject(db, p, { ...msg, kind: 'alert', dedupeKey: 'alert:1' })).toBe(2)
    expect(await n.unreadCount(db, alice)).toBeGreaterThanOrEqual(2)
    await n.markRead(db, alice)
    expect(await n.unreadCount(db, alice)).toBe(0)
  })

  it('never notifies about example projects', async () => {
    const p = await project({ isExample: true })
    expect(await n.notifyProject(db, p, { kind: 'alert', title: 'x', link: '/app', dedupeKey: 'x' })).toBe(0)
  })

  it('tells everyone about a new issue found in an upload', async () => {
    const p = await project()
    const now = Date.now()
    await writeBatch(db, p, batch({ spans: [{ trace_id: 'e1', span_id: 'r', name: 'agent', status: 'error', status_message: 'Tool crashed: E_TIMEOUT', start_time: new Date(now - 5000).toISOString(), end_time: new Date(now - 4000).toISOString() }] }))
    await runAllJobs()
    const got = await mine(bob, p)
    expect(got.map((x) => x.kind)).toEqual(['issue_new'])
    expect(got[0].link).toMatch(new RegExp(`^/app/${p}/issues/`))
  })

  it('writes a daily summary for yesterday, once', async () => {
    const p = await project()
    const now = new Date()
    const y = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1, 10))
    const spans = Array.from({ length: 4 }, (_, i) => ({ trace_id: `d${i}`, span_id: 'r', name: 'agent', status: i === 0 ? 'error' : 'ok', start_time: y.toISOString(), end_time: new Date(y.getTime() + 1000).toISOString() }))
    await writeBatch(db, p, batch({ spans }))
    await runAllJobs()
    await reconcileRollups(db, { projectId: p })
    await n.sendDigests(db, now)
    const got = (await mine(alice, p)).filter((x) => x.kind === 'digest')
    expect(got).toHaveLength(1)
    expect(got[0].body).toMatch(/^4 runs, 25% with problems\./)
    await n.sendDigests(db, now)
    expect((await mine(alice, p)).filter((x) => x.kind === 'digest')).toHaveLength(1)
    expect((await mine(bob, p)).filter((x) => x.kind === 'digest')).toHaveLength(0)
  })

  it('words the digest plainly and skips empty days', () => {
    expect(n.digestText({ projectName: 'Bot', day: '2026-12-07', runs: 0, problems: 0, prevRuns: 5, prevProblems: 0, newIssues: [], openIssues: 2 })).toBeNull()
    const t = n.digestText({ projectName: 'Bot', day: '2026-12-07', runs: 200, problems: 20, prevRuns: 100, prevProblems: 2, newIssues: ['Loop on search'], openIssues: 3 })!
    expect(t.title).toBe('Bot on 2026-12-07: needs a look')
    expect(t.body).toBe('200 runs, 10% with problems, up from 2%. 1 new issue: Loop on search. 3 issues open.')
  })

  it('flags a worse release once', async () => {
    const p = await project()
    const stat = (release: string, problems: number, ago: number) => ({ release, firstSeen: new Date(Date.now() - ago), lastSeen: new Date(), runs: 40, failed: 0, problems, p95: 1000, costPerRun: 0.01 })
    await n.checkReleaseRegression(db, p, [stat('1.1', 20, 3_600_000), stat('1.0', 0, 86_400_000)])
    await n.checkReleaseRegression(db, p, [stat('1.1', 20, 3_600_000), stat('1.0', 0, 86_400_000)])
    const got = (await mine(alice, p)).filter((x) => x.kind === 'release_worse')
    expect(got).toHaveLength(1)
    expect(got[0].title).toBe('Release 1.1 looks worse than 1.0')
  })
})
