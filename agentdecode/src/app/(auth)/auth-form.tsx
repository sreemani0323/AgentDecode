'use client'

import Link from 'next/link'
import { useActionState, useState } from 'react'
import { FormMessage, Submit } from '@/components/client'
import { login, requestPasswordReset, resetPassword, signup, type FormState } from './actions'

type Mode = 'login' | 'signup' | 'forgot' | 'reset'

const ACTIONS = { login, signup, forgot: requestPasswordReset, reset: resetPassword }
const SUBMIT: Record<Mode, [string, string]> = {
  login: ['Log in', 'Logging in…'],
  signup: ['Create account', 'Creating account…'],
  forgot: ['Email me a reset link', 'Sending…'],
  reset: ['Set new password', 'Saving…'],
}

export function AuthForm({ mode, next, invite, token, email }: { mode: Mode; next?: string; invite?: string; token?: string; email?: string }) {
  const [state, action] = useActionState<FormState, FormData>(ACTIONS[mode], undefined)
  const [show, setShow] = useState(false)
  const f = state?.fields ?? {}
  const newPassword = mode === 'signup' || mode === 'reset'
  return (
    <form action={action} className="space-y-5" noValidate>
      {next && <input type="hidden" name="next" value={next} />}
      {invite && <input type="hidden" name="invite" value={invite} />}
      {token && <input type="hidden" name="token" value={token} />}
      {mode === 'signup' && (
        <div>
          <label className="label" htmlFor="name">Your name</label>
          <input className="input" id="name" name="name" autoComplete="name" required defaultValue={f.name} />
        </div>
      )}
      {mode !== 'reset' && (
        <div>
          <label className="label" htmlFor="email">Email</label>
          <input className="input" id="email" name="email" type="email" autoComplete="email" inputMode="email" required defaultValue={f.email ?? email} />
        </div>
      )}
      {mode !== 'forgot' && (
        <div>
          <div className="flex items-baseline justify-between">
            <label className="label" htmlFor="password">{mode === 'reset' ? 'New password' : 'Password'}</label>
            <button type="button" className="text-[13px] font-semibold text-muted hover:text-ink" onClick={() => setShow((s) => !s)} aria-controls="password">
              {show ? 'Hide' : 'Show'}
            </button>
          </div>
          <input
            className="input"
            id="password"
            name="password"
            type={show ? 'text' : 'password'}
            required
            minLength={newPassword ? 10 : undefined}
            autoComplete={newPassword ? 'new-password' : 'current-password'}
            aria-describedby={newPassword ? 'password-rule' : undefined}
          />
          {newPassword && (
            <p id="password-rule" className="hint">
              At least 10 characters. A few unrelated words work well. Common passwords are refused.
            </p>
          )}
          {mode === 'login' && (
            <p className="hint">
              <Link href="/forgot-password" className="hover:text-ink underline underline-offset-2">Forgot your password?</Link>
            </p>
          )}
        </div>
      )}
      <FormMessage state={state} />
      <Submit className="btn-primary w-full h-10" pendingText={SUBMIT[mode][1]}>
        {SUBMIT[mode][0]}
      </Submit>
    </form>
  )
}

const GitHubMark = () => (
  <svg viewBox="0 0 16 16" className="h-4 w-4 fill-current" aria-hidden="true">
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
  </svg>
)

/** Google's "G" in its own colors, as Google's sign-in branding rules require. */
const GoogleMark = () => (
  <svg viewBox="0 0 48 48" className="h-4 w-4" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
  </svg>
)

/**
 * "Continue with …" buttons for the providers this server has configured. Same weight as each
 * other (secondary), so neither looks like the recommended choice; email stays the primary form.
 */
export function ProviderButtons({
  github,
  google,
  next,
  verb,
  divider = true,
}: {
  github: boolean
  google: boolean
  next?: string
  verb: 'Log in' | 'Sign up'
  /** Show "or with email" below, when the password form follows. */
  divider?: boolean
}) {
  if (!github && !google) return null
  const q = next ? `?next=${encodeURIComponent(next)}` : ''
  return (
    <>
      <div className="space-y-2.5">
        {google && (
          <a href={`/api/auth/google${q}`} className="btn-secondary w-full h-10">
            <GoogleMark />
            {verb} with Google
          </a>
        )}
        {github && (
          <a href={`/api/auth/github${q}`} className="btn-secondary w-full h-10">
            <GitHubMark />
            {verb} with GitHub
          </a>
        )}
      </div>
      {divider && (
        <div className="my-5 flex items-center gap-3 text-[13px] text-muted">
          <span className="h-px flex-1 bg-line" />
          or with email
          <span className="h-px flex-1 bg-line" />
        </div>
      )}
    </>
  )
}
