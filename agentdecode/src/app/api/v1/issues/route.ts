import { NextResponse } from 'next/server'
import { env } from '@/lib/env'
import { apiError, authenticate } from '@/lib/ingest/http'
import { listIssues } from '@/lib/queries'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Issues (grouped problems), most recently seen first. status: open (default), resolved, ignored, all. */
export async function GET(req: Request) {
  const auth = await authenticate(req, 'read')
  if (auth instanceof Response) return auth
  const status = new URL(req.url).searchParams.get('status') ?? 'open'
  if (!['open', 'resolved', 'ignored', 'all'].includes(status)) return apiError(400, 'status must be one of open, resolved, ignored, all')
  const { rows, counts } = await listIssues(auth.projectId, status as 'open')
  return NextResponse.json({
    data: rows.map((i) => ({
      issue_id: i.id,
      type: i.type,
      title: i.title,
      detail: i.detail,
      status: i.status,
      occurrences: i.occurrences,
      first_seen_at: i.firstSeenAt.toISOString(),
      last_seen_at: i.lastSeenAt.toISOString(),
      last_14_days: i.spark,
      diagnosis: i.diagnosis ? { summary: i.diagnosis.summary, root_cause: i.diagnosis.rootCause, fix: i.diagnosis.fix } : null,
      url: `${env.appUrl}/app/${auth.projectId}/issues/${i.id}`,
    })),
    counts,
  })
}
