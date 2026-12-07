import 'server-only'
import { and, asc, desc, eq, gte, ilike, inArray, lt, or, sql, type SQL } from 'drizzle-orm'
import { getDb } from '@/db'
import type { HealthInput } from './health'
import { histQuantile, HIST_SIZE, mergeHist, readRollups, reconcileRollups, truncHour } from './rollups'
import { P95_Z, type ReleaseStat } from './releases'
import { alertEvents, alertRules, apiKeys, invites, issueEvents, issues, memberships, projects, scores, spans, traces, users, workspaces, type IssueStatus, type IssueType, type TraceStatus } from '@/db/schema'

export async function listUserProjects(userId: string) {
  const db = await getDb()
  return db
    .select({ id: projects.id, name: projects.name, workspaceId: projects.workspaceId, workspaceName: workspaces.name, isExample: projects.isExample, createdAt: projects.createdAt })
    .from(projects)
    .innerJoin(memberships, and(eq(memberships.workspaceId, projects.workspaceId), eq(memberships.userId, userId)))
    .innerJoin(workspaces, eq(workspaces.id, projects.workspaceId))
    .orderBy(asc(workspaces.name), asc(projects.isExample), asc(projects.createdAt))
}

export async function listUserWorkspaces(userId: string) {
  const db = await getDb()
  return db
    .select({ id: workspaces.id, name: workspaces.name, role: memberships.role })
    .from(memberships)
    .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
    .where(eq(memberships.userId, userId))
    .orderBy(asc(memberships.createdAt))
}

// ─── Overview ────────────────────────────────────────────────────────────────

export type Range = '24h' | '7d' | '30d'
export const RANGES: Record<Range, { ms: number; bucket: 'hour' | 'day'; label: string }> = {
  '24h': { ms: 86_400_000, bucket: 'hour', label: 'Last 24 hours' },
  '7d': { ms: 7 * 86_400_000, bucket: 'day', label: 'Last 7 days' },
  '30d': { ms: 30 * 86_400_000, bucket: 'day', label: 'Last 30 days' },
}

