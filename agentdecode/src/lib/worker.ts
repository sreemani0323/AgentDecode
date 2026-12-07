import 'server-only'
import { getDb } from '@/db'
import { drain, enqueue, nextDueIn } from './jobs'
import { log } from './log'
import { handlers } from './processing'

/** Run due jobs for up to `budgetMs`. Used by the in-process loop, the cron route and `after()`. */
export async function runJobs(budgetMs = 8_000) {
  const db = await getDb()
  return drain(db, handlers, { budgetMs })
}

/**
 * Serverless: there is no always-on worker, so after an upload keep this invocation alive until the
 * follow-up jobs it caused (analysis, then the debounced alert check) have run, up to `budgetMs`.
 * Without this an agent that sends one run and goes quiet would not be alerted on until the daily cron.
 */
export async function runUntilQuiet(budgetMs = 45_000) {
  const db = await getDb()
  const deadline = Date.now() + budgetMs
  while (Date.now() < deadline) {
    await drain(db, handlers, { budgetMs: deadline - Date.now() })
    const wait = await nextDueIn(db, deadline - Date.now())
    if (wait == null) break
    await new Promise((r) => setTimeout(r, Math.min(wait + 250, Math.max(0, deadline - Date.now()))))
  }
}

export async function scheduleMaintenance() {
  const db = await getDb()
  const hour = new Date().toISOString().slice(0, 13)
  await enqueue(db, 'purge_retention', {}, { dedupeKey: `purge:${hour}` })
  // Yesterday's summaries; repeat runs are no-ops because each notification is created once.
  await enqueue(db, 'daily_digest', {}, { dedupeKey: `digest:${hour.slice(0, 10)}`, delayMs: 60_000 })
}

const g = globalThis as unknown as { __adWorker?: NodeJS.Timeout }

/** A lightweight polling loop for single-server deployments (Docker, Render, Fly, a VM). */
export function startInProcessWorker(intervalMs = 2_000) {
  if (g.__adWorker) return
  let busy = false
  let lastMaintenance = 0
  let pausedUntil = 0
  g.__adWorker = setInterval(async () => {
    if (busy || Date.now() < pausedUntil) return
    busy = true
    try {
      if (Date.now() - lastMaintenance > 3_600_000) {
        lastMaintenance = Date.now()
        await scheduleMaintenance()
      }
      await runJobs(intervalMs * 5)
    } catch (err) {
      // Back off while the database is unavailable instead of logging every tick.
      pausedUntil = Date.now() + 30_000
      log.error('worker.tick_failed', { error: err instanceof Error ? err.message : String(err), retryInSec: 30 })
    } finally {
      busy = false
    }
  }, intervalMs)
  g.__adWorker.unref?.()
  log.info('worker.started', { intervalMs })
}
