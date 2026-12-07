import Link from 'next/link'
import { env } from '@/lib/env'
import { AuthForm, GitHubButton } from '../auth-form'
import { AUTH_ERRORS } from '../errors'
import { redirectIfSignedIn } from '../guard'

export const metadata = { title: 'Log in' }

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; invite?: string; error?: string }> }) {
  const { next, invite, error } = await searchParams
  await redirectIfSignedIn(next)
  return (
    <>
      <h1 className="text-[25px] font-bold">Log in to AgentDecode</h1>
      <p className="text-muted mt-1 mb-7">
        New here?{' '}
        <Link className="link" href={`/signup${invite ? `?invite=${invite}` : ''}`}>Create an account</Link>
      </p>
      {error && AUTH_ERRORS[error] && (
        <p role="alert" className="mb-5 rounded-md border border-danger/40 bg-danger/5 px-3 py-2.5 text-[14px] text-danger font-semibold">
          {AUTH_ERRORS[error]}
        </p>
      )}
      {env.github.enabled && !invite && <GitHubButton next={next} label="Log in with GitHub" />}
      <AuthForm mode="login" next={next} invite={invite} />
    </>
  )
}
