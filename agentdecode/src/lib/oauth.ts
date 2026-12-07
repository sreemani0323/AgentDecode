import 'server-only'
import { createHash } from 'node:crypto'
import { and, eq, gt, isNull, sql } from 'drizzle-orm'
import type { DB } from '@/db'
import { authSessions, invites, users } from '@/db/schema'
import { provisionAccount } from './accounts'
import { randomToken, sha256 } from './crypto'
import { env } from './env'

/**
 * Sign-in with GitHub and Google (OAuth 2.0 authorization code flow).
 *
 * Login CSRF is blocked by a random `state` kept in an HttpOnly cookie. Google also uses PKCE.
 * We only accept email addresses the provider reports as verified.
 */

export type Provider = 'github' | 'google'
export const PROVIDERS: Provider[] = ['github', 'google']
export const PROVIDER_NAME: Record<Provider, string> = { github: 'GitHub', google: 'Google' }

export const isProvider = (p: string): p is Provider => (PROVIDERS as string[]).includes(p)
export const providerEnabled = (p: Provider) => env[p].enabled
export const callbackUrl = (p: Provider) => `${env.appUrl}/api/auth/${p}/callback`

/** What we keep from the provider. `email` is set only when the provider says it is verified. */
export interface ProviderProfile {
  providerId: string
  email: string | null
  name: string
}

export interface Pending {
  state: string
  next: string
  verifier?: string
}

const b64url = (buf: Buffer) => buf.toString('base64url')

/** Build the provider's authorization URL and the values to remember until the callback. */
export function authorizationUrl(p: Provider, next: string): { url: URL; pending: Pending } {
  const state = randomToken(32)
  const safeNext = next.startsWith('/') && !next.startsWith('//') ? next : '/app'
  if (p === 'github') {
    const url = new URL('https://github.com/login/oauth/authorize')
    url.searchParams.set('client_id', env.github.clientId)
    url.searchParams.set('redirect_uri', callbackUrl(p))
    url.searchParams.set('scope', 'read:user user:email')
    url.searchParams.set('state', state)
    url.searchParams.set('allow_signup', 'true')
    return { url, pending: { state, next: safeNext } }
  }
  const verifier = randomToken(64)
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  url.searchParams.set('client_id', env.google.clientId)
  url.searchParams.set('redirect_uri', callbackUrl(p))
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('scope', 'openid email profile')
  url.searchParams.set('state', state)
  url.searchParams.set('code_challenge', b64url(createHash('sha256').update(verifier).digest()))
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('prompt', 'select_account')
  return { url, pending: { state, next: safeNext, verifier } }
}

const timeout = () => AbortSignal.timeout(10_000)

/** Exchange the authorization code and read the user's id, verified email and name. */
export async function fetchProfile(p: Provider, code: string, pending: Pending): Promise<ProviderProfile | null> {
  if (p === 'github') {
    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: env.github.clientId, client_secret: env.github.clientSecret, code, redirect_uri: callbackUrl(p) }),
      signal: timeout(),
    })
    const { access_token } = (await tokenRes.json()) as { access_token?: string }
    if (!access_token) return null
    const gh = (path: string) =>
      fetch(`https://api.github.com${path}`, {
        headers: { Authorization: `Bearer ${access_token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'AgentDecode' },
        signal: timeout(),
      }).then((r) => r.json())
    const [profile, emails] = (await Promise.all([gh('/user'), gh('/user/emails')])) as [
      { id?: number; login?: string; name?: string | null },
      { email: string; primary: boolean; verified: boolean }[],
    ]
    if (!profile?.id) return null
    const primary = Array.isArray(emails) ? emails.find((e) => e.primary && e.verified) : undefined
    return { providerId: String(profile.id), email: primary?.email.toLowerCase() ?? null, name: profile.name || profile.login || '' }
  }

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.google.clientId,
      client_secret: env.google.clientSecret,
      code,
      code_verifier: pending.verifier ?? '',
      grant_type: 'authorization_code',
      redirect_uri: callbackUrl(p),
    }),
    signal: timeout(),
  })
  const { access_token } = (await tokenRes.json()) as { access_token?: string }
  if (!access_token) return null
  // Read the profile straight from Google over TLS with the token we were just issued.
  const info = (await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${access_token}` },
    signal: timeout(),
  }).then((r) => r.json())) as { sub?: string; email?: string; email_verified?: boolean; name?: string }
  if (!info?.sub) return null
  return { providerId: info.sub, email: info.email && info.email_verified ? info.email.toLowerCase() : null, name: info.name || '' }
}