export async function overview(projectId: string, range: Range) {
  const db = await getDb()
  const { ms, bucket } = RANGES[range]
  const since = new Date(Date.now() - ms)
  const prevSince = new Date(Date.now() - 2 * ms)

  // Totals and charts come from hourly rollups (see rollups.ts), so this page costs the same
  // whatever the traffic. A project with runs but no rollups yet (older data) is backfilled once.
  let rolls = await readRollups(db, projectId, prevSince)
  if (rolls.length === 0) {
    const [any] = await db.select({ id: traces.id }).from(traces).where(and(eq(traces.projectId, projectId), gte(traces.startedAt, prevSince))).limit(1)
    if (any) {
      await reconcileRollups(db, { projectId, days: 31, limit: 5000 })
      rolls = await readRollups(db, projectId, prevSince)
    }
  }
  const sum = (rows: typeof rolls) => {
    const hist = new Array<number>(HIST_SIZE).fill(0)
    const t = { runs: 0, errors: 0, cost: 0, tokens: 0, with_issues: 0 }
    for (const r of rows) {
      t.runs += r.runs
      t.errors += r.errors
      t.with_issues += r.errors + r.flagged
      t.cost += r.costUsd
      t.tokens += r.tokens
      mergeHist(hist, r.hist)
    }
    return { ...t, p50: histQuantile(hist, 0.5), p95: histQuantile(hist, 0.95) }
  }
  const curStart = truncHour(since).getTime()
  const cur = sum(rolls.filter((r) => r.hour.getTime() >= curStart))
  const prev = sum(rolls.filter((r) => r.hour.getTime() < curStart))

  // Zero-filled buckets (hours, or UTC days), each summing the rollup rows inside it.
  const step = bucket === 'hour' ? 3_600_000 : 86_400_000
  const first = bucket === 'hour' ? curStart : Date.UTC(since.getUTCFullYear(), since.getUTCMonth(), since.getUTCDate())
  const byBucket = new Map<number, typeof rolls>()
  for (const r of rolls) {
    if (r.hour.getTime() < curStart) continue
    const k = first + Math.floor((r.hour.getTime() - first) / step) * step
    byBucket.set(k, [...(byBucket.get(k) ?? []), r])
  }
  const series = { rows: [] as { bucket: string; ok: number; errors: number; flagged: number; cost: number; p95: number | null }[] }
  for (let k = first; k <= Date.now(); k += step) {
    const rows = byBucket.get(k) ?? []
    const s = sum(rows)
    const flagged = rows.reduce((a, r) => a + r.flagged, 0)
    series.rows.push({ bucket: new Date(k).toISOString(), ok: s.runs - s.errors - flagged, errors: s.errors, flagged, cost: s.cost, p95: s.p95 })
  }

  const models = await db.execute<{ model: string; calls: number; failed: number; cost: number; tokens: number; p50: number | null; p95: number | null }>(sql`
    select model, count(*)::int as calls, count(*) filter (where status = 'error')::int as failed,
      coalesce(sum(cost_usd), 0)::float8 as cost,
      coalesce(sum(coalesce(input_tokens, 0) + coalesce(output_tokens, 0)), 0)::float8 as tokens,
      percentile_cont(0.5) within group (order by duration_ms) as p50,
      percentile_cont(0.95) within group (order by duration_ms) as p95
    from spans where project_id = ${projectId} and kind = 'llm' and model is not null and started_at >= ${since.toISOString()}::timestamptz
    group by model order by cost desc, calls desc limit 8`)

  const tools = await toolStats(projectId, since, prevSince)

  const topIssues = await db
    .select()
    .from(issues)
    .where(and(eq(issues.projectId, projectId), eq(issues.status, 'open'), gte(issues.lastSeenAt, since)))
    .orderBy(desc(issues.occurrences))
    .limit(5)

  const anyTrace = await db.select({ id: traces.id }).from(traces).where(eq(traces.projectId, projectId)).limit(1)
  const [openCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(issues)
    .where(and(eq(issues.projectId, projectId), eq(issues.status, 'open'), gte(issues.lastSeenAt, since)))

  return {
    hasData: anyTrace.length > 0,
    cur: normalizeTotals(cur),
    prev: normalizeTotals(prev),
    series: series.rows.map((r) => ({ bucket: r.bucket, ok: r.ok, errors: r.errors, flagged: r.flagged, cost: Number(r.cost), p95: r.p95 == null ? null : Number(r.p95) })),
    bucket,
    models: models.rows.map((m) => ({ ...m, cost: Number(m.cost), tokens: Number(m.tokens), p50: m.p50 == null ? null : Number(m.p50), p95: m.p95 == null ? null : Number(m.p95) })),
    tools,
    topIssues,
    openIssues: openCount?.n ?? 0,
  }
}

/**
 * A tool call that failed: it raised (status error), or it returned a failure without raising,
 * e.g. {"error": "..."}, {"ok": false}, {"success": false}. Mirrors toolResultFailed() in detectors.ts.
 */
const toolFailedSql = (s = sql.raw('spans')) => sql`(
  ${s}.status = 'error'
  or (jsonb_typeof(${s}.output) = 'object' and (
    (${s}.output ? 'error' and ${s}.output->'error' not in ('null'::jsonb, 'false'::jsonb, '""'::jsonb, '{}'::jsonb, '[]'::jsonb))
    or ${s}.output->'ok' = 'false'::jsonb
    or ${s}.output->'success' = 'false'::jsonb))
  or (jsonb_typeof(${s}.output) = 'string' and ${s}.output #>> '{}' ~* '^\\s*(error|failed|failure|exception)\\M'))`

export interface ToolStat {
  name: string
  calls: number
  failed: number
  runs: number
  failedRuns: number
  failRate: number
  prevFailRate: number | null
  p50: number | null
  p95: number | null
}

/** Per-tool health for a period, worst first: how often each tool is called, fails, and how long it takes. */
export async function toolStats(projectId: string, since: Date, prevSince: Date, limit = 12): Promise<ToolStat[]> {
  const db = await getDb()
  const res = await db.execute<{ name: string; calls: number; failed: number; runs: number; failed_runs: number; prev_calls: number; prev_failed: number; p50: number | null; p95: number | null }>(sql`
    select name,
      count(*) filter (where cur)::int as calls,
      count(*) filter (where cur and failed)::int as failed,
      count(distinct trace_pk) filter (where cur)::int as runs,
      count(distinct trace_pk) filter (where cur and failed)::int as failed_runs,
      count(*) filter (where not cur)::int as prev_calls,
      count(*) filter (where not cur and failed)::int as prev_failed,
      percentile_cont(0.5) within group (order by duration_ms) filter (where cur) as p50,
      percentile_cont(0.95) within group (order by duration_ms) filter (where cur) as p95
    from (
      select name, trace_pk, duration_ms, started_at >= ${since.toISOString()}::timestamptz as cur, ${toolFailedSql()} as failed
      from spans
      where project_id = ${projectId} and kind = 'tool' and started_at >= ${prevSince.toISOString()}::timestamptz
    ) t
    group by name
    having count(*) filter (where cur) > 0
    order by count(*) filter (where cur and failed) desc, count(*) filter (where cur) desc
    limit ${limit}`)
  return res.rows.map((r) => ({
    name: r.name,
    calls: Number(r.calls),
    failed: Number(r.failed),
    runs: Number(r.runs),
    failedRuns: Number(r.failed_runs),
    failRate: (Number(r.failed) / Number(r.calls)) * 100,
    prevFailRate: Number(r.prev_calls) >= 5 ? (Number(r.prev_failed) / Number(r.prev_calls)) * 100 : null,
    p50: r.p50 == null ? null : Number(r.p50),
    p95: r.p95 == null ? null : Number(r.p95),
  }))
}

/** The inputs for the one-line health status (the rules are in lib/health.ts). */
export async function healthInput(projectId: string): Promise<HealthInput> {
  const db = await getDb()
  const now = Date.now()
  const lastHour = new Date(now - 3_600_000)
  const dayAgo = new Date(now - 86_400_000)
  const [h] = (
    await db.execute<{ runs: number; last_run: string | null }>(sql`
      select count(*) filter (where started_at >= ${lastHour.toISOString()}::timestamptz)::int as runs, max(started_at)::text as last_run
      from traces where project_id = ${projectId} and started_at >= ${dayAgo.toISOString()}::timestamptz`)
  ).rows
  const window: '1h' | '24h' = Number(h?.runs ?? 0) >= 5 ? '1h' : '24h'
  const start = window === '1h' ? lastHour : dayAgo
  const baseStart = new Date(start.getTime() - 7 * 86_400_000)

  const [w] = (
    await db.execute<{ runs: number; failed: number; problems: number; base_runs: number; base_problems: number; last_run: string | null }>(sql`
      select
        count(*) filter (where started_at >= ${start.toISOString()}::timestamptz)::int as runs,
        count(*) filter (where started_at >= ${start.toISOString()}::timestamptz and status = 'error')::int as failed,
        count(*) filter (where started_at >= ${start.toISOString()}::timestamptz and (status = 'error' or issue_count > 0))::int as problems,
        count(*) filter (where started_at < ${start.toISOString()}::timestamptz)::int as base_runs,
        count(*) filter (where started_at < ${start.toISOString()}::timestamptz and (status = 'error' or issue_count > 0))::int as base_problems,
        max(started_at)::text as last_run
      from traces where project_id = ${projectId} and started_at >= ${baseStart.toISOString()}::timestamptz`)
  ).rows
  const [tool] = await toolStats(projectId, start, start, 1)

  const top = await db.execute<{ id: string; title: string; runs: number }>(sql`
    select i.id, i.title, count(distinct e.trace_pk)::int as runs
    from issue_events e join issues i on i.id = e.issue_id
    where i.project_id = ${projectId} and i.status = 'open' and e.created_at >= ${start.toISOString()}::timestamptz
    group by i.id, i.title order by runs desc limit 1`)
  const [fresh] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(issues)
    .where(and(eq(issues.projectId, projectId), eq(issues.status, 'open'), gte(issues.firstSeenAt, start)))

  const baseRuns = Number(w?.base_runs ?? 0)
  const lastRun = h?.last_run ?? w?.last_run ?? null
  return {
    window,
    runs: Number(w?.runs ?? 0),
    failed: Number(w?.failed ?? 0),
    withProblems: Number(w?.problems ?? 0),
    baselineRate: baseRuns >= 20 ? (Number(w?.base_problems ?? 0) / baseRuns) * 100 : null,
    lastRunAt: lastRun ? new Date(lastRun) : null,
    worstTool: tool && tool.failed > 0 ? { name: tool.name, calls: tool.calls, failed: tool.failed } : null,
    topIssue: top.rows[0] ? { id: top.rows[0].id, title: top.rows[0].title, runs: Number(top.rows[0].runs) } : null,
    newIssues: Number(fresh?.n ?? 0),
  }
}

function normalizeTotals(r?: { runs: number; errors: number; cost: number; tokens: number; p50: number | null; p95: number | null; with_issues: number }) {
  const runs = Number(r?.runs ?? 0)
  return {
    runs,
    errors: Number(r?.errors ?? 0),
    withIssues: Number(r?.with_issues ?? 0),
    errorRate: runs ? (Number(r?.errors ?? 0) / runs) * 100 : 0,
    flaggedRate: runs ? (Number(r?.with_issues ?? 0) / runs) * 100 : 0,
    cost: Number(r?.cost ?? 0),
    tokens: Number(r?.tokens ?? 0),
    p50: r?.p50 == null ? null : Number(r.p50),
    p95: r?.p95 == null ? null : Number(r.p95),
  }
}

// ─── Traces ──────────────────────────────────────────────────────────────────

export interface TraceFilters {
  status?: 'ok' | 'error' | 'running' | 'flagged'
  q?: string
  session?: string
  user?: string
  issue?: string
  /** Runs that called this tool; with `toolFailed`, only runs where it failed. */
  tool?: string
  toolFailed?: boolean
  /** Runs that called this model. */
  model?: string
  /** Runs from this release (app version). */
  release?: string
  /** Only runs started at or after / before these times. */
  since?: Date
  until?: Date
  cursor?: string
  /** Page size, 1–1000 (default PAGE_SIZE). */
  limit?: number
}

export const PAGE_SIZE = 50

export async function listTraces(projectId: string, f: TraceFilters) {
  const db = await getDb()
  const size = Math.min(Math.max(Math.floor(f.limit ?? PAGE_SIZE), 1), 1000)
  const where: SQL[] = [eq(traces.projectId, projectId)]
  if (f.status === 'flagged') where.push(sql`${traces.issueCount} > 0`)
  else if (f.status) where.push(eq(traces.status, f.status))
  if (f.session) where.push(eq(traces.sessionId, f.session))
  if (f.user) where.push(eq(traces.userId, f.user))
  if (f.issue) where.push(inArray(traces.id, db.select({ id: issueEvents.tracePk }).from(issueEvents).where(eq(issueEvents.issueId, f.issue))))
  if (f.tool)
    where.push(sql`exists (select 1 from spans s where s.trace_pk = ${traces.id} and s.kind = 'tool' and s.name = ${f.tool}${f.toolFailed ? sql` and ${toolFailedSql(sql.raw('s'))}` : sql``})`)
  if (f.release) where.push(eq(traces.release, f.release))
  if (f.since) where.push(gte(traces.startedAt, f.since))
  if (f.until) where.push(lt(traces.startedAt, f.until))
  if (f.model) where.push(sql`exists (select 1 from spans s where s.trace_pk = ${traces.id} and s.kind = 'llm' and s.model = ${f.model})`)
  if (f.q) {
    const like = `%${f.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`
    where.push(or(ilike(traces.name, like), eq(traces.traceId, f.q), eq(traces.sessionId, f.q), eq(traces.userId, f.q))!)
  }
  if (f.cursor) {
    const [ts, id] = f.cursor.split('_')
    const d = new Date(Number(ts))
    if (!Number.isNaN(d.getTime()) && id) where.push(or(lt(traces.startedAt, d), and(eq(traces.startedAt, d), lt(traces.id, id)))!)
  }
  const rows = await db
    .select({
      id: traces.id,
      traceId: traces.traceId,
      name: traces.name,
      status: traces.status,
      startedAt: traces.startedAt,
      durationMs: traces.durationMs,
      spanCount: traces.spanCount,
      llmCalls: traces.llmCalls,
      inputTokens: traces.inputTokens,
      outputTokens: traces.outputTokens,
      costUsd: traces.costUsd,
      sessionId: traces.sessionId,
      userId: traces.userId,
      issueCount: traces.issueCount,
      tags: traces.tags,
      release: traces.release,
      input: sql<unknown>`left(${traces.input}::text, 300)`,
    })
    .from(traces)
    .where(and(...where))
    .orderBy(desc(traces.startedAt), desc(traces.id))
    .limit(size + 1)
  const hasMore = rows.length > size
  const page = rows.slice(0, size)
  const last = page[page.length - 1]
  return { rows: page, nextCursor: hasMore && last ? `${last.startedAt.getTime()}_${last.id}` : null }
}

export async function getTrace(projectId: string, tracePk: string) {
  if (!/^[0-9a-f-]{36}$/i.test(tracePk)) return null
  const db = await getDb()
  const trace = await db.query.traces.findFirst({ where: and(eq(traces.projectId, projectId), eq(traces.id, tracePk)) })
  if (!trace) return null
  const [spanRows, traceIssues, traceScores] = await Promise.all([
    db.select().from(spans).where(eq(spans.tracePk, tracePk)).orderBy(asc(spans.startedAt)),
    db
      .select({ id: issues.id, type: issues.type, title: issues.title, status: issues.status, spanId: issueEvents.spanId, message: issueEvents.message })
      .from(issueEvents)
      .innerJoin(issues, eq(issues.id, issueEvents.issueId))
      .where(eq(issueEvents.tracePk, tracePk)),
    db.select().from(scores).where(eq(scores.tracePk, tracePk)).orderBy(asc(scores.name)),
  ])
  return { trace, spans: spanRows, issues: traceIssues, scores: traceScores }
}

export async function sessionNeighbors(projectId: string, sessionId: string) {
  const db = await getDb()
  return db
    .select({ id: traces.id, name: traces.name, status: traces.status, startedAt: traces.startedAt, issueCount: traces.issueCount })
    .from(traces)
    .where(and(eq(traces.projectId, projectId), eq(traces.sessionId, sessionId)))
    .orderBy(asc(traces.startedAt))
    .limit(100)
}

// ─── Issues ──────────────────────────────────────────────────────────────────

export async function listIssues(projectId: string, status: IssueStatus | 'all' = 'open') {
  const db = await getDb()
  const where = [eq(issues.projectId, projectId)]
  if (status !== 'all') where.push(eq(issues.status, status))
  const rows = await db.select().from(issues).where(and(...where)).orderBy(desc(issues.lastSeenAt)).limit(200)
  const counts = await db.execute<{ status: IssueStatus; n: number }>(sql`select status, count(*)::int as n from issues where project_id = ${projectId} group by status`)
  // 14-day daily occurrence sparkline per issue.
  const ids = rows.map((r) => r.id)
  const sparks = ids.length
    ? await db.execute<{ issue_id: string; day: number; n: number }>(sql`
        select issue_id, (current_date - created_at::date)::int as day, count(*)::int as n
        from issue_events where issue_id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
          and created_at >= current_date - 13
        group by 1, 2`)
    : { rows: [] }
  const spark = new Map<string, number[]>()
  for (const r of sparks.rows) {
    const arr = spark.get(r.issue_id) ?? new Array(14).fill(0)
    arr[13 - r.day] = r.n
    spark.set(r.issue_id, arr)
  }
  return {
    rows: rows.map((r) => ({ ...r, spark: spark.get(r.id) ?? new Array(14).fill(0) })),
    counts: Object.fromEntries(counts.rows.map((c) => [c.status, c.n])) as Partial<Record<IssueStatus, number>>,
  }
}

export async function getIssue(projectId: string, issueId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(issueId)) return null
  const db = await getDb()
  const issue = await db.query.issues.findFirst({ where: and(eq(issues.projectId, projectId), eq(issues.id, issueId)) })
  if (!issue) return null
  const recent = await db
    .select({ tracePk: traces.id, name: traces.name, startedAt: traces.startedAt, status: traces.status, spanId: issueEvents.spanId, message: issueEvents.message, durationMs: traces.durationMs, sessionId: traces.sessionId, userId: traces.userId })
    .from(issueEvents)
    .innerJoin(traces, eq(traces.id, issueEvents.tracePk))
    .where(eq(issueEvents.issueId, issueId))
    .orderBy(desc(issueEvents.createdAt))
    .limit(25)
  const users = await db.execute<{ n: number }>(sql`
    select count(distinct t.user_id)::int as n from issue_events e join traces t on t.id = e.trace_pk where e.issue_id = ${issueId} and t.user_id is not null`)
  return { issue, recent, affectedUsers: users.rows[0]?.n ?? 0 }
}

