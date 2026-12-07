'use client'

import { useActionState, useState, useTransition } from 'react'
import type { Role } from '@/db/schema'
import { CopyButton, FormMessage, Submit, useToast, useToastOnSuccess } from '@/components/client'
import { changeRole, inviteMember, renameWorkspace, type ActionState } from '../actions'

export function RenameForm({ workspaceId, name }: { workspaceId: string; name: string }) {
  const [state, action] = useActionState<ActionState, FormData>(renameWorkspace, undefined)
  useToastOnSuccess(state)
  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <div className="flex-1 min-w-[200px]">
        <label className="label" htmlFor={`ws-${workspaceId}`}>Workspace name</label>
        <input className="input" id={`ws-${workspaceId}`} name="name" defaultValue={name} maxLength={80} required />
      </div>
      <Submit className="btn-secondary" pendingText="Saving…">Save name</Submit>
      {state?.error && <div className="w-full"><FormMessage state={state} /></div>}
    </form>
  )
}

export function InviteForm({ workspaceId }: { workspaceId: string }) {
  const [state, action] = useActionState<ActionState, FormData>(inviteMember, undefined)
  useToastOnSuccess(state)
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex-1 min-w-[220px]">
          <label className="label" htmlFor={`inv-${workspaceId}`}>Invite someone by email</label>
          <input className="input" id={`inv-${workspaceId}`} name="email" type="email" required placeholder="teammate@company.com" />
        </div>
        <select className="input w-auto" name="role" aria-label="Their role" defaultValue="member">
          <option value="member">Member</option>
          <option value="admin">Admin</option>
        </select>
        <Submit pendingText="Inviting…">Send invite</Submit>
      </div>
      <p className="hint">Invite links work once and expire after 7 days.</p>
      {(state?.error || state?.secret) && <FormMessage state={state} />}
      {state?.secret && (
        <div className="flex items-center gap-2">
          <code className="flex-1 min-w-0 truncate rounded-md border border-line bg-sunk px-2.5 py-2 font-mono text-[13px] select-all">{state.secret}</code>
          <CopyButton value={state.secret} />
        </div>
      )}
    </form>
  )
}

/** Role changes apply on change (no Save button), confirm with a toast, and show refusals inline. */
export function RoleSelect({ workspaceId, userId, role, canOwn }: { workspaceId: string; userId: string; role: Role; canOwn: boolean }) {
  const [pending, start] = useTransition()
  const [error, setError] = useState<string>()
  const toast = useToast()
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <select
        className="input w-auto h-8 text-[14px]"
        aria-label="Role"
        defaultValue={role}
        disabled={pending || (role === 'owner' && !canOwn)}
        onChange={(e) => {
          const el = e.target
          const next = el.value as Role
          start(async () => {
            setError(undefined)
            const r = await changeRole(workspaceId, userId, next)
            if (r?.error) {
              setError(r.error)
              el.value = role
            } else if (r?.ok) toast({ message: r.ok })
          })
        }}
      >
        <option value="member">Member</option>
        <option value="admin">Admin</option>
        {(canOwn || role === 'owner') && <option value="owner">Owner</option>}
      </select>
      {error && <span role="alert" className="text-[13px] text-danger font-semibold max-w-xs text-right">{error}</span>}
    </span>
  )
}
