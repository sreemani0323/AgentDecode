import { sql } from 'drizzle-orm'
import type { DB } from '@/db'

/**
 * Hourly rollups: the dashboard's charts and totals read one row per project-hour from
 * `trace_rollups` instead of scanning every run, so they cost the same at 100 runs or 10 million.
 *
 * - Rows are recomputed from `traces`, never incremented, so a recompute is safe to repeat and a
 *   duplicate or late job can't double count.
 * - A `rollup` job is queued (deduplicated per project-hour) after each run is analyzed, so a row
 *   follows its runs within seconds.
 * - The hourly maintenance job reconciles: it rebuilds any recent hour whose row is missing or older
 *   than its runs. That covers projects created before rollups existed and any job that was lost.
 * - Percentiles come from a duration histogram (like Prometheus histograms), so the overview's p50
 *   and p95 are estimates within one bucket. Exact percentiles remain where they matter for a
 *   verdict: the health line and release comparison read raw runs over short windows.
 */

/** Upper bounds (ms) of the duration buckets. The last bucket holds everything slower. */
export const ROLLUP_BOUNDS_MS = [250, 500, 1_000, 2_000, 3_000, 5_000, 8_000, 13_000, 20_000, 30_000, 60_000, 120_000, 300_000]
export const HIST_SIZE = ROLLUP_BOUNDS_MS.length + 1

export function bucketIndex(ms: number) {
  const i = ROLLUP_BOUNDS_MS.findIndex((b) => ms < b)
  return i === -1 ? ROLLUP_BOUNDS_MS.length : i
}

export function mergeHist(into: number[], add: readonly number[]) {
  for (let i = 0; i < HIST_SIZE; i++) into[i] = (into[i] ?? 0) + (add[i] ?? 0)
  return into
}

/** Estimate the q-quantile (0–1) by linear interpolation inside the bucket that holds it. */
export function histQuantile(hist: readonly number[], q: number): number | null {
  const total = hist.reduce((a, b) => a + b, 0)
  if (total === 0) return null
  const rank = q * total
  let seen = 0
  for (let i = 0; i < HIST_SIZE; i++) {
    const n = hist[i] ?? 0
    if (n > 0 && seen + n >= rank) {
      const lo = i === 0 ? 0 : ROLLUP_BOUNDS_MS[i - 1]
      const hi = i < ROLLUP_BOUNDS_MS.length ? ROLLUP_BOUNDS_MS[i] : lo * 2
      return lo + ((rank - seen) / n) * (hi - lo)
    }
    seen += n
  }
  return ROLLUP_BOUNDS_MS[ROLLUP_BOUNDS_MS.length - 1] * 2
}

const histSql = sql.raw(
  `array[${[0, ...ROLLUP_BOUNDS_MS]
    .map((lo, i) => {
      const hi = ROLLUP_BOUNDS_MS[i]
      return hi === undefined ? `count(*) filter (where duration_ms >= ${lo})::int` : `count(*) filter (where duration_ms >= ${lo} and duration_ms < ${hi})::int`
    })
    .join(', ')}]`,
)

/** Rebuild the rows for these hours of one project from its runs. Hours with no runs are removed. */
export async function recomputeRollups(db: DB, projectId: string, hours: Date[]) {
  if (hours.length === 0) return
  const list = sql.join(
    [...new Set(hours.map((h) => truncHour(h).toISOString()))].map((h) => sql`${h}::timestamptz`),
    sql`, `,
  )
  await db.transaction(async (tx) => {
    await tx.execute(sql`delete from trace_rollups where project_id = ${projectId} and hour in (${list})`)
    await tx.execute(sql`
      insert into trace_rollups (project_id, hour, runs, errors, flagged, cost_usd, tokens, duration_hist, updated_at)
      select project_id, date_trunc('hour', started_at, 'UTC') as hour,
        count(*)::int,
        count(*) filter (where status = 'error')::int,
        count(*) filter (where status <> 'error' and issue_count > 0)::int,
        coalesce(sum(cost_usd), 0)::float8,
        coalesce(sum(input_tokens + output_tokens), 0)::float8,
        ${histSql},
        now()
      from traces
      where project_id = ${projectId} and date_trunc('hour', started_at, 'UTC') in (${list})
      group by 1, 2
      on conflict (project_id, hour) do update set
        runs = excluded.runs, errors = excluded.errors, flagged = excluded.flagged, cost_usd = excluded.cost_usd,
        tokens = excluded.tokens, duration_hist = excluded.duration_hist, updated_at = excluded.updated_at`)
  })
}

/**
 * Find recent project-hours whose rollup is missing or older than a run in it, and rebuild them.
 * Bounded per call; the hourly maintenance job keeps calling until it catches up.
 */
export async function reconcileRollups(db: DB, opts: { projectId?: string; days?: number; limit?: number } = {}) {
  const days = opts.days ?? 31
  const res = await db.execute<{ project_id: string; hour: string }>(sql`
    select t.project_id, date_trunc('hour', t.started_at, 'UTC')::text as hour
    from traces t
    left join trace_rollups r on r.project_id = t.project_id and r.hour = date_trunc('hour', t.started_at, 'UTC')
    where t.started_at >= now() - make_interval(days => ${days})
      ${opts.projectId ? sql`and t.project_id = ${opts.projectId}` : sql``}
    group by 1, 2, r.updated_at
    having r.updated_at is null or max(t.updated_at) > r.updated_at
    limit ${opts.limit ?? 2000}`)
  const byProject = new Map<string, Date[]>()
  for (const r of res.rows) byProject.set(r.project_id, [...(byProject.get(r.project_id) ?? []), new Date(r.hour)])
  for (const [projectId, hours] of byProject) {
    for (let i = 0; i < hours.length; i += 200) await recomputeRollups(db, projectId, hours.slice(i, i + 200))
  }
  return res.rows.length
}

export function truncHour(d: Date) {
  const t = new Date(d)
  t.setUTCMinutes(0, 0, 0)
  return t
}

export interface RollupRow {
  hour: Date
  runs: number
  errors: number
  flagged: number
  costUsd: number
  tokens: number
  hist: number[]
}

/** Rollup rows for a project from `since` (inclusive, rounded down to the hour), oldest first. */
export async function readRollups(db: DB, projectId: string, since: Date): Promise<RollupRow[]> {
  const res = await db.execute<{ hour: string; runs: number; errors: number; flagged: number; cost_usd: number; tokens: number; duration_hist: number[] }>(sql`
    select hour::text as hour, runs, errors, flagged, cost_usd, tokens, duration_hist
    from trace_rollups where project_id = ${projectId} and hour >= ${truncHour(since).toISOString()}::timestamptz
    order by hour`)
  return res.rows.map((r) => ({
    hour: new Date(r.hour),
    runs: r.runs,
    errors: r.errors,
    flagged: r.flagged,
    costUsd: Number(r.cost_usd),
    tokens: Number(r.tokens),
    hist: (r.duration_hist ?? []).map(Number),
  }))
}
