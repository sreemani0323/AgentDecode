import { and, eq } from 'drizzle-orm'
import { NextResponse } from 'next/server'
import { getDb } from '@/db'
import { memberships, projects } from '@/db/schema'
import { audit } from '@/lib/audit'
import { getUser } from '@/lib/auth'
import { env } from '@/lib/env'
import { listIssues, listTraces, type TraceFilters } from '@/lib/queries'
import { limiter } from '@/lib/rate-limit'
import { serializeTrace, toCsv } from '@/lib/read-api'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** Most rows one download holds. For more, use the read API, which pages through everything. */
const MAX_ROWS = 10_000
const STATUSES = ['ok', 'error', 'running', 'flagged']

/**
 * Download the runs (with the same filters as the Runs page) or the issues of a project as CSV or
 * JSON. Session-authenticated: any member can export what they can already see.
 */
export async function GET(req: Request, { params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  const user = await getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })
  if (!/^[0-9a-f-]{36}$/i.test(projectId)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const db = await getDb()
  const [project] = await db
    .select({ id: projects.id, name: projects.name, workspaceId: projects.workspaceId })
    .from(projects)
    .innerJoin(memberships, and(eq(memberships.workspaceId, projects.workspaceId), eq(memberships.userId, user.id)))
    .where(eq(projects.id, projectId))
    .limit(1)
  if (!project) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const sp = new URL(req.url).searchParams
  const type = sp.get('type') === 'issues' ? 'issues' : 'runs'
  const format = sp.get('format') === 'json' ? 'json' : 'csv'
  const rl = limiter('export', 10, 10 / 600).take(user.id)
  if (!rl.ok) return NextResponse.json({ error: 'Too many downloads. Try again in a few minutes.' }, { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } })

  let rows: Record<string, unknown>[]
  if (type === 'issues') {
    const status = sp.get('status')
    const { rows: list } = await listIssues(projectId, status === 'resolved' || status === 'ignored' || status === 'all' ? status : 'open')
    rows = list.map((i) => ({
      issue_id: i.id,
      type: i.type,
      title: i.title,
      status: i.status,
      occurrences: i.occurrences,
      first_seen_at: i.firstSeenAt.toISOString(),
      last_seen_at: i.lastSeenAt.toISOString(),
      detail: i.detail,
      url: `${env.appUrl}/app/${projectId}/issues/${i.id}`,
    }))
  } else {
    const s = sp.get('status')
    const f: TraceFilters = {
      status: s && STATUSES.includes(s) ? (s as TraceFilters['status']) : undefined,
      q: sp.get('q')?.trim() || undefined,
      session: sp.get('session') || undefined,
      user: sp.get('user') || undefined,
      issue: sp.get('issue') || undefined,
      tool: sp.get('tool') || undefined,
      toolFailed: sp.get('failed') === '1',
      model: sp.get('model') || undefined,
      release: sp.get('release') || undefined,
      limit: 1000,
    }
    rows = []
    // Keyset pages: each query starts where the last one ended, so deep pages stay fast.
    let cursor: string | null | undefined
    do {
      const page = await listTraces(projectId, { ...f, cursor: cursor ?? undefined })
      rows.push(...page.rows.map((r) => serializeTrace(r, env.appUrl, projectId, r.id)))
      cursor = page.nextCursor
    } while (cursor && rows.length < MAX_ROWS)
    rows = rows.slice(0, MAX_ROWS)
  }

  await audit({ workspaceId: project.workspaceId, projectId, actorId: user.id, action: 'export.downloaded', target: project.name, details: { type, format, rows: rows.length } })
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')
  const slug = project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project'
  const filename = `${slug}-${type}-${stamp}.${format}`
  const body = format === 'json' ? JSON.stringify({ project: project.name, exported_at: new Date().toISOString(), truncated: rows.length >= MAX_ROWS, data: rows }, null, 2) : toCsv(rows)
  return new Response(body, {
    headers: {
      'Content-Type': format === 'json' ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    },
  })
}