// ─── Settings ────────────────────────────────────────────────────────────────

/** One row per UTC day for the last `days` days, oldest first, zero-filled. */
export async function usageDays(projectId: string, days = 14) {
  const db = await getDb()
  const res = await db.execute<{ day: string; runs: number; spans: number; limited: number; sampled_out: number }>(sql`
    select d::date::text as day, coalesce(u.runs, 0)::int as runs, coalesce(u.spans, 0)::int as spans,
      coalesce(u.limited, 0)::int as limited, coalesce(u.sampled_out, 0)::int as sampled_out
    from generate_series((now() at time zone 'utc')::date - ${days - 1}::int, (now() at time zone 'utc')::date, interval '1 day') d
    left join project_usage u on u.project_id = ${projectId} and u.day = d::date
    order by d`)
  return res.rows.map((r) => ({ day: r.day, runs: r.runs, spans: r.spans, limited: r.limited, sampledOut: r.sampled_out }))
}

export async function listKeys(projectId: string) {
  const db = await getDb()
  return db
    .select({ id: apiKeys.id, name: apiKeys.name, prefix: apiKeys.prefix, scope: apiKeys.scope, lastUsedAt: apiKeys.lastUsedAt, revokedAt: apiKeys.revokedAt, createdAt: apiKeys.createdAt })
    .from(apiKeys)
    .where(eq(apiKeys.projectId, projectId))
    .orderBy(desc(apiKeys.createdAt))
}

