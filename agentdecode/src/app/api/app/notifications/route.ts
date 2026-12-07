import { NextResponse } from 'next/server'
import { getDb } from '@/db'
import { getUser } from '@/lib/auth'
import { listNotifications, unreadCount } from '@/lib/notifications'

export const dynamic = 'force-dynamic'

/**
 * Unread count plus notifications newer than `since`, for the sidebar badge and browser
 * notifications. Polled by open tabs; session-authenticated.
 */
export async function GET(req: Request) {
  const user = await getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })
  const raw = new URL(req.url).searchParams.get('since')
  const since = raw ? new Date(raw) : null
  const db = await getDb()
  const [unread, items] = await Promise.all([
    unreadCount(db, user.id),
    since && !Number.isNaN(since.getTime()) ? listNotifications(db, user.id, { unreadOnly: true, since: new Date(since.getTime() + 1), limit: 5 }) : Promise.resolve([]),
  ])
  return NextResponse.json(
    { unread, now: new Date().toISOString(), items: items.map((n) => ({ id: n.id, title: n.title, body: n.body, project: n.projectName, createdAt: n.createdAt.toISOString() })) },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
