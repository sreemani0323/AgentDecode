export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  const { log } = await import('./lib/log')
  try {
    const { getDb } = await import('./db')
    // Connect and apply migrations at boot so the first request doesn't pay for it.
    await getDb()
  } catch (err) {
    log.error('db.boot_failed', { error: err instanceof Error ? err.message : String(err) })
  }
  const { env } = await import('./lib/env')
  if (env.inProcessWorker) {
    const { startInProcessWorker } = await import('./lib/worker')
    startInProcessWorker()
  }
}
