/**
 * Standalone background worker: analyzes traces, runs evals, sends alerts, purges old data.
 * Run one or more of these next to the web app when you set IN_PROCESS_WORKER=false
 * (useful when you scale the web tier horizontally). Jobs are claimed with SKIP LOCKED,
 * so any number of workers can run safely.
 *
 *   DATABASE_URL=postgres://… npm run worker
 */
import { closeDb, getDb } from '@/db'
import { log } from '@/lib/log'
import { runJobs, scheduleMaintenance } from '@/lib/worker'

await getDb()
log.info('worker.started', {})

let stopping = false
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    if (stopping) process.exit(1)
    stopping = true
    log.info('worker.stopping', { signal: sig })
  })
}

let lastMaintenance = 0
let backoff = 0
while (!stopping) {
  try {
    if (Date.now() - lastMaintenance > 10 * 60_000) {
      await scheduleMaintenance()
      lastMaintenance = Date.now()
    }
    const processed = await runJobs(10_000)
    backoff = 0
    if (!processed) await sleep(1_000)
  } catch (err) {
    backoff = Math.min(30_000, (backoff || 1_000) * 2)
    log.error('worker.error', { error: err instanceof Error ? err.message : String(err), retryInMs: backoff })
    await sleep(backoff)
  }
}
await closeDb()
log.info('worker.stopped', {})

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms))
}
