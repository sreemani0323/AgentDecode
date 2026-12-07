import { NextResponse } from 'next/server'
import { env } from '@/lib/env'
import { runJobs, scheduleMaintenance } from '@/lib/worker'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * Drain the job queue. For serverless deployments, call this from a scheduler
 * (Vercel Cron, GitHub Actions, cron-job.org) with "Authorization: Bearer $CRON_SECRET".
 */
async function handle(req: Request) {
  if (!env.cronSecret) return NextResponse.json({ error: 'CRON_SECRET is not configured' }, { status: 503 })
  if (req.headers.get('authorization') !== `Bearer ${env.cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  await scheduleMaintenance()
  const processed = await runJobs(50_000)
  return NextResponse.json({ processed })
}

export const GET = handle
export const POST = handle