export async function listAlerts(projectId: string) {
  const db = await getDb()
  const rules = await db.select().from(alertRules).where(eq(alertRules.projectId, projectId)).orderBy(asc(alertRules.createdAt))
  const events = rules.length
    ? await db
        .select({ id: alertEvents.id, ruleId: alertEvents.ruleId, message: alertEvents.message, delivered: alertEvents.delivered, error: alertEvents.error, createdAt: alertEvents.createdAt })
        .from(alertEvents)
        .where(inArray(alertEvents.ruleId, rules.map((r) => r.id)))
        .orderBy(desc(alertEvents.createdAt))
        .limit(20)
    : []
  return { rules, events }
}

export async function workspaceMembers(workspaceId: string) {
  const db = await getDb()
  const members = await db
    .select({ userId: users.id, email: users.email, name: users.name, role: memberships.role, joinedAt: memberships.createdAt })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.workspaceId, workspaceId))
    .orderBy(asc(memberships.createdAt))
  const pending = await db
    .select({ id: invites.id, email: invites.email, role: invites.role, expiresAt: invites.expiresAt, createdAt: invites.createdAt })
    .from(invites)
    .where(and(eq(invites.workspaceId, workspaceId), sql`${invites.acceptedAt} is null`, gte(invites.expiresAt, new Date())))
    .orderBy(desc(invites.createdAt))
  return { members, pending }
}

