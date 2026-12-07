import Link from 'next/link'
import { env } from '@/lib/env'
import { AuthForm } from '../auth-form'

export const metadata = { title: 'Reset password' }

export default function ForgotPage() {
  const canEmail = !!env.email.resendKey
  if (!env.passwordAuth) {
    return (
      <>
        <h1 className="text-[25px] font-bold">No password to reset</h1>
        <p className="text-muted mt-2">
          This server signs you in with Google or GitHub, so there&apos;s no AgentDecode password. If you can&apos;t get in, recover your Google or GitHub account, then log in again.
        </p>
        <p className="mt-6"><Link className="link" href="/login">Back to log in</Link></p>
      </>
    )
  }
  return (
    <>
      <h1 className="text-[25px] font-bold">Reset your password</h1>
      <p className="text-muted mt-1 mb-7">Enter your account&apos;s email and we&apos;ll send a link that works for one hour.</p>
      {!canEmail && (
        <p className="mb-5 rounded-md border border-line-strong bg-sunk px-3 py-2.5 text-[14px]">
          This server isn&apos;t set up to send email, so the link won&apos;t reach your inbox. Ask the person who runs it to create one with{' '}
          <code className="font-mono text-[13px]">npm run reset-link -- you@example.com</code>.
        </p>
      )}
      <AuthForm mode="forgot" />
      <p className="mt-6">
        <Link className="link" href="/login">Back to log in</Link>
      </p>
    </>
  )
}