const idColumn = (p: Provider) => (p === 'github' ? users.githubId : users.googleId)

export type LinkResult = { ok: true } | { error: 'in_use' }

/**
 * Connect a provider to the account that is already signed in (from Account settings).
 * Refused if that provider account already belongs to someone else. The address is marked
 * confirmed only if the provider verified the same address.
 */
export async function linkProvider(db: DB, p: Provider, profile: ProviderProfile, userId: string): Promise<LinkResult> {
  const owner = await db.query.users.findFirst({ where: eq(idColumn(p), profile.providerId), columns: { id: true } })
  if (owner && owner.id !== userId) return { error: 'in_use' }
  const me = await db.query.users.findFirst({ where: eq(users.id, userId), columns: { email: true, emailVerifiedAt: true } })
  if (!me) return { error: 'in_use' }
  const sameEmail = !!profile.email && profile.email === me.email.toLowerCase()
  await db
    .update(users)
    .set({ [p === 'github' ? 'githubId' : 'googleId']: profile.providerId, ...(sameEmail && !me.emailVerifiedAt ? { emailVerifiedAt: new Date() } : {}) })
    .where(eq(users.id, userId))
  return { ok: true }
}

export type SignInResult = { userId: string; created: boolean } | { error: 'email' | 'signups_closed' }

/**
 * Find or create the account for a provider sign-in.
 *
 * 1. The provider account is already linked: sign in.
 * 2. An account has the same address: link it. If that account's owner never proved they control
 *    the address, whoever created it may not be its owner (they could have signed up first with
 *    someone else's email). The provider has just proved who owns it, so we remove the password and
 *    sign out every session before linking. The rightful owner can set a new password later.
 * 3. Otherwise create an account, if sign-ups are open.
 */
export async function signInWithProvider(db: DB, p: Provider, profile: ProviderProfile, signupsOpen = env.signupsEnabled): Promise<SignInResult> {
  const col = idColumn(p)
  const linked = await db.query.users.findFirst({ where: eq(col, profile.providerId), columns: { id: true } })
  if (linked) return { userId: linked.id, created: false }
  if (!profile.email) return { error: 'email' }

  const existing = await db.query.users.findFirst({ where: sql`lower(${users.email}) = ${profile.email}` })
  if (existing) {
    const takeover = !existing.emailVerifiedAt
    await db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ [p === 'github' ? 'githubId' : 'googleId']: profile.providerId, emailVerifiedAt: existing.emailVerifiedAt ?? new Date(), ...(takeover ? { passwordHash: null } : {}) })
        .where(eq(users.id, existing.id))
      if (takeover) await tx.delete(authSessions).where(eq(authSessions.userId, existing.id))
    })
    return { userId: existing.id, created: false }
  }

  if (!signupsOpen) return { error: 'signups_closed' }
  const user = await provisionAccount(db, {
    email: profile.email,
    name: profile.name || profile.email.split('@')[0],
    passwordHash: null,
    [p === 'github' ? 'githubId' : 'googleId']: profile.providerId,
    emailVerified: true,
  })
  return { userId: user.id, created: true }
}

/**
 * Whether a sign-in may create an account while sign-ups are closed: only when it is returning to
 * a valid invite page (`/invite/<token>`) and the invite was sent to this verified address.
 */
export async function inviteAllowsSignup(db: DB, next: string, email: string | null): Promise<boolean> {
  const m = /^\/invite\/([A-Za-z0-9_-]+)$/.exec(next)
  if (!m || !email) return false
  const invite = await db.query.invites.findFirst({
    where: and(eq(invites.tokenHash, sha256(m[1])), isNull(invites.acceptedAt), gt(invites.expiresAt, new Date())),
    columns: { email: true },
  })
  return !!invite && invite.email.toLowerCase() === email
}
