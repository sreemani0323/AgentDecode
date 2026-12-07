import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { env } from '@/lib/env'
import { authorizationUrl, isProvider, providerEnabled } from '@/lib/oauth'

export const dynamic = 'force-dynamic'

/** Start "Continue with GitHub/Google". The state (and PKCE verifier) wait in an HttpOnly cookie. */
export async function GET(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params
  if (!isProvider(provider)) return NextResponse.json({ error: 'Unknown sign-in provider' }, { status: 404 })
  if (!providerEnabled(provider)) return NextResponse.redirect(new URL(`/login?error=${provider}_off`, env.appUrl))
  const { url, pending } = authorizationUrl(provider, new URL(req.url).searchParams.get('next') ?? '/app')
  const jar = await cookies()
  jar.set(`ad_oauth_${provider}`, JSON.stringify(pending), {
    httpOnly: true,
    secure: env.appUrl.startsWith('https://'),
    sameSite: 'lax',
    path: `/api/auth/${provider}`,
    maxAge: 600,
  })
  return NextResponse.redirect(url)
}
