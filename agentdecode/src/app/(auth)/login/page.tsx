import Link from 'next/link'
import { AuthForm } from '../auth-form'
import { redirectIfSignedIn } from '../guard'

export const metadata = { title: 'Log in' }

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; invite?: string }> }) {
  const { next, invite } = await searchParams
  await redirectIfSignedIn(next)
  return (
    <>
      <h1 className="text-xl font-semibold tracking-tight">Log in</h1>
      <p className="text-sm text-muted mt-1 mb-6">Pick up where your agents left off.</p>
      <AuthForm mode="login" next={next} invite={invite} />
      <p className="text-sm text-muted mt-6">
        New here?{' '}
        <Link className="text-ink underline underline-offset-2" href={`/signup${invite ? `?invite=${invite}` : ''}`}>
          Create an account
        </Link>
      </p>
    </>
  )
}
