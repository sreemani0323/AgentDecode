'use client'

import Link from 'next/link'
import { useActionState } from 'react'
import { FormMessage, Submit } from '@/components/client'
import { login, requestPasswordReset, resetPassword, signup, type FormState } from './actions'

type Mode = 'login' | 'signup' | 'forgot' | 'reset'

const ACTIONS = { login, signup, forgot: requestPasswordReset, reset: resetPassword }

export function AuthForm({ mode, next, invite, token, email }: { mode: Mode; next?: string; invite?: string; token?: string; email?: string }) {
  const [state, action] = useActionState<FormState, FormData>(ACTIONS[mode], undefined)
  const f = state?.fields ?? {}
  return (
    <form action={action} className="space-y-4" noValidate>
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
          <label className="label" htmlFor="email">Work email</label>
          <input className="input" id="email" name="email" type="email" autoComplete="email" required defaultValue={f.email ?? email} />
        </div>
      )}
      {mode !== 'forgot' && (
        <div>
          <div className="flex items-baseline justify-between">
            <label className="label" htmlFor="password">{mode === 'reset' ? 'New password' : 'Password'}</label>
            {mode === 'login' && (
              <Link href="/forgot-password" className="text-xs text-muted hover:text-ink">
                Forgot password?
              </Link>
            )}
          </div>
          <input
            className="input"
            id="password"
            name="password"
            type="password"
            required
            minLength={mode === 'login' ? undefined : 8}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
          />
          {mode !== 'login' && <p className="hint">At least 8 characters.</p>}
        </div>
      )}
      <FormMessage state={state} />
      <Submit className="btn-primary w-full h-9" pendingText={mode === 'login' ? 'Logging in…' : mode === 'signup' ? 'Creating account…' : 'Sending…'}>
        {mode === 'login' ? 'Log in' : mode === 'signup' ? 'Create account' : mode === 'forgot' ? 'Email me a reset link' : 'Set new password'}
      </Submit>
    </form>
  )
}
