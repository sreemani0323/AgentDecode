import Link from 'next/link'
import { env } from '@/lib/env'
import { AuthForm } from '../auth-form'
import { redirectIfSignedIn } from '../guard'

export const metadata = { title: 'Create an account' }

export default async function SignupPage({ searchParams }: { searchParams: Promise<{ invite?: string; email?: string }> }) {
  const { invite, email } = await searchParams
  await redirectIfSignedIn()
  if (!env.signupsEnabled && !invite) {
    return (
      <>
        <h1 className="text-xl font-semibold tracking-tight">Sign-ups are closed</h1>
        <p className="text-sm text-muted mt-2">This AgentDecode server only accepts invited users. Ask your admin for an invite link.</p>
      </>
    )
  }
  return (
    <>
      <h1 className="text-xl font-semibold tracking-tight">Create your account</h1>
      <p className="text-sm text-muted mt-1 mb-6">Free while in beta. No card needed.</p>
      <AuthForm mode="signup" invite={invite} email={email} />
      <p className="text-sm text-muted mt-6">
        Already have an account?{' '}
        <Link className="text-ink underline underline-offset-2" href={`/login${invite ? `?invite=${invite}` : ''}`}>
          Log in
        </Link>
      </p>
    </>
  )
}
