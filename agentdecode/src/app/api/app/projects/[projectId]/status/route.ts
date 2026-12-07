import { and, desc, eq, sql } from 'drizzle-orm'
import { NextResponse } from 'next/server'
import { getDb } from '@/db'
import { memberships, projects, traces } from '@/db/schema'
import { getUser } from '@/lib/auth'

export const dynamic = 'force-dynamic'

/**
 * Has this project received any runs yet? Polled by the setup screen so it can confirm the
 * connection the moment the first run lands. Session-authenticated, members only.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  const user = await getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })
  if (!/^[0-9a-f-]{36}$/i.test(projectId)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const db = await getDb()
  const [access] = await db
    .select({ id: projects.id })
    .from(projects)
    .innerJoin(memberships, and(eq(memberships.workspaceId, projects.workspaceId), eq(memberships.userId, user.id)))
    .where(eq(projects.id, projectId))
    .limit(1)
  if (!access) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const [count] = await db.select({ n: sql<number>`count(*)::int` }).from(traces).where(eq(traces.projectId, projectId))
  const [latest] = await db
    .select({ id: traces.id, name: traces.name, status: traces.status, spanCount: traces.spanCount, receivedAt: traces.createdAt })
    .from(traces)
    .where(eq(traces.projectId, projectId))
    .orderBy(desc(traces.createdAt))
    .limit(1)
  return NextResponse.json({ runs: count?.n ?? 0, latest: latest ?? null }, { headers: { 'Cache-Control': 'no-store' } })
}
