'use server'

import { and, eq, ne, sql } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { getDb } from '@/db'
import { authSessions, memberships, users, workspaces } from '@/db/schema'
import { currentSessionHash, destroySession, requireUser } from '@/lib/auth'
import { hashPassword, verifyPassword } from '@/lib/crypto'
import { invalidateKeyCache } from '@/lib/ingest/http'
import { env } from '@/lib/env'
import { passwordSchema } from '@/lib/password'
import { sendVerification } from '@/lib/email-verification'
import { limiter } from '@/lib/rate-limit'

export type AccountState = { error?: string; ok?: string } | undefined

export async function updateName(_prev: AccountState, form: FormData): Promise<AccountState> {
  const user = await requireUser()
  const parsed = z.string().trim().min(1, 'Enter your name').max(100).safeParse(form.get('name'))
  if (!parsed.success) return { error: parsed.error.issues[0].message }
  const db = await getDb()
  await db.update(users).set({ name: parsed.data }).where(eq(users.id, user.id))
  revalidatePath('/app', 'layout')
  return { ok: 'Name saved.' }
}

/** Change (or, for GitHub-only accounts, set) the password. Signs out every other session. */
export async function changePassword(_prev: AccountState, form: FormData): Promise<AccountState> {
  if (!env.passwordAuth) return { error: 'Password sign-in is turned off on this server.' }
  const user = await requireUser()
  const db = await getDb()
  const row = await db.query.users.findFirst({ where: eq(users.id, user.id), columns: { passwordHash: true } })
  if (row?.passwordHash) {
    const ok = await verifyPassword(String(form.get('current') ?? ''), row.passwordHash)
    if (!ok) return { error: 'Your current password is incorrect.' }
  }
  const parsed = passwordSchema.safeParse(form.get('password'))
  if (!parsed.success) return { error: parsed.error.issues[0].message }
  const mine = await currentSessionHash()
  await db.transaction(async (tx) => {
    await tx.update(users).set({ passwordHash: await hashPassword(parsed.data) }).where(eq(users.id, user.id))
    await tx.delete(authSessions).where(and(eq(authSessions.userId, user.id), mine ? ne(authSessions.tokenHash, mine) : sql`true`))
  })
  revalidatePath('/app/account')
  return { ok: row?.passwordHash ? 'Password changed. Other devices were signed out.' : 'Password set. Other devices were signed out.' }
}

export async function signOutSession(sessionId: string): Promise<AccountState> {
  const user = await requireUser()
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return { error: 'Unknown session' }
  const db = await getDb()
  await db.delete(authSessions).where(and(eq(authSessions.id, sessionId), eq(authSessions.userId, user.id)))
  revalidatePath('/app/account')
  return { ok: 'Device signed out.' }
}

export async function signOutOtherSessions(): Promise<AccountState> {
  const user = await requireUser()
  const mine = await currentSessionHash()
  if (!mine) return { error: 'Not signed in' }
  const db = await getDb()
  const gone = await db.delete(authSessions).where(and(eq(authSessions.userId, user.id), ne(authSessions.tokenHash, mine))).returning({ id: authSessions.id })
  revalidatePath('/app/account')
  return { ok: gone.length === 1 ? 'Signed out 1 other device.' : `Signed out ${gone.length} other devices.` }
}

/**
 * Delete the account. Workspaces where you're the only member are deleted with all their data.
 * Shared workspaces are kept for the others, but you can't leave one where you're the only owner.
 */
export async function deleteAccount(_prev: AccountState, form: FormData): Promise<AccountState> {
  const user = await requireUser()
  if (String(form.get('confirm') ?? '').trim().toLowerCase() !== user.email.toLowerCase()) return { error: 'Type your email address exactly to confirm.' }
  const db = await getDb()
  const mine = await db.select({ workspaceId: memberships.workspaceId, role: memberships.role }).from(memberships).where(eq(memberships.userId, user.id))
  const soleWorkspaces: string[] = []
  for (const m of mine) {
    const others = await db.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.workspaceId, m.workspaceId), ne(memberships.userId, user.id)))
    if (others.length === 0) soleWorkspaces.push(m.workspaceId)
    else if (m.role === 'owner' && !others.some((o) => o.role === 'owner')) {
      const [ws] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, m.workspaceId))
      return { error: `You're the only owner of "${ws?.name}", which has other members. Make one of them an owner on the Team page first.` }
    }
  }
  await db.transaction(async (tx) => {
    for (const id of soleWorkspaces) await tx.delete(workspaces).where(eq(workspaces.id, id))
    await tx.delete(users).where(eq(users.id, user.id))
  })
  invalidateKeyCache()
  await destroySession()
  redirect('/?deleted=1')
}

/** Send a new "Confirm your email" link to the signed-in user's address. */
export async function resendVerification(): Promise<AccountState> {
  const me = await requireUser()
  const rl = limiter('verify-email', 3, 3 / 3600).take(me.id)
  if (!rl.ok) return { error: 'You’ve asked for three links in the last hour. Check your spam folder, or try again later.' }
  const db = await getDb()
  const row = await db.query.users.findFirst({ where: eq(users.id, me.id), columns: { emailVerifiedAt: true } })
  if (row?.emailVerifiedAt) return { ok: 'Your email is already confirmed.' }
  const sent = await sendVerification(db, me)
  return sent.delivered ? { ok: `Confirmation link sent to ${me.email}.` } : { error: 'This server can’t send email yet (RESEND_API_KEY isn’t set). Ask whoever runs it.' }
}

/** Remove GitHub or Google sign-in, as long as another way to sign in remains. */
export async function disconnectProvider(provider: 'github' | 'google'): Promise<AccountState> {
  const me = await requireUser()
  if (provider !== 'github' && provider !== 'google') return { error: 'Unknown provider.' }
  const db = await getDb()
  const row = await db.query.users.findFirst({ where: eq(users.id, me.id), columns: { passwordHash: true, githubId: true, googleId: true } })
  if (!row) return { error: 'Account not found.' }
  const remaining = [env.passwordAuth ? row.passwordHash : null, provider === 'github' ? row.googleId : row.githubId].filter(Boolean).length
  if (remaining === 0) return { error: env.passwordAuth ? 'This is your only way to sign in. Set a password first, then disconnect it.' : 'This is your only way to sign in. Connect the other provider first, then disconnect this one.' }
  await db.update(users).set(provider === 'github' ? { githubId: null } : { googleId: null }).where(eq(users.id, me.id))
  revalidatePath('/app/account')
  return { ok: `${provider === 'github' ? 'GitHub' : 'Google'} disconnected.` }
}
