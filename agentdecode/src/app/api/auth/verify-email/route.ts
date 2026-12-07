import { NextResponse } from 'next/server'
import { getDb } from '@/db'
import { confirmVerification } from '@/lib/email-verification'
import { env } from '@/lib/env'

export const dynamic = 'force-dynamic'

/** Target of the "Confirm your email" link. Works whether or not the browser is signed in. */
export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get('token') ?? ''
  const userId = token ? await confirmVerification(await getDb(), token) : null
  return NextResponse.redirect(new URL(userId ? '/login?notice=email_confirmed' : '/login?error=verify_invalid', env.appUrl))
}
