'use client'

import { useActionState, useState } from 'react'
import { FormMessage, Submit, useToastOnSuccess } from '@/components/client'
import { changePassword, deleteAccount, updateName, type AccountState } from './actions'

export function NameForm({ name }: { name: string }) {
  const [state, action] = useActionState<AccountState, FormData>(updateName, undefined)
  useToastOnSuccess(state)
  return (
    <form action={action} className="space-y-3 max-w-sm">
      <div>
        <label className="label" htmlFor="acct-name">Name</label>
        <input className="input" id="acct-name" name="name" defaultValue={name} maxLength={100} required />
      </div>
      {state?.error && <FormMessage state={state} />}
      <Submit className="btn-secondary" pendingText="Saving…">Save name</Submit>
    </form>
  )
}

export function PasswordForm({ hasPassword }: { hasPassword: boolean }) {
  const [state, action] = useActionState<AccountState, FormData>(changePassword, undefined)
  useToastOnSuccess(state)
  return (
    <form action={action} className="space-y-4 max-w-sm" key={state?.ok}>
      {hasPassword && (
        <div>
          <label className="label" htmlFor="current">Current password</label>
          <input className="input" id="current" name="current" type="password" autoComplete="current-password" required />
        </div>
      )}
      <div>
        <label className="label" htmlFor="new-password">{hasPassword ? 'New password' : 'Password'}</label>
        <input className="input" id="new-password" name="password" type="password" autoComplete="new-password" minLength={10} required aria-describedby="pw-rule" />
        <p id="pw-rule" className="hint">At least 10 characters. Saving signs you out on every other device.</p>
      </div>
      {state?.error && <FormMessage state={state} />}
      <Submit className="btn-secondary" pendingText="Saving…">{hasPassword ? 'Change password' : 'Set password'}</Submit>
    </form>
  )
}

export function DeleteAccountForm({ email, soleWorkspaces }: { email: string; soleWorkspaces: string[] }) {
  const [state, action] = useActionState<AccountState, FormData>(deleteAccount, undefined)
  const [typed, setTyped] = useState('')
  return (
    <form action={action} className="space-y-4 max-w-md">
      <div className="text-[15px] space-y-2">
        <p>This can&apos;t be undone. It deletes:</p>
        <ul className="list-disc pl-5 text-muted space-y-1">
          <li>your sign-in and every session</li>
          {soleWorkspaces.length > 0 ? (
            <li>
              {soleWorkspaces.length === 1 ? 'the workspace' : 'the workspaces'} <strong className="text-ink">{soleWorkspaces.join(', ')}</strong>, where you&apos;re the only member, with all of their projects, runs, issues, API keys and alerts
            </li>
          ) : (
            <li>your membership in shared workspaces (their data stays for the other members)</li>
          )}
        </ul>
      </div>
      <div>
        <label className="label" htmlFor="confirm-email">Type your email to confirm</label>
        <input className="input" id="confirm-email" name="confirm" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={email} />
      </div>
      {state?.error && <FormMessage state={state} />}
      <Submit className="btn-danger" pendingText="Deleting…" disabled={typed.trim().toLowerCase() !== email.toLowerCase()}>
        Delete my account
      </Submit>
    </form>
  )
}