// ─── Releases ────────────────────────────────────────────────────────────────

/** Releases seen in the last `days`, newest first by when they first appeared (deploy order). */
export async function releaseStats(projectId: string, days = 90, limit = 30): Promise<ReleaseStat[]> {
  const db = await getDb()
  const since = new Date(Date.now() - days * 86_400_000)
  // n per release is needed inside percentile_cont for the p95 interval (see p95Quantiles).
  const res = await db.execute<{ release: string; first_seen: string; last_seen: string; runs: number; failed: number; problems: number; p95: number | null; p95_lo: number | null; p95_hi: number | null; cost_per_run: number; cost_sd: number | null }>(sql`
    with t as (
      select release, started_at, status, issue_count, duration_ms, cost_usd, count(*) over (partition by release) as n
      from traces
      where project_id = ${projectId} and release is not null and started_at >= ${since.toISOString()}::timestamptz
    )
    select release, min(started_at)::text as first_seen, max(started_at)::text as last_seen, count(*)::int as runs,
      count(*) filter (where status = 'error')::int as failed,
      count(*) filter (where status = 'error' or issue_count > 0)::int as problems,
      percentile_cont(0.95) within group (order by duration_ms) as p95,
      percentile_cont(greatest(0, 0.95 - ${P95_Z} * sqrt(0.0475 / n))) within group (order by duration_ms) as p95_lo,
      percentile_cont(least(1, 0.95 + ${P95_Z} * sqrt(0.0475 / n))) within group (order by duration_ms) as p95_hi,
      coalesce(avg(cost_usd), 0)::float8 as cost_per_run,
      stddev_samp(cost_usd)::float8 as cost_sd
    from t
    group by release, n
    order by min(started_at) desc
    limit ${limit}`)
  return res.rows.map((r) => ({
    release: r.release,
    firstSeen: new Date(r.first_seen),
    lastSeen: new Date(r.last_seen),
    runs: Number(r.runs),
    failed: Number(r.failed),
    problems: Number(r.problems),
    p95: r.p95 == null ? null : Number(r.p95),
    p95Lo: r.p95_lo == null ? null : Number(r.p95_lo),
    p95Hi: r.p95_hi == null ? null : Number(r.p95_hi),
    costPerRun: Number(r.cost_per_run),
    costSd: r.cost_sd == null ? null : Number(r.cost_sd),
  }))
}

