import Link from 'next/link'
import { AuthForm } from '../auth-form'

export const metadata = { title: 'Set a new password' }

export default async function ResetPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams
  if (!token) {
    return (
      <>
        <h1 className="text-[25px] font-bold">Link is missing its token</h1>
        <p className="text-muted mt-2">
          Open the link from your email again, or <Link className="link" href="/forgot-password">request a new one</Link>.
        </p>
      </>
    )
  }
  return (
    <>
      <h1 className="text-[25px] font-bold">Set a new password</h1>
      <p className="text-muted mt-1 mb-7">Saving it signs you out on every other device.</p>
      <AuthForm mode="reset" token={token} />
    </>
  )
}
