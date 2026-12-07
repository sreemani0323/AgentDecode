'use server'

import { and, eq, gt, isNull, sql } from 'drizzle-orm'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { getDb } from '@/db'
import { authSessions, invites, memberships, passwordResets, projects, users, workspaces } from '@/db/schema'
import { provisionAccount } from '@/lib/accounts'
import { clientIp, createSession, destroySession } from '@/lib/auth'
import { hashPassword, randomToken, sha256, verifyPassword } from '@/lib/crypto'
import { env } from '@/lib/env'
import { sendEmail } from '@/lib/notify'
import { sendVerification } from '@/lib/email-verification'
import { passwordSchema as password } from '@/lib/password'
import { limiter } from '@/lib/rate-limit'

export type FormState = { error?: string; ok?: string; fields?: Record<string, string> } | undefined

const email = z.string().trim().toLowerCase().email('Enter a valid email address').max(254)

function safeNext(next: FormDataEntryValue | null): string {
  const n = typeof next === 'string' ? next : ''
  return n.startsWith('/') && !n.startsWith('//') ? n : '/app'
}

/** Accept a pending invite for `userId` if the token is valid. Returns the workspace id. */
async function acceptInviteToken(userId: string, userEmail: string, token: string) {
  const db = await getDb()
  const invite = await db.query.invites.findFirst({
    where: and(eq(invites.tokenHash, sha256(token)), isNull(invites.acceptedAt), gt(invites.expiresAt, new Date())),
  })
  if (!invite) return null
  if (invite.email.toLowerCase() !== userEmail.toLowerCase()) return null
  await db.transaction(async (tx) => {
    await tx.insert(memberships).values({ workspaceId: invite.workspaceId, userId, role: invite.role }).onConflictDoNothing()
    await tx.update(invites).set({ acceptedAt: new Date() }).where(eq(invites.id, invite.id))
  })
  return invite.workspaceId
}

export async function signup(_prev: FormState, form: FormData): Promise<FormState> {
  if (!env.passwordAuth) return { error: 'Password sign-in is turned off on this server. Use Google or GitHub.' }
  const fields = { name: String(form.get('name') ?? ''), email: String(form.get('email') ?? '') }
  if (!env.signupsEnabled && !form.get('invite')) return { error: 'Sign-ups are closed on this server. Ask an admin for an invite.', fields }
  const rl = limiter('signup', 5, 5 / 600).take(await clientIp())
  if (!rl.ok) return { error: `Too many sign-up attempts. Try again in ${Math.ceil(rl.retryAfterSec / 60)} minutes.`, fields }

  const parsed = z
    .object({ name: z.string().trim().min(1, 'Enter your name').max(100), email, password })
    .safeParse({ name: form.get('name'), email: form.get('email'), password: form.get('password') })
  if (!parsed.success) return { error: parsed.error.issues[0].message, fields }
  const { name, email: mail, password: pw } = parsed.data

  const db = await getDb()
  const existing = await db.query.users.findFirst({ where: sql`lower(${users.email}) = ${mail}`, columns: { id: true } })
  if (existing) return { error: 'An account with this email already exists. Log in instead.', fields }

  const passwordHash = await hashPassword(pw)
  const user = await provisionAccount(db, { email: mail, name, passwordHash })
  // Ask them to confirm the address. Not required to use the app; it protects the account (see lib/oauth.ts).
  if (env.email.resendKey) await sendVerification(db, user).catch(() => undefined)

  const invite = form.get('invite')
  if (typeof invite === 'string' && invite) await acceptInviteToken(user.id, mail, invite)
  await createSession(user.id)
  redirect(safeNext(form.get('next')))
}

export async function login(_prev: FormState, form: FormData): Promise<FormState> {
  if (!env.passwordAuth) return { error: 'Password sign-in is turned off on this server. Use Google or GitHub.' }
  const fields = { email: String(form.get('email') ?? '') }
  const parsed = z.object({ email, password: z.string().min(1, 'Enter your password') }).safeParse({ email: form.get('email'), password: form.get('password') })
  if (!parsed.success) return { error: parsed.error.issues[0].message, fields }

  const rl = limiter('login', 10, 10 / 900).take(`${await clientIp()}:${parsed.data.email}`)
  if (!rl.ok) return { error: `Too many attempts. Try again in ${Math.ceil(rl.retryAfterSec / 60)} minutes.`, fields }

  const db = await getDb()
  const user = await db.query.users.findFirst({ where: sql`lower(${users.email}) = ${parsed.data.email}` })
  // Verify against a dummy hash when the user doesn't exist so timing doesn't reveal accounts.
  const ok = await verifyPassword(parsed.data.password, user?.passwordHash ?? 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(86) + '==')
  if (!user || !ok) return { error: 'Email or password is incorrect.', fields }

  const invite = form.get('invite')
  if (typeof invite === 'string' && invite) await acceptInviteToken(user.id, user.email, invite)
  await createSession(user.id)
  redirect(safeNext(form.get('next')))
}

export async function logout() {
  await destroySession()
  redirect('/login')
}

export async function requestPasswordReset(_prev: FormState, form: FormData): Promise<FormState> {
  if (!env.passwordAuth) return { error: 'Password sign-in is turned off on this server. Use Google or GitHub.' }
  const parsed = email.safeParse(form.get('email'))
  if (!parsed.success) return { error: parsed.error.issues[0].message }
  const rl = limiter('reset', 5, 5 / 900).take(await clientIp())
  if (!rl.ok) return { error: 'Too many requests. Try again later.' }
  const db = await getDb()
  const user = await db.query.users.findFirst({ where: sql`lower(${users.email}) = ${parsed.data}` })
  if (user) {
    const token = randomToken(48)
    await db.insert(passwordResets).values({ tokenHash: sha256(token), userId: user.id, expiresAt: new Date(Date.now() + 3_600_000) })
    const link = `${env.appUrl}/reset-password?token=${token}`
    await sendEmail(user.email, 'Reset your AgentDecode password', `Someone asked to reset the password for this account.\n\nSet a new password (link valid for 1 hour):\n${link}\n\nIf this wasn't you, ignore this email.`)
  }
  // Same answer either way, so this form can't be used to discover accounts.
  return { ok: 'If an account exists for that email, a reset link is on its way.' }
}

export async function resetPassword(_prev: FormState, form: FormData): Promise<FormState> {
  if (!env.passwordAuth) return { error: 'Password sign-in is turned off on this server. Use Google or GitHub.' }
  const token = String(form.get('token') ?? '')
  const parsed = password.safeParse(form.get('password'))
  if (!parsed.success) return { error: parsed.error.issues[0].message }
  const db = await getDb()
  const reset = await db.query.passwordResets.findFirst({
    where: and(eq(passwordResets.tokenHash, sha256(token)), isNull(passwordResets.usedAt), gt(passwordResets.expiresAt, new Date())),
  })
  if (!reset) return { error: 'This reset link is invalid or has expired. Request a new one.' }
  const passwordHash = await hashPassword(parsed.data)
  await db.transaction(async (tx) => {
    // Opening the reset link proves they control the address.
    await tx.update(users).set({ passwordHash, emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())` }).where(eq(users.id, reset.userId))
    await tx.update(passwordResets).set({ usedAt: new Date() }).where(eq(passwordResets.tokenHash, reset.tokenHash))
    // Sign out every existing session for this account.
    await tx.delete(authSessions).where(eq(authSessions.userId, reset.userId))
  })
  await createSession(reset.userId)
  redirect('/app')
}
