import { and, eq, inArray, sql } from 'drizzle-orm'
import type { DB } from '@/db'
import { traces } from '@/db/schema'
import type { NormalizedBatch } from './types'

/**
 * Admission control for uploads: a per-project daily run limit and optional sampling.
 *
 * Only *new* runs are counted or dropped. A run that was already accepted keeps receiving its
 * later spans (SDKs and OpenTelemetry deliver one run across several requests), so a run is never
 * cut in half by the limit. Sampling is decided by a hash of the trace id, so every request
 * carrying the same run gets the same answer without any shared state between servers.
 */

export interface AdmissionPolicy {
  dailyRunLimit: number
  sampleRate: number
}

export interface Admission {
  batch: NormalizedBatch
  /** New runs in the request, before limits. */
  newRuns: number
  /** New runs refused because today's limit is used up. */
  limited: number
  /** New runs left out by sampling. */
  sampledOut: number
  /** Seconds until the limit resets (UTC midnight); set when anything was limited. */
  retryAfterSec?: number
}

export const DEFAULT_DAILY_RUN_LIMIT = 10_000
export const MAX_DAILY_RUN_LIMIT = 1_000_000

/** Server-wide default, overridable with DAILY_RUN_LIMIT. Projects can set their own. */
export function defaultDailyRunLimit() {
  const n = Number(process.env.DAILY_RUN_LIMIT)
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), MAX_DAILY_RUN_LIMIT) : DEFAULT_DAILY_RUN_LIMIT
}

export function policyFor(settings: { dailyRunLimit?: number; sampleRate?: number }): AdmissionPolicy {
  const rate = settings.sampleRate
  return {
    dailyRunLimit: settings.dailyRunLimit && settings.dailyRunLimit > 0 ? settings.dailyRunLimit : defaultDailyRunLimit(),
    sampleRate: rate != null && rate >= 0 && rate <= 1 ? rate : 1,
  }
}

/** A stable, evenly spread number in [0, 1) for a trace id (FNV-1a, then the murmur3 finalizer). */
export function sampleScore(traceId: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < traceId.length; i++) {
    h ^= traceId.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  // FNV alone clusters on short, similar ids ("run-1", "run-2"); the finalizer mixes every bit.
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return (h >>> 0) / 0x1_0000_0000
}

export function secondsUntilUtcMidnight(now = new Date()) {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000))
}

export const utcDay = (now = new Date()) => now.toISOString().slice(0, 10)

export async function admitBatch(db: DB, projectId: string, batch: NormalizedBatch, policy: AdmissionPolicy, now = new Date()): Promise<Admission> {
  const ids = new Set<string>()
  for (const s of batch.spans) ids.add(s.traceId)
  for (const t of batch.traces) ids.add(t.traceId)
  if (ids.size === 0) return { batch, newRuns: 0, limited: 0, sampledOut: 0 }

  const existing = new Set<string>()
  const all = [...ids]
  for (let i = 0; i < all.length; i += 1000) {
    const rows = await db
      .select({ traceId: traces.traceId })
      .from(traces)
      .where(and(eq(traces.projectId, projectId), inArray(traces.traceId, all.slice(i, i + 1000))))
    for (const r of rows) existing.add(r.traceId)
  }
  const fresh = all.filter((id) => !existing.has(id)).sort()

  // Sampling: runs that contain an error are always kept, so failures are never sampled away.
  const errored = new Set(batch.spans.filter((s) => s.status === 'error').map((s) => s.traceId))
  const sampled = policy.sampleRate >= 1 ? fresh : fresh.filter((id) => errored.has(id) || sampleScore(id) < policy.sampleRate)

  const day = utcDay(now)
  let granted = 0
  if (sampled.length > 0) {
    // Reserve atomically: the row lock makes concurrent uploads for one project take turns here,
    // so two servers can't both spend the last few runs of the day.
    await db.execute(sql`insert into project_usage (project_id, day) values (${projectId}, ${day}) on conflict do nothing`)
    const res = await db.execute<{ before: number; after: number }>(sql`
      with cur as (select runs from project_usage where project_id = ${projectId} and day = ${day} for update)
      update project_usage u set runs = greatest(cur.runs, least(${policy.dailyRunLimit}::int, cur.runs + ${sampled.length}::int))
      from cur where u.project_id = ${projectId} and u.day = ${day}
      returning cur.runs as before, u.runs as after`)
    const r = res.rows[0]
    granted = r ? Number(r.after) - Number(r.before) : 0
  }

  const admitted = new Set([...existing, ...sampled.slice(0, granted)])
  const out: NormalizedBatch = admitted.size === ids.size
    ? batch
    : { ...batch, spans: batch.spans.filter((s) => admitted.has(s.traceId)), traces: batch.traces.filter((t) => admitted.has(t.traceId)) }

  const limited = sampled.length - granted
  const sampledOut = fresh.length - sampled.length
  await db.execute(sql`
    insert into project_usage (project_id, day, spans, limited, sampled_out)
    values (${projectId}, ${day}, ${out.spans.length}, ${limited}, ${sampledOut})
    on conflict (project_id, day) do update set
      spans = project_usage.spans + excluded.spans,
      limited = project_usage.limited + excluded.limited,
      sampled_out = project_usage.sampled_out + excluded.sampled_out`)

  return { batch: out, newRuns: fresh.length, limited, sampledOut, retryAfterSec: limited > 0 ? secondsUntilUtcMidnight(now) : undefined }
}
