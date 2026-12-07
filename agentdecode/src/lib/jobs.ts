import { sql } from 'drizzle-orm'
import type { DB } from '@/db'
import { jobs } from '@/db/schema'
import { log } from './log'

export type JobType = 'analyze_trace' | 'eval_trace' | 'check_alerts' | 'issue_alert' | 'purge_retention' | 'rollup' | 'daily_digest'

type Executor = Pick<DB, 'insert' | 'execute'>

/**
 * Enqueue a job. With a dedupe key, a pending job with the same key is pushed back to
 * `runAt` (a trailing debounce, capped at `maxDelayMs` after the first request) and a
 * running one is flagged to run once more when it finishes. Pass a transaction as `tx`
 * to make the enqueue atomic with the data change that caused it (transactional outbox).
 */
export async function enqueue(
  tx: Executor,
  type: JobType,
  payload: Record<string, unknown>,
  opts: { dedupeKey?: string; delayMs?: number; maxDelayMs?: number; maxAttempts?: number } = {},
) {
  const runAt = new Date(Date.now() + (opts.delayMs ?? 0))
  const maxDelaySec = Math.ceil((opts.maxDelayMs ?? 60_000) / 1000)
  await tx
    .insert(jobs)
    .values({ type, payload, dedupeKey: opts.dedupeKey ?? null, runAt, maxAttempts: opts.maxAttempts ?? 5 })
    .onConflictDoUpdate({
      target: jobs.dedupeKey,
      set: {
        payload: sql`excluded.payload`,
        attempts: 0,
        lastError: null,
        runAt: sql`least(excluded.run_at, ${jobs.createdAt} + make_interval(secs => ${maxDelaySec}))`,
        rerun: sql`${jobs.lockedUntil} is not null and ${jobs.lockedUntil} > now()`,
      },
    })
}

export interface ClaimedJob {
  id: number
  type: JobType
  payload: Record<string, unknown>
  attempts: number
  maxAttempts: number
}

/** Claim up to `limit` due jobs. Locks expire so a crashed worker's jobs are retried. */
export async function claim(db: DB, limit: number, lockMs = 60_000): Promise<ClaimedJob[]> {
  const res = await db.execute<{ id: number; type: JobType; payload: Record<string, unknown>; attempts: number; max_attempts: number }>(sql`
    update jobs set locked_until = now() + make_interval(secs => ${lockMs / 1000}), attempts = attempts + 1
    where id in (
      select id from jobs
      where run_at <= now()
        and (locked_until is null or locked_until < now())
        and attempts < max_attempts
      order by run_at
      limit ${limit}
      for update skip locked
    )
    returning id, type, payload, attempts, max_attempts`)
  return res.rows.map((r) => ({ id: Number(r.id), type: r.type, payload: r.payload, attempts: r.attempts, maxAttempts: r.max_attempts }))
}

/** Milliseconds until the next job can run (0 if one is due now), or null if none is due within `horizonMs`. */
export async function nextDueIn(db: DB, horizonMs: number): Promise<number | null> {
  const res = await db.execute<{ ms: number | null }>(sql`
    select (extract(epoch from (min(greatest(run_at, coalesce(locked_until, run_at))) - now())) * 1000)::float8 as ms
    from jobs
    where attempts < max_attempts
      and greatest(run_at, coalesce(locked_until, run_at)) <= now() + make_interval(secs => ${horizonMs / 1000})`)
  const ms = res.rows[0]?.ms
  return ms == null ? null : Math.max(0, Number(ms))
}

export async function complete(db: DB, id: number) {
  // If the job was re-enqueued while running, run it again instead of deleting it.
  const again = await db.execute(sql`
    update jobs set rerun = false, locked_until = null, attempts = 0, created_at = now()
    where id = ${id} and rerun returning id`)
  if (again.rows.length === 0) await db.execute(sql`delete from jobs where id = ${id} and not rerun`)
}

export async function fail(db: DB, job: ClaimedJob, err: unknown) {
  const message = err instanceof Error ? err.message : String(err)
  // Exponential backoff: 10s, 40s, 160s, …
  const backoffSec = 10 * 4 ** (job.attempts - 1)
  await db.execute(sql`
    update jobs set locked_until = null, last_error = ${message.slice(0, 2000)},
      run_at = now() + make_interval(secs => ${backoffSec})
    where id = ${job.id}`)
  if (job.attempts >= job.maxAttempts) log.error('job.dead', { id: job.id, type: job.type, error: message })
}

export type Handler = (db: DB, payload: Record<string, unknown>) => Promise<void>

/** Process due jobs until none are left or the time budget is spent. Returns how many ran. */
export async function drain(db: DB, handlers: Partial<Record<JobType, Handler>>, opts: { budgetMs?: number; batch?: number } = {}) {
  const deadline = Date.now() + (opts.budgetMs ?? 10_000)
  let processed = 0
  while (Date.now() < deadline) {
    const batch = await claim(db, opts.batch ?? 10)
    if (batch.length === 0) break
    for (const job of batch) {
      const handler = handlers[job.type]
      try {
        if (!handler) throw new Error(`No handler for job type ${job.type}`)
        await handler(db, job.payload)
        await complete(db, job.id)
      } catch (err) {
        log.warn('job.failed', { id: job.id, type: job.type, attempt: job.attempts, error: err instanceof Error ? err.message : String(err) })
        await fail(db, job, err)
      }
      processed++
    }
  }
  return processed
}