export interface ReleaseIssueRow {
  id: string
  type: IssueType
  title: string
  status: IssueStatus
  baseRuns: number
  headRuns: number
}

/** Issues that hit runs of either release, with how many runs of each they hit. */
export async function releaseIssues(projectId: string, base: string, head: string): Promise<ReleaseIssueRow[]> {
  const db = await getDb()
  const res = await db.execute<{ id: string; type: IssueType; title: string; status: IssueStatus; base_runs: number; head_runs: number }>(sql`
    select i.id, i.type, i.title, i.status,
      count(distinct t.id) filter (where t.release = ${base})::int as base_runs,
      count(distinct t.id) filter (where t.release = ${head})::int as head_runs
    from issue_events e
    join issues i on i.id = e.issue_id
    join traces t on t.id = e.trace_pk
    where i.project_id = ${projectId} and t.project_id = ${projectId} and t.release in (${base}, ${head})
    group by i.id, i.type, i.title, i.status
    order by count(distinct t.id) filter (where t.release = ${head}) desc
    limit 30`)
  return res.rows.map((r) => ({ ...r, baseRuns: Number(r.base_runs), headRuns: Number(r.head_runs) }))
}

/** Tool fail rates in each release, for tools that changed most first. */
export async function releaseTools(projectId: string, base: string, head: string) {
  const db = await getDb()
  const res = await db.execute<{ name: string; base_calls: number; base_failed: number; head_calls: number; head_failed: number }>(sql`
    select s.name,
      count(*) filter (where t.release = ${base})::int as base_calls,
      count(*) filter (where t.release = ${base} and ${toolFailedSql(sql.raw('s'))})::int as base_failed,
      count(*) filter (where t.release = ${head})::int as head_calls,
      count(*) filter (where t.release = ${head} and ${toolFailedSql(sql.raw('s'))})::int as head_failed
    from spans s join traces t on t.id = s.trace_pk
    where s.project_id = ${projectId} and t.project_id = ${projectId} and s.kind = 'tool' and t.release in (${base}, ${head})
    group by s.name`)
  return res.rows
    .map((r) => {
      const baseRate = r.base_calls ? (r.base_failed / r.base_calls) * 100 : null
      const headRate = r.head_calls ? (r.head_failed / r.head_calls) * 100 : null
      return { name: r.name, baseCalls: Number(r.base_calls), headCalls: Number(r.head_calls), baseRate, headRate }
    })
    .sort((a, b) => Math.abs((b.headRate ?? 0) - (b.baseRate ?? 0)) - Math.abs((a.headRate ?? 0) - (a.baseRate ?? 0)))
    .slice(0, 12)
}

