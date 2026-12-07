import 'server-only'
import { and, asc, desc, eq, sql } from 'drizzle-orm'
import type { DB } from '@/db'
import { alertEvents, alertRules, issueEvents, issues, projects, scores, spans, traces } from '@/db/schema'
import { aiEnabled, brief, completeJson } from './ai'
import { detect, fingerprint, type Finding } from './detectors'
import { env } from './env'
import { enqueue, type Handler, type JobType } from './jobs'
import { log } from './log'
import { sendEmail, sendWebhook } from './notify'
import { checkReleaseRegression, notifySafely, sendDigests } from './notifications'
import { reconcileRollups, recomputeRollups, truncHour } from './rollups'

type AlertRuleRow = typeof alertRules.$inferSelect

// ─── Trace analysis ──────────────────────────────────────────────────────────

/**
 * Run detectors on a trace and reconcile its issue links. Re-running on the same trace is
 * safe: links are keyed by (issue, trace, span) and occurrence counts are recomputed.
 */
export async function analyzeTrace(db: DB, tracePk: string) {
  const trace = await db.query.traces.findFirst({ where: eq(traces.id, tracePk) })
  if (!trace) return
  const project = await db.query.projects.findFirst({ where: eq(projects.id, trace.projectId) })
  if (!project) return
  const rows = await db.select().from(spans).where(eq(spans.tracePk, tracePk)).orderBy(asc(spans.startedAt))

  const findings = detect(rows, project.settings, trace.costUsd)
  const judge = await db.query.scores.findFirst({
    where: and(eq(scores.tracePk, tracePk), eq(scores.source, 'llm_judge'), eq(scores.name, 'task_success')),
  })
  if (judge && judge.value < 0.5) {
    const root = rows.find((s) => !s.parentSpanId) ?? rows[0]
    if (root) {
      findings.push({
        type: 'low_score',
        fingerprint: fingerprint('low_score', trace.name || root.name),
        title: `Low-quality answers in ${trace.name || root.name}`,
        detail: judge.comment ?? 'The LLM judge rated this run as unsuccessful.',
        spanId: root.spanId,
      })
    }
  }

  const newIssues: { id: string; regression: boolean }[] = []
  await db.transaction(async (tx) => {
    const touched = new Set<string>()
    const current = new Set<string>()
    for (const f of findings) {
      const issue = await upsertIssue(tx as unknown as DB, trace.projectId, f, trace.startedAt)
      touched.add(issue.id)
      current.add(`${issue.id}:${f.spanId}`)
      const inserted = await tx
        .insert(issueEvents)
        .values({ issueId: issue.id, tracePk, spanId: f.spanId, message: f.detail.slice(0, 2000), createdAt: trace.startedAt })
        .onConflictDoNothing()
        .returning({ issueId: issueEvents.issueId })
      if (inserted.length && (issue.created || issue.regressed)) newIssues.push({ id: issue.id, regression: issue.regressed })
    }

    // Drop links the latest analysis no longer supports (e.g. a span that has since finished).
    const existing = await tx.select({ issueId: issueEvents.issueId, spanId: issueEvents.spanId }).from(issueEvents).where(eq(issueEvents.tracePk, tracePk))
    for (const e of existing) {
      if (!current.has(`${e.issueId}:${e.spanId}`)) {
        touched.add(e.issueId)
        await tx.delete(issueEvents).where(and(eq(issueEvents.issueId, e.issueId), eq(issueEvents.tracePk, tracePk), eq(issueEvents.spanId, e.spanId)))
      }
    }

    for (const issueId of touched) {
      await tx.execute(sql`
        update issues set occurrences = (select count(distinct trace_pk) from issue_events where issue_id = ${issueId})
        where id = ${issueId}`)
    }
    // An issue whose only evidence was retracted by re-analysis never really happened.
    if (touched.size) {
      await tx.execute(sql`delete from issues where occurrences = 0 and id in (${sql.join([...touched].map((i) => sql`${i}::uuid`), sql`, `)})`)
    }
    await tx.execute(sql`
      update traces set issue_count = (select count(distinct issue_id) from issue_events where trace_pk = ${tracePk})
      where id = ${tracePk}`)

    for (const n of newIssues) {
      await enqueue(tx, 'issue_alert', { issueId: n.id, regression: n.regression }, { dedupeKey: `issue_alert:${n.id}` })
    }
    // Keep the dashboard's hourly totals in step with this run (debounced per project-hour).
    const hour = truncHour(trace.startedAt).toISOString()
    await enqueue(tx, 'rollup', { projectId: trace.projectId, hour }, { dedupeKey: `rollup:${trace.projectId}:${hour}`, delayMs: 2_000, maxDelayMs: 20_000 })
    if (project.settings.autoEval && aiEnabled() && trace.status !== 'running' && !judge) {
      await enqueue(tx, 'eval_trace', { tracePk }, { dedupeKey: `eval:${tracePk}`, delayMs: 5_000, maxAttempts: 3 })
    }
  })
}

