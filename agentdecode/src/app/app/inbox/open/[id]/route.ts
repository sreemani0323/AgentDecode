import { and, eq, isNull } from 'drizzle-orm'
import { NextResponse } from 'next/server'
import { getDb } from '@/db'
import { notifications } from '@/db/schema'
import { getUser } from '@/lib/auth'

export const dynamic = 'force-dynamic'

/** Open a notification: mark it read, then go to what it is about. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await getUser()
  const to = (path: string) => NextResponse.redirect(new URL(path, req.url), 303)
  if (!user) return to('/login')
  if (!/^[0-9a-f-]{36}$/i.test(id)) return to('/app/inbox')
  const db = await getDb()
  const n = await db.query.notifications.findFirst({ where: and(eq(notifications.id, id), eq(notifications.userId, user.id)), columns: { link: true } })
  if (!n) return to('/app/inbox')
  await db.update(notifications).set({ readAt: new Date() }).where(and(eq(notifications.id, id), isNull(notifications.readAt)))
  // Links are written by the server, but only ever follow paths inside the app.
  return to(n.link.startsWith('/app/') ? n.link : '/app/inbox')
}
