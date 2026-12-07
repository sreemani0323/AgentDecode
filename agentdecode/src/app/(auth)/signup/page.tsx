import Link from 'next/link'
import { env } from '@/lib/env'
import { AuthForm, ProviderButtons } from '../auth-form'
import { redirectIfSignedIn } from '../guard'

export const metadata = { title: 'Create an account' }

export default async function SignupPage({ searchParams }: { searchParams: Promise<{ invite?: string; email?: string }> }) {
  const { invite, email } = await searchParams
  await redirectIfSignedIn()
  if (!env.signupsEnabled && !invite) {
    return (
      <>
        <h1 className="text-[25px] font-bold">This server is invite-only</h1>
        <p className="text-muted mt-2">
          Ask the person who runs it to invite you. You&apos;ll get a link by email. Already have an account? <Link href="/login" className="link">Log in</Link>
        </p>
      </>
    )
  }
  return (
    <>
      <h1 className="text-[25px] font-bold">Create your account</h1>
      <p className="text-muted mt-1 mb-7">
        Free, no card needed. Takes one click. Already have one? <Link className="link" href={`/login${invite ? `?invite=${invite}` : ''}`}>Log in</Link>
      </p>
      <ProviderButtons github={env.github.enabled} google={env.google.enabled} next={invite ? `/invite/${invite}` : undefined} verb="Sign up" divider={env.passwordAuth} />
      {env.passwordAuth && <AuthForm mode="signup" invite={invite} email={email} />}
      {!env.passwordAuth && (
        <p className="hint mt-4">
          We only see your name and the email address {env.google.enabled && env.github.enabled ? 'Google or GitHub' : env.google.enabled ? 'Google' : 'GitHub'} has verified. No access to your repositories, contacts or files.
        </p>
      )}
      <p className="hint mt-5">
        By creating an account you agree that your agent data is handled as described on the <Link href="/security" className="link">security and data page</Link>.
      </p>
    </>
  )
}