async function upsertIssue(db: DB, projectId: string, f: Finding, seenAt: Date): Promise<{ id: string; created: boolean; regressed: boolean }> {
  const prior = await db.query.issues.findFirst({
    where: and(eq(issues.projectId, projectId), eq(issues.fingerprint, f.fingerprint)),
    columns: { id: true, status: true },
  })
  const [row] = await db
    .insert(issues)
    .values({ projectId, fingerprint: f.fingerprint, type: f.type, title: f.title, detail: f.detail, firstSeenAt: seenAt, lastSeenAt: seenAt })
    .onConflictDoUpdate({
      target: [issues.projectId, issues.fingerprint],
      set: {
        // "Seen" times follow when the run happened, not when it was analyzed.
        firstSeenAt: sql`least(${issues.firstSeenAt}, excluded.first_seen_at)`,
        lastSeenAt: sql`greatest(${issues.lastSeenAt}, excluded.last_seen_at)`,
        detail: sql`excluded.detail`,
        // A resolved issue that happens again is a regression: reopen it. Ignored stays ignored.
        status: sql`case when ${issues.status} = 'resolved' then 'open' else ${issues.status} end`,
      },
    })
    .returning({ id: issues.id })
  return { id: row.id, created: !prior, regressed: prior?.status === 'resolved' }
}

// ─── LLM judge ───────────────────────────────────────────────────────────────

const JUDGE_SYSTEM = `You evaluate runs of an AI agent. Given the user's request, the steps the agent took, and its final answer, judge whether the agent accomplished the task.
Return JSON: {"score": number from 0 to 1, "reason": "one or two sentences naming the specific problem, or why it succeeded"}.
1 = fully and correctly accomplished. 0.5 = partially. 0 = failed, wrong, refused without cause, or no answer.`

export async function evalTrace(db: DB, tracePk: string) {
  if (!aiEnabled()) return
  const trace = await db.query.traces.findFirst({ where: eq(traces.id, tracePk) })
  if (!trace) return
  const steps = await db
    .select({ name: spans.name, kind: spans.kind, status: spans.status, statusMessage: spans.statusMessage })
    .from(spans)
    .where(eq(spans.tracePk, tracePk))
    .orderBy(asc(spans.startedAt))
    .limit(60)
  const prompt = [
    `Request:\n${brief(trace.input, 3000)}`,
    `Steps:\n${steps.map((s, i) => `${i + 1}. [${s.kind}] ${s.name}${s.status === 'error' ? ` — ERROR: ${brief(s.statusMessage, 200)}` : ''}`).join('\n')}`,
    `Final answer:\n${brief(trace.output, 3000)}`,
  ].join('\n\n')
  const { data } = await completeJson<{ score: number; reason: string }>(JUDGE_SYSTEM, prompt, { maxTokens: 300 })
  const value = Math.max(0, Math.min(1, Number(data.score)))
  if (!Number.isFinite(value)) throw new Error('Judge returned a non-numeric score')
  await db
    .insert(scores)
    .values({ projectId: trace.projectId, tracePk, name: 'task_success', value, comment: String(data.reason ?? '').slice(0, 1000), source: 'llm_judge' })
    .onConflictDoUpdate({
      target: [scores.tracePk, scores.spanId, scores.name, scores.source],
      set: { value: sql`excluded.value`, comment: sql`excluded.comment`, createdAt: sql`now()` },
    })
  if (value < 0.5) await analyzeTrace(db, tracePk)
}

// ─── AI diagnosis (on demand) ────────────────────────────────────────────────

const DIAGNOSE_SYSTEM = `You are a senior engineer debugging an AI agent in production. You get a recurring failure and one example run, step by step.
Find the most likely root cause and the most direct fix (prompt change, tool schema change, code guard, config).
Be specific to the evidence. Do not restate the error. Return JSON: {"summary": "one sentence", "rootCause": "2-4 sentences", "fix": "concrete steps; may include a short code or prompt snippet"}.`

