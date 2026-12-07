import Link from 'next/link'
import { AuthForm } from '../auth-form'

export const metadata = { title: 'Reset password' }

export default function ForgotPage() {
  return (
    <>
      <h1 className="text-xl font-semibold tracking-tight">Reset your password</h1>
      <p className="text-sm text-muted mt-1 mb-6">We&apos;ll email you a link to set a new one.</p>
      <AuthForm mode="forgot" />
      <p className="text-sm text-muted mt-6">
        <Link className="text-ink underline underline-offset-2" href="/login">Back to log in</Link>
      </p>
    </>
  )
}
