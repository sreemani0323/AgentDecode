import 'server-only'
import { and, eq, gt, sql } from 'drizzle-orm'
import { cookies, headers } from 'next/headers'
import { notFound, redirect } from 'next/navigation'
import { cache } from 'react'
import { getDb } from '@/db'
import { authSessions, memberships, projects, users, type Role } from '@/db/schema'
import { randomToken, sha256 } from './crypto'
import { env } from './env'

export const SESSION_COOKIE = 'ad_session'
const SESSION_DAYS = 30

/** Best-effort client address (first hop of X-Forwarded-For behind a proxy). */
export async function clientIp() {
  const h = await headers()
  return h.get('x-forwarded-for')?.split(',')[0]?.trim() || h.get('x-real-ip') || 'local'
}

export async function createSession(userId: string) {
  const db = await getDb()
  const token = randomToken(48)
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000)
  const h = await headers()
  await db.insert(authSessions).values({
    tokenHash: sha256(token),
    userId,
    expiresAt,
    userAgent: h.get('user-agent')?.slice(0, 300) ?? null,
    ip: (await clientIp()).slice(0, 64),
  })
  const jar = await cookies()
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: env.isProd && env.appUrl.startsWith('https://'),
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  })
}

/** Sign out: delete the session server-side (a stolen cookie stops working), then the cookie. */
export async function destroySession() {
  const jar = await cookies()
  const token = jar.get(SESSION_COOKIE)?.value
  if (token) {
    const db = await getDb()
    await db.delete(authSessions).where(eq(authSessions.tokenHash, sha256(token)))
  }
  jar.delete(SESSION_COOKIE)
}

/** Hash of the current request's session token, for "this device" checks. */
export async function currentSessionHash(): Promise<string | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value
  return token ? sha256(token) : null
}

export type CurrentUser = { id: string; email: string; name: string; hasPassword: boolean }

/** The signed-in user for this request, or null. Memoized per request. */
export const getUser = cache(async (): Promise<CurrentUser | null> => {
  const jar = await cookies()
  const token = jar.get(SESSION_COOKIE)?.value
  if (!token) return null
  const db = await getDb()
  const [row] = await db
    .select({ id: users.id, email: users.email, name: users.name, hasPassword: sql<boolean>`${users.passwordHash} is not null`, lastSeenAt: authSessions.lastSeenAt })
    .from(authSessions)
    .innerJoin(users, eq(users.id, authSessions.userId))
    .where(and(eq(authSessions.tokenHash, sha256(token)), gt(authSessions.expiresAt, new Date())))
    .limit(1)
  if (!row) return null
  // Keep "last active" on the sessions list roughly current without a write on every request.
  if (Date.now() - new Date(row.lastSeenAt).getTime() > 5 * 60_000) {
    db.update(authSessions).set({ lastSeenAt: new Date() }).where(eq(authSessions.tokenHash, sha256(token))).catch(() => {})
  }
  return { id: row.id, email: row.email, name: row.name, hasPassword: row.hasPassword }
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