export async function diagnoseIssue(db: DB, issueId: string) {
  const issue = await db.query.issues.findFirst({ where: eq(issues.id, issueId) })
  if (!issue) throw new Error('Issue not found')
  const event = await db.query.issueEvents.findFirst({ where: eq(issueEvents.issueId, issueId), orderBy: desc(issueEvents.createdAt) })
  if (!event) throw new Error('This issue has no recorded occurrences to analyze')
  const trace = await db.query.traces.findFirst({ where: eq(traces.id, event.tracePk) })
  const steps = await db.select().from(spans).where(eq(spans.tracePk, event.tracePk)).orderBy(asc(spans.startedAt)).limit(40)
  const prompt = [
    `Failure type: ${issue.type}`,
    `Title: ${issue.title}`,
    `Detail: ${issue.detail ?? ''}`,
    `Seen in ${issue.occurrences} run(s).`,
    `Run input: ${brief(trace?.input, 1500)}`,
    `Steps:`,
    ...steps.map(
      (s, i) =>
        `${i + 1}. ${s.spanId === event.spanId ? '>>> ' : ''}[${s.kind}] ${s.name}${s.model ? ` (${s.model})` : ''} ${s.status === 'error' ? `ERROR: ${brief(s.statusMessage, 400)}` : ''}\n   input: ${brief(s.input, 500)}\n   output: ${brief(s.output, 500)}${s.attributes?.finish_reason ? `\n   finish_reason: ${s.attributes.finish_reason}` : ''}`,
    ),
    `Run output: ${brief(trace?.output, 1000)}`,
    `(>>> marks the step where the failure was detected.)`,
  ].join('\n')
  const { data, model } = await completeJson<{ summary: string; rootCause: string; fix: string }>(DIAGNOSE_SYSTEM, prompt, { maxTokens: 1200 })
  const diagnosis = {
    summary: String(data.summary ?? ''),
    rootCause: String(data.rootCause ?? ''),
    fix: String(data.fix ?? ''),
    model,
    generatedAt: new Date().toISOString(),
  }
  await db.update(issues).set({ diagnosis }).where(eq(issues.id, issueId))
  return diagnosis
}

// ─── Alerts ──────────────────────────────────────────────────────────────────

export async function computeMetric(db: DB, rule: Pick<AlertRuleRow, 'projectId' | 'metric' | 'windowMinutes'>): Promise<{ value: number; sample: number }> {
  const since = new Date(Date.now() - rule.windowMinutes * 60_000)
  const res = await db.execute<{ total: number; errors: number; p95: number | null; cost: number }>(sql`
    select count(*)::int as total,
      count(*) filter (where status = 'error')::int as errors,
      percentile_cont(0.95) within group (order by duration_ms) filter (where duration_ms is not null) as p95,
      coalesce(sum(cost_usd), 0)::float8 as cost
    from traces where project_id = ${rule.projectId} and started_at >= ${since.toISOString()}::timestamptz and status <> 'running'`)
  const r = res.rows[0]
  const total = Number(r?.total ?? 0)
  switch (rule.metric) {
    case 'error_rate':
      return { value: total ? (Number(r.errors) / total) * 100 : 0, sample: total }
    case 'p95_latency_ms':
      return { value: Number(r?.p95 ?? 0), sample: total }
    case 'cost_usd':
      return { value: Number(r?.cost ?? 0), sample: total }
    default:
      return { value: 0, sample: 0 }
  }
}

const METRIC_LABEL: Record<string, (v: number) => string> = {
  error_rate: (v) => `${v.toFixed(1)}% of runs failed`,
  p95_latency_ms: (v) => `p95 run time is ${(v / 1000).toFixed(1)}s`,
  cost_usd: (v) => `spend reached $${v.toFixed(2)}`,
}

async function deliver(db: DB, rule: AlertRuleRow, value: number, subject: string, body: string, event: Record<string, unknown>) {
  const result = rule.channel === 'email' ? await sendEmail(rule.target, subject, body) : await sendWebhook(rule.target, `${subject}\n${body}`, event)
  await db.insert(alertEvents).values({ ruleId: rule.id, value, message: subject, delivered: result.delivered, error: result.error ?? null })
  await db.update(alertRules).set({ lastTriggeredAt: new Date() }).where(eq(alertRules.id, rule.id))
}