export interface SampleRun {
  id: string
  name: string
  status: TraceStatus
  issueCount: number
  durationMs: number | null
  startedAt: Date
  steps: { name: string; kind: string; failed: boolean }[]
}

/**
 * A run to show for each side of a comparison: a clean run from `base` and a run with a problem
 * from `head` (preferring the same run name, so the two are doing the same job). Falls back to
 * the most recent run of each release.
 */
export async function sampleRuns(projectId: string, base: string, head: string): Promise<{ base: SampleRun | null; head: SampleRun | null }> {
  const db = await getDb()
  const pick = async (release: string, wantProblem: boolean, name?: string) => {
    const problem = sql`(${traces.status} = 'error' or ${traces.issueCount} > 0)`
    const conds = [eq(traces.projectId, projectId), eq(traces.release, release)]
    const tries = [
      [...conds, wantProblem ? problem : sql`not ${problem}`, ...(name ? [eq(traces.name, name)] : [])],
      [...conds, wantProblem ? problem : sql`not ${problem}`],
      conds,
    ]
    for (const where of tries) {
      const [row] = await db.select().from(traces).where(and(...where)).orderBy(desc(traces.startedAt)).limit(1)
      if (row) return row
    }
    return null
  }
  const headRow = await pick(head, true)
  const baseRow = await pick(base, false, headRow?.name)
  const steps = async (pk: string) => {
    const rows = await db.execute<{ span_id: string; parent_span_id: string | null; name: string; kind: string; failed: boolean; started_at: string; ended_at: string | null }>(sql`
      select span_id, parent_span_id, name, kind, ${toolFailedSql()} as failed, started_at::text, ended_at::text
      from spans where trace_pk = ${pk} limit 500`)
    return treeOrder(rows.rows).slice(0, 40).map((r) => ({ name: r.name, kind: r.kind, failed: Boolean(r.failed) }))
  }
  const toSample = async (r: typeof headRow): Promise<SampleRun | null> =>
    r ? { id: r.id, name: r.name, status: r.status, issueCount: r.issueCount, durationMs: r.durationMs, startedAt: r.startedAt, steps: await steps(r.id) } : null
  return { base: await toSample(baseRow), head: await toSample(headRow) }
}

