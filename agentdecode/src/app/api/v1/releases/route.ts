import { NextResponse } from 'next/server'
import { authenticate } from '@/lib/ingest/http'
import { releaseStats } from '@/lib/queries'
import { compareReleases } from '@/lib/releases'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Releases from the last 90 days, newest first, each compared with the one before it. Use it in CI
 * after a deploy: fail the pipeline when the newest release's verdict is "worse".
 */
export async function GET(req: Request) {
  const auth = await authenticate(req, 'read')
  if (auth instanceof Response) return auth
  const stats = await releaseStats(auth.projectId)
  return NextResponse.json({
    data: stats.map((r, i) => {
      const prev = stats[i + 1]
      const c = prev ? compareReleases(prev, r) : null
      return {
        release: r.release,
        first_seen_at: r.firstSeen.toISOString(),
        last_seen_at: r.lastSeen.toISOString(),
        runs: r.runs,
        failed: r.failed,
        with_problems: r.problems,
        p95_ms: r.p95,
        cost_per_run_usd: r.costPerRun,
        compared_with: prev?.release ?? null,
        verdict: c?.verdict ?? null,
        summary: c?.summary ?? null,
        changes: c?.changes.map((x) => ({ metric: x.metric, from: x.from, to: x.to, direction: x.direction })) ?? [],
      }
    }),
  })
}
