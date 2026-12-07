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

/** Offered only when the server has GitHub OAuth configured. */
export function GitHubButton({ next, label }: { next?: string; label: string }) {
  return (
    <>
      <a href={`/api/auth/github${next ? `?next=${encodeURIComponent(next)}` : ''}`} className="btn-secondary w-full h-10">
        <svg viewBox="0 0 16 16" className="h-4 w-4 fill-current" aria-hidden="true">
          <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
        </svg>
        {label}
      </a>
      <div className="my-5 flex items-center gap-3 text-[13px] text-muted">
        <span className="h-px flex-1 bg-line" />
        or with email
        <span className="h-px flex-1 bg-line" />
      </div>
    </>
  )
}
