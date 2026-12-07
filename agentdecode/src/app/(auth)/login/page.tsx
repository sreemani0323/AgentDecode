import Link from 'next/link'
import { env } from '@/lib/env'
import { AuthForm, ProviderButtons } from '../auth-form'
import { AUTH_ERRORS, AUTH_NOTICES } from '../errors'
import { redirectIfSignedIn } from '../guard'

export const metadata = { title: 'Log in' }

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; invite?: string; error?: string; notice?: string }> }) {
  const { next, invite, error, notice } = await searchParams
  await redirectIfSignedIn(next)
  return (
    <>
      <h1 className="text-[25px] font-bold">Log in to AgentDecode</h1>
      <p className="text-muted mt-1 mb-7">
        New here?{' '}
        <Link className="link" href={`/signup${invite ? `?invite=${invite}` : ''}`}>Create an account</Link>
      </p>
      {notice && AUTH_NOTICES[notice] && (
        <p role="status" className="mb-5 rounded-md border border-ok/40 bg-ok/5 px-3 py-2.5 text-[14px] text-ok font-semibold">{AUTH_NOTICES[notice]}</p>
      )}
      {error && AUTH_ERRORS[error] && (
        <p role="alert" className="mb-5 rounded-md border border-danger/40 bg-danger/5 px-3 py-2.5 text-[14px] text-danger font-semibold">
          {AUTH_ERRORS[error]}
        </p>
      )}
      <ProviderButtons
        github={env.github.enabled}
        google={env.google.enabled}
        next={invite ? `/invite/${invite}` : next}
        verb="Log in"
        divider={env.passwordAuth}
      />
      {env.passwordAuth && <AuthForm mode="login" next={next} invite={invite} />}
    </>
  )
}