export async function checkAlerts(db: DB, projectId: string) {
  const project = await db.query.projects.findFirst({ where: eq(projects.id, projectId) })
  if (!project) return
  const rules = await db.select().from(alertRules).where(and(eq(alertRules.projectId, projectId), eq(alertRules.enabled, true)))
  for (const rule of rules) {
    if (rule.metric === 'new_issue') continue
    if (rule.lastTriggeredAt && Date.now() - rule.lastTriggeredAt.getTime() < rule.cooldownMinutes * 60_000) continue
    const { value, sample } = await computeMetric(db, rule)
    // Rate metrics need a minimum sample so one failed run at 3am doesn't page anyone.
    if (rule.metric !== 'cost_usd' && sample < 5) continue
    if (value <= rule.threshold) continue
    const link = `${env.appUrl}/app/${projectId}/traces`
    const subject = `[${project.name}] ${rule.name}: ${METRIC_LABEL[rule.metric](value)}`
    const body = `Over the last ${rule.windowMinutes} minutes, ${METRIC_LABEL[rule.metric](value)} (threshold ${rule.threshold}).\n${sample} runs in window.\n\nOpen traces: ${link}`
    await deliver(db, rule, value, subject, body, { type: 'metric_alert', project: project.name, rule: rule.name, metric: rule.metric, value, threshold: rule.threshold, url: link })
    await notifySafely(db, projectId, {
      kind: 'alert',
      title: `${rule.name}: ${METRIC_LABEL[rule.metric](value)}`,
      body: `Over the last ${rule.windowMinutes} minutes (threshold ${rule.metric === 'p95_latency_ms' ? `${rule.threshold / 1000}s` : rule.threshold}), across ${sample} runs.`,
      link: `/app/${projectId}/traces`,
      dedupeKey: `alert:${rule.id}:${new Date().toISOString().slice(0, 16)}`,
    })
  }
  // A new release that made things worse is worth knowing about even without an alert rule.
  const { releaseStats } = await import('./queries')
  await checkReleaseRegression(db, projectId, await releaseStats(projectId, 14, 2))
}

export async function issueAlert(db: DB, issueId: string, regression: boolean) {
  const issue = await db.query.issues.findFirst({ where: eq(issues.id, issueId) })
  if (!issue || issue.status === 'ignored') return
  const project = await db.query.projects.findFirst({ where: eq(projects.id, issue.projectId) })
  if (!project) return
  const rules = await db
    .select()
    .from(alertRules)
    .where(and(eq(alertRules.projectId, issue.projectId), eq(alertRules.enabled, true), eq(alertRules.metric, 'new_issue')))
  const link = `${env.appUrl}/app/${issue.projectId}/issues/${issue.id}`
  await notifySafely(db, issue.projectId, {
    kind: regression ? 'issue_regressed' : 'issue_new',
    title: issue.title,
    body: issue.detail ?? '',
    link: `/app/${issue.projectId}/issues/${issue.id}`,
    dedupeKey: regression ? `issue:${issue.id}:regressed:${issue.lastSeenAt.toISOString()}` : `issue:${issue.id}:new`,
  })
  for (const rule of rules) {
    const subject = `[${project.name}] ${regression ? 'Regression' : 'New issue'}: ${issue.title}`
    const body = `${issue.detail ?? ''}\n\nOpen issue: ${link}`
    await deliver(db, rule, 1, subject, body, { type: regression ? 'issue_regressed' : 'issue_created', project: project.name, issue: { id: issue.id, type: issue.type, title: issue.title }, url: link })
  }
}

// ─── Retention ───────────────────────────────────────────────────────────────

export async function purgeRetention(db: DB) {
  const res = await db.execute<{ n: number }>(sql`
    with doomed as (
      select t.id from traces t join projects p on p.id = t.project_id
      where t.started_at < now() - make_interval(days => p.retention_days)
      limit 5000
    )
    delete from traces where id in (select id from doomed) returning 1 as n`)
  if (res.rows.length) log.info('retention.purged', { traces: res.rows.length })
  await db.execute(sql`delete from auth_sessions where expires_at < now()`)
  await db.execute(sql`delete from password_resets where expires_at < now()`)
  await db.execute(sql`delete from jobs where attempts >= max_attempts and created_at < now() - interval '7 days'`)
  // Rollups follow the runs they summarize out of retention, then any stale or missing hours are rebuilt.
  await db.execute(sql`
    delete from trace_rollups r using projects p
    where r.project_id = p.id and r.hour < now() - make_interval(days => p.retention_days) - interval '1 hour'`)
  await db.execute(sql`delete from project_usage where day < current_date - 400`)
  await db.execute(sql`delete from notifications where created_at < now() - interval '90 days'`)
  const rebuilt = await reconcileRollups(db)
  if (rebuilt) log.info('rollups.reconciled', { hours: rebuilt })
}

export const handlers: Record<JobType, Handler> = {
  analyze_trace: (db, p) => analyzeTrace(db, String(p.tracePk)),
  eval_trace: (db, p) => evalTrace(db, String(p.tracePk)),
  check_alerts: (db, p) => checkAlerts(db, String(p.projectId)),
  issue_alert: (db, p) => issueAlert(db, String(p.issueId), Boolean(p.regression)),
  purge_retention: (db) => purgeRetention(db),
  daily_digest: (db) => sendDigests(db).then(() => undefined),
  rollup: (db, p) => recomputeRollups(db, String(p.projectId), [new Date(String(p.hour))]),
}
