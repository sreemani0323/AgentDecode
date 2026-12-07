import { eq, sql } from 'drizzle-orm'
import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { getDb } from '@/db'
import { users } from '@/db/schema'
import { provisionAccount } from '@/lib/accounts'
import { createSession } from '@/lib/auth'
import { env } from '@/lib/env'
import { log } from '@/lib/log'

export const dynamic = 'force-dynamic'

const fail = (code: string) => NextResponse.redirect(new URL(`/login?error=${code}`, env.appUrl))

/**
 * GitHub OAuth callback. Signs in the account linked to this GitHub user; otherwise links an
 * existing account with the same *verified* primary email; otherwise creates an account
 * (when sign-ups are open).
 */
export async function GET(req: Request) {
  if (!env.github.enabled) return fail('github_off')
  const params = new URL(req.url).searchParams
  const jar = await cookies()
  const saved = jar.get('ad_oauth')?.value
  jar.delete({ name: 'ad_oauth', path: '/api/auth/github' })
  let expected: { state: string; next: string } | null = null
  try {
    expected = saved ? JSON.parse(saved) : null
  } catch {
    expected = null
  }
  if (!expected || !params.get('state') || params.get('state') !== expected.state) return fail('github_state')
  const code = params.get('code')
  if (!code) return fail('github_denied')

  try {
    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: env.github.clientId, client_secret: env.github.clientSecret, code, redirect_uri: `${env.appUrl}/api/auth/github/callback` }),
      signal: AbortSignal.timeout(10_000),
    })
    const { access_token } = (await tokenRes.json()) as { access_token?: string }
    if (!access_token) return fail('github_failed')
    const gh = (path: string) =>
      fetch(`https://api.github.com${path}`, {
        headers: { Authorization: `Bearer ${access_token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'AgentDecode' },
        signal: AbortSignal.timeout(10_000),
      }).then((r) => r.json())
    const [profile, emails] = (await Promise.all([gh('/user'), gh('/user/emails')])) as [
      { id: number; login: string; name: string | null },
      { email: string; primary: boolean; verified: boolean }[],
    ]
    const primary = Array.isArray(emails) ? emails.find((e) => e.primary && e.verified) : undefined
    if (!profile?.id) return fail('github_failed')
    const githubId = String(profile.id)

    const db = await getDb()
    let user = await db.query.users.findFirst({ where: eq(users.githubId, githubId) })
    if (!user) {
      if (!primary) return fail('github_email')
      const email = primary.email.toLowerCase()
      const existing = await db.query.users.findFirst({ where: sql`lower(${users.email}) = ${email}` })
      if (existing) {
        // Same verified email: link GitHub to the existing account.
        ;[user] = await db.update(users).set({ githubId }).where(eq(users.id, existing.id)).returning()
      } else {
        if (!env.signupsEnabled) return fail('signups_closed')
        user = await provisionAccount(db, { email, name: profile.name || profile.login, passwordHash: null, githubId })
      }
    }
    await createSession(user.id)
    return NextResponse.redirect(new URL(expected.next, env.appUrl))
  } catch (err) {
    log.error('github.oauth_failed', { error: err instanceof Error ? err.message : String(err) })
    return fail('github_failed')
  }
}
