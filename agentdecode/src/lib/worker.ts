import 'server-only'
import { getDb } from '@/db'
import { drain, enqueue } from './jobs'
import { log } from './log'
import { handlers } from './processing'

/** Run due jobs for up to `budgetMs`. Used by the in-process loop, the cron route and `after()`. */
export async function runJobs(budgetMs = 8_000) {
  const db = await getDb()
  return drain(db, handlers, { budgetMs })
}

export async function scheduleMaintenance() {
  const db = await getDb()
  const hour = new Date().toISOString().slice(0, 13)
  await enqueue(db, 'purge_retention', {}, { dedupeKey: `purge:${hour}` })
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
