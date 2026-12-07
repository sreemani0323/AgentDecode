import { and, desc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm'
import type { DB } from '@/db'
import { issues, memberships, notifications, projects, users, type NotificationKind, type NotificationPrefs } from '@/db/schema'
import { log } from './log'
import { compareReleases, type ReleaseStat } from './releases'

/**
 * In-app notifications: no email or third-party service needed. Each event is fanned out to every
 * member of the project's workspace who hasn't muted that kind, one row per person, so read state
 * is personal. Example projects never notify.
 */

export const KIND_LABEL: Record<NotificationKind, { label: string; describe: string }> = {
  issue_new: { label: 'New issue', describe: 'A new kind of problem shows up in your runs.' },
  issue_regressed: { label: 'Issue came back', describe: 'An issue you resolved happens again.' },
  alert: { label: 'Alert', describe: 'One of your alert rules fires.' },
  release_worse: { label: 'Worse release', describe: 'A new release makes your agent measurably worse than the one before.' },
  limit_reached: { label: 'Daily limit reached', describe: 'A project refuses runs because its daily run limit is used up.' },
  digest: { label: 'Daily summary', describe: 'Once a day: yesterday’s runs, problems and new issues for each project.' },
}
export const KINDS = Object.keys(KIND_LABEL) as NotificationKind[]

export interface NewNotification {
  kind: NotificationKind
  title: string
  body?: string
  link: string
  /** Same key, same person: created once. */
  dedupeKey: string
}

export function isMuted(prefs: NotificationPrefs | null | undefined, kind: NotificationKind) {
  return !!prefs?.muted?.includes(kind)
}

/** Notify everyone who can see the project. Returns how many people got it (new rows only). */
export async function notifyProject(db: DB, projectId: string, n: NewNotification): Promise<number> {
  const project = await db.query.projects.findFirst({ where: eq(projects.id, projectId), columns: { workspaceId: true, isExample: true } })
  if (!project || project.isExample) return 0
  const people = await db
    .select({ id: users.id, prefs: users.notificationPrefs })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.workspaceId, project.workspaceId))
  const to = people.filter((p) => !isMuted(p.prefs, n.kind))
  if (to.length === 0) return 0
  const rows = await db
    .insert(notifications)
    .values(to.map((p) => ({ userId: p.id, projectId, kind: n.kind, title: n.title.slice(0, 200), body: (n.body ?? '').slice(0, 1000), link: n.link, dedupeKey: n.dedupeKey })))
    .onConflictDoNothing()
    .returning({ id: notifications.id })
  return rows.length
}

/** Same as notifyProject, but never throws: a notification must not fail the job that caused it. */
export async function notifySafely(db: DB, projectId: string, n: NewNotification) {
  try {
    return await notifyProject(db, projectId, n)
  } catch (err) {
    log.error('notify.failed', { projectId, kind: n.kind, error: err instanceof Error ? err.message : String(err) })
    return 0
  }
}

// ─── Reading ─────────────────────────────────────────────────────────────────

export async function listNotifications(db: DB, userId: string, opts: { unreadOnly?: boolean; limit?: number; since?: Date } = {}) {
  const where = [eq(notifications.userId, userId)]
  if (opts.unreadOnly) where.push(isNull(notifications.readAt))
  if (opts.since) where.push(gte(notifications.createdAt, opts.since))
  return db
    .select({
      id: notifications.id,
      kind: notifications.kind,
      title: notifications.title,
      body: notifications.body,
      link: notifications.link,
      readAt: notifications.readAt,
      createdAt: notifications.createdAt,
      projectId: notifications.projectId,
      projectName: projects.name,
    })
    .from(notifications)
    .innerJoin(projects, eq(projects.id, notifications.projectId))
    .where(and(...where))
    .orderBy(desc(notifications.createdAt))
    .limit(opts.limit ?? 100)
}

export async function unreadCount(db: DB, userId: string) {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(notifications).where(and(eq(notifications.userId, userId), isNull(notifications.readAt)))
  return r?.n ?? 0
}

export async function markRead(db: DB, userId: string, ids?: string[]) {
  const where = [eq(notifications.userId, userId), isNull(notifications.readAt)]
  if (ids) {
    if (ids.length === 0) return
    where.push(inArray(notifications.id, ids))
  }
  await db.update(notifications).set({ readAt: new Date() }).where(and(...where))
}

// ─── Daily summary ───────────────────────────────────────────────────────────

const pct = (n: number, of: number) => (of ? (n / of) * 100 : 0)
const fmtPct = (v: number) => `${v < 10 && v % 1 ? v.toFixed(1) : Math.round(v)}%`

export interface DigestInput {
  projectName: string
  day: string
  runs: number
  problems: number
  prevRuns: number
  prevProblems: number
  newIssues: string[]
  openIssues: number
}

