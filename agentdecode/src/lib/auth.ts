import 'server-only'
import { and, eq, gt } from 'drizzle-orm'
import { cookies } from 'next/headers'
import { notFound, redirect } from 'next/navigation'
import { cache } from 'react'
import { getDb } from '@/db'
import { authSessions, memberships, projects, users, type Role } from '@/db/schema'
import { randomToken, sha256 } from './crypto'
import { env } from './env'

export const SESSION_COOKIE = 'ad_session'
const SESSION_DAYS = 30

export async function createSession(userId: string) {
  const db = await getDb()
  const token = randomToken(48)
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000)
  await db.insert(authSessions).values({ tokenHash: sha256(token), userId, expiresAt })
  const jar = await cookies()
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: env.isProd && env.appUrl.startsWith('https://'),
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  })
}

export async function destroySession() {
  const jar = await cookies()
  const token = jar.get(SESSION_COOKIE)?.value
  if (token) {
    const db = await getDb()
    await db.delete(authSessions).where(eq(authSessions.tokenHash, sha256(token)))
  }
  jar.delete(SESSION_COOKIE)
}

export type CurrentUser = { id: string; email: string; name: string }

/** The signed-in user for this request, or null. Memoized per request. */
export const getUser = cache(async (): Promise<CurrentUser | null> => {
  const jar = await cookies()
  const token = jar.get(SESSION_COOKIE)?.value
  if (!token) return null
  const db = await getDb()
  const [row] = await db
    .select({ id: users.id, email: users.email, name: users.name, expiresAt: authSessions.expiresAt })
    .from(authSessions)
    .innerJoin(users, eq(users.id, authSessions.userId))
    .where(and(eq(authSessions.tokenHash, sha256(token)), gt(authSessions.expiresAt, new Date())))
    .limit(1)
  if (!row) return null
  return { id: row.id, email: row.email, name: row.name }
})

export async function requireUser(): Promise<CurrentUser> {
  const user = await getUser()
  if (!user) redirect('/login')
  return user
}

export type ProjectAccess = { user: CurrentUser; project: typeof projects.$inferSelect; role: Role }

/** Load a project the current user can access, or 404 (never reveal that it exists). */
export const requireProject = cache(async (projectId: string): Promise<ProjectAccess> => {
  const user = await requireUser()
  if (!/^[0-9a-f-]{36}$/i.test(projectId)) notFound()
  const db = await getDb()
  const [row] = await db
    .select({ project: projects, role: memberships.role })
    .from(projects)
    .innerJoin(memberships, and(eq(memberships.workspaceId, projects.workspaceId), eq(memberships.userId, user.id)))
    .where(eq(projects.id, projectId))
    .limit(1)
  if (!row) notFound()
  return { user, project: row.project, role: row.role }
})

export async function requireWorkspaceRole(workspaceId: string, roles: Role[]) {
  const user = await requireUser()
  const db = await getDb()
  const m = await db.query.memberships.findFirst({
    where: and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, user.id)),
  })
  if (!m || !roles.includes(m.role)) throw new Error('You do not have permission to do that')
  return { user, role: m.role }
}
