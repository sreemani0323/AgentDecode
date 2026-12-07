import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { randomToken } from '@/lib/crypto'
import { env } from '@/lib/env'

export const dynamic = 'force-dynamic'

/** Start "Continue with GitHub": a random state in an HttpOnly cookie guards against login CSRF. */
export async function GET(req: Request) {
  if (!env.github.enabled) return NextResponse.redirect(new URL('/login?error=github_off', env.appUrl))
  const state = randomToken(32)
  const next = new URL(req.url).searchParams.get('next') ?? '/app'
  const jar = await cookies()
  jar.set('ad_oauth', JSON.stringify({ state, next: next.startsWith('/') && !next.startsWith('//') ? next : '/app' }), {
    httpOnly: true,
    secure: env.appUrl.startsWith('https://'),
    sameSite: 'lax',
    path: '/api/auth/github',
    maxAge: 600,
  })
  const url = new URL('https://github.com/login/oauth/authorize')
  url.searchParams.set('client_id', env.github.clientId)
  url.searchParams.set('redirect_uri', `${env.appUrl}/api/auth/github/callback`)
  url.searchParams.set('scope', 'read:user user:email')
  url.searchParams.set('state', state)
  url.searchParams.set('allow_signup', 'true')
  return NextResponse.redirect(url)
}