/** The digest's words. Null when there is nothing to say (no runs and no new issues). */
export function digestText(d: DigestInput): { title: string; body: string } | null {
  if (d.runs === 0 && d.newIssues.length === 0) return null
  const rate = pct(d.problems, d.runs)
  const prevRate = pct(d.prevProblems, d.prevRuns)
  const trend =
    d.prevRuns === 0 ? '' : Math.abs(rate - prevRate) < 1 ? ', about the same as the day before' : rate > prevRate ? `, up from ${fmtPct(prevRate)}` : `, down from ${fmtPct(prevRate)}`
  const parts = [`${d.runs.toLocaleString('en-US')} run${d.runs === 1 ? '' : 's'}, ${fmtPct(rate)} with problems${trend}.`]
  if (d.newIssues.length) {
    const shown = d.newIssues.slice(0, 3).join('; ')
    parts.push(`${d.newIssues.length} new issue${d.newIssues.length === 1 ? '' : 's'}: ${shown}${d.newIssues.length > 3 ? '; …' : ''}.`)
  }
  parts.push(d.openIssues ? `${d.openIssues} issue${d.openIssues === 1 ? '' : 's'} open.` : 'No open issues.')
  return { title: `${d.projectName} on ${d.day}: ${rate >= 5 || d.newIssues.length ? 'needs a look' : 'looking good'}`, body: parts.join(' ') }
}

/** Yesterday's (UTC) summary for every active project. Safe to run many times a day. */
export async function sendDigests(db: DB, now = new Date()) {
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1))
  const dayEnd = new Date(dayStart.getTime() + 86_400_000)
  const prevStart = new Date(dayStart.getTime() - 86_400_000)
  const day = dayStart.toISOString().slice(0, 10)
  const active = await db.execute<{ project_id: string }>(sql`
    select distinct r.project_id from trace_rollups r join projects p on p.id = r.project_id
    where not p.is_example and r.hour >= ${prevStart.toISOString()}::timestamptz and r.hour < ${dayEnd.toISOString()}::timestamptz`)
  let sent = 0
  for (const { project_id: projectId } of active.rows) {
    const totals = await db.execute<{ cur: boolean; runs: number; problems: number }>(sql`
      select hour >= ${dayStart.toISOString()}::timestamptz as cur, coalesce(sum(runs), 0)::int as runs, coalesce(sum(errors + flagged), 0)::int as problems
      from trace_rollups where project_id = ${projectId} and hour >= ${prevStart.toISOString()}::timestamptz and hour < ${dayEnd.toISOString()}::timestamptz
      group by 1`)
    const cur = totals.rows.find((r) => r.cur)
    const prev = totals.rows.find((r) => !r.cur)
    const fresh = await db
      .select({ title: issues.title })
      .from(issues)
      .where(and(eq(issues.projectId, projectId), gte(issues.firstSeenAt, dayStart), lt(issues.firstSeenAt, dayEnd)))
      .orderBy(desc(issues.occurrences))
      .limit(10)
    const [open] = await db.select({ n: sql<number>`count(*)::int` }).from(issues).where(and(eq(issues.projectId, projectId), eq(issues.status, 'open')))
    const project = await db.query.projects.findFirst({ where: eq(projects.id, projectId), columns: { name: true } })
    const text = digestText({
      projectName: project?.name ?? 'Project',
      day,
      runs: cur?.runs ?? 0,
      problems: cur?.problems ?? 0,
      prevRuns: prev?.runs ?? 0,
      prevProblems: prev?.problems ?? 0,
      newIssues: fresh.map((f) => f.title),
      openIssues: open?.n ?? 0,
    })
    if (!text) continue
    sent += await notifySafely(db, projectId, { kind: 'digest', ...text, link: `/app/${projectId}?range=7d`, dedupeKey: `digest:${day}` })
  }
  return sent
}

// ─── Releases ────────────────────────────────────────────────────────────────

/** Notify once per release when the newest release (first seen within 7 days) is worse than the one before. */
export async function checkReleaseRegression(db: DB, projectId: string, stats: ReleaseStat[]) {
  const [head, base] = stats
  if (!head || !base || Date.now() - head.firstSeen.getTime() > 7 * 86_400_000) return
  const c = compareReleases(base, head)
  if (c.verdict !== 'worse') return
  await notifySafely(db, projectId, {
    kind: 'release_worse',
    title: `Release ${head.release} looks worse than ${base.release}`,
    body: c.summary,
    link: `/app/${projectId}/releases?base=${encodeURIComponent(base.release)}&head=${encodeURIComponent(head.release)}#compare`,
    dedupeKey: `release_worse:${head.release}`,
  })
}