/**
 * Steps in the order they happened within the run's structure: a parent before its children,
 * siblings by start then end time. Timestamps alone tie when steps finish within a millisecond.
 */
export function treeOrder<T extends { span_id: string; parent_span_id: string | null; started_at: string; ended_at: string | null }>(rows: T[]): T[] {
  const ids = new Set(rows.map((r) => r.span_id))
  const kids = new Map<string | null, T[]>()
  for (const r of rows) {
    const p = r.parent_span_id && ids.has(r.parent_span_id) ? r.parent_span_id : null
    kids.set(p, [...(kids.get(p) ?? []), r])
  }
  const t = (s: string | null) => (s ? new Date(s).getTime() : Number.MAX_SAFE_INTEGER)
  for (const list of kids.values()) list.sort((a, b) => t(a.started_at) - t(b.started_at) || t(a.ended_at) - t(b.ended_at))
  const out: T[] = []
  const walk = (p: string | null) => {
    for (const r of kids.get(p) ?? []) {
      out.push(r)
      walk(r.span_id)
    }
  }
  walk(null)
  return out
}

/** The release of the earliest run this issue was found in, if runs carry releases. */
export async function issueFirstRelease(projectId: string, issueId: string): Promise<string | null> {
  const db = await getDb()
  const res = await db.execute<{ release: string | null }>(sql`
    select t.release from issue_events e join traces t on t.id = e.trace_pk
    where e.issue_id = ${issueId} and t.project_id = ${projectId} and t.release is not null
    order by t.started_at asc limit 1`)
  return res.rows[0]?.release ?? null
}
