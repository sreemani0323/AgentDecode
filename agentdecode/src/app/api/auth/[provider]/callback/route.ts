import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { getDb } from '@/db'
import { createSession, getUser } from '@/lib/auth'
import { env } from '@/lib/env'
import { log } from '@/lib/log'
import { fetchProfile, inviteAllowsSignup, isProvider, linkProvider, providerEnabled, signInWithProvider, type Pending } from '@/lib/oauth'

export const dynamic = 'force-dynamic'

/** Provider redirect target: check state, exchange the code, then sign in, link or create the account. */
export async function GET(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params
  if (!isProvider(provider)) return NextResponse.json({ error: 'Unknown sign-in provider' }, { status: 404 })
  const fail = (code: string) => NextResponse.redirect(new URL(`/login?error=${code}`, env.appUrl))
  if (!providerEnabled(provider)) return fail(`${provider}_off`)

  const query = new URL(req.url).searchParams
  const jar = await cookies()
  const saved = jar.get(`ad_oauth_${provider}`)?.value
  jar.delete({ name: `ad_oauth_${provider}`, path: `/api/auth/${provider}` })
  let pending: Pending | null = null
  try {
    pending = saved ? (JSON.parse(saved) as Pending) : null
  } catch {
    pending = null
  }
  if (!pending?.state || query.get('state') !== pending.state) return fail('oauth_state')
  const code = query.get('code')
  if (!code) return fail('oauth_denied')

  try {
    const profile = await fetchProfile(provider, code, pending)
    if (!profile) return fail('oauth_failed')
    const db = await getDb()
    // Already signed in: this is "Connect" from Account settings, so attach it to this account.
    const current = await getUser()
    if (current) {
      const linked = await linkProvider(db, provider, profile, current.id)
      return NextResponse.redirect(new URL(`/app/account?${'error' in linked ? 'error=oauth_in_use' : `connected=${provider}`}`, env.appUrl))
    }
    const signupsOpen = env.signupsEnabled || (await inviteAllowsSignup(db, pending.next, profile.email))
    const result = await signInWithProvider(db, provider, profile, signupsOpen)
    if ('error' in result) return fail(result.error === 'email' ? `${provider}_email` : 'signups_closed')
    await createSession(result.userId)
    return NextResponse.redirect(new URL(pending.next, env.appUrl))
  } catch (err) {
    log.error('oauth.failed', { provider, error: err instanceof Error ? err.message : String(err) })
    return fail('oauth_failed')
  }
}
